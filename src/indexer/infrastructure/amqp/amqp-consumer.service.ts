import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type * as amqp from 'amqplib';
import { ProcessOcrCompletedUseCase } from '../../../search/application/use-cases/process-ocr-completed.use-case';
import { DEFAULT_INDEXING_MAX_ATTEMPTS } from '../../../shared/config/indexing.config';
import { JsonLogger } from '../../../shared/logging/json.logger';
import { AmqpConnectionService } from './amqp-connection.service';
import {
  ATTEMPT_HEADER,
  AmqpRetryPublisher,
} from './amqp-retry.publisher';
import {
  AMQP_TOPOLOGY,
  retryQueueForNextAttempt,
} from './amqp.topology';
import { parseOcrCompletedMessage } from './ocr-completed.validator';
import { PoisonMessageError } from './poison-message.error';
import { classifyProcessingError } from './processing-error-classifier';
import {
  indexingEvents,
  indexingRetries,
} from '../../../shared/observability/indexer-metrics';
import { runWithLogContext } from '../../../shared/logging/log-context';
import { propagation, ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api';

export const CONSUMER_PREFETCH = 1;

@Injectable()
export class AmqpConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly inFlight = new Set<Promise<void>>();
  private channel: amqp.Channel | null = null;
  private consumerTag: string | null = null;
  private stopPromise: Promise<void> | null = null;

  constructor(
    private readonly connectionService: AmqpConnectionService,
    private readonly processOcrCompleted: ProcessOcrCompletedUseCase,
    private readonly retryPublisher: AmqpRetryPublisher,
    private readonly logger: JsonLogger,
    private readonly maxAttempts: number = DEFAULT_INDEXING_MAX_ATTEMPTS,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.connectionService.ensureConnected();
    this.connectionService.registerDrainHandler(() =>
      this.stopConsuming(),
    );
    await this.startConsuming();
  }

  async startConsuming(): Promise<void> {
    if (this.consumerTag !== null) {
      return;
    }

    const channel = this.connectionService.getChannel();

    await channel.prefetch(CONSUMER_PREFETCH);
    this.channel = channel;

    const { consumerTag } = await channel.consume(
      AMQP_TOPOLOGY.indexingQueue,
      (message) => {
        if (message === null) {
          return;
        }

        const run = this.handleMessage(message);
        this.inFlight.add(run);
        void run.finally(() => {
          this.inFlight.delete(run);
        });
      },
      { noAck: false },
    );

    this.consumerTag = consumerTag;
    this.logger.log(
      `Consuming ${AMQP_TOPOLOGY.indexingQueue} with prefetch ${CONSUMER_PREFETCH} and max attempts ${this.maxAttempts}`,
      'AmqpConsumerService',
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopConsuming();
    await this.connectionService.close();
  }

  stopConsuming(): Promise<void> {
    if (this.stopPromise === null) {
      this.stopPromise = this.drain();
    }

    return this.stopPromise;
  }

  private async drain(): Promise<void> {
    const channel = this.channel;
    const consumerTag = this.consumerTag;

    this.consumerTag = null;

    if (channel !== null && consumerTag !== null) {
      await channel.cancel(consumerTag).catch((error: unknown) => {
        this.logger.warn(
          `Failed to cancel AMQP consumer: ${this.describeError(error)}`,
          'AmqpConsumerService',
        );
      });
      this.logger.log(
        `AMQP consumer ${consumerTag} cancelled`,
        'AmqpConsumerService',
      );
    }

    await Promise.all([...this.inFlight]);
  }

  private async handleMessage(
    message: amqp.ConsumeMessage,
  ): Promise<void> {
    let parsed: ReturnType<typeof parseOcrCompletedMessage>;
    let attempt: number;

    try {
      parsed = parseOcrCompletedMessage(message);
      attempt = this.readAttempt(message);
    } catch (error) {
      this.logger.warn(
        `Rejecting non-processable OcrCompleted message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
      this.nackPermanently(message);
      return;
    }

        const carrier: Record<string, string> = {};

    for (const key of ['traceparent', 'tracestate']) {
      const value: unknown = message.properties.headers?.[key];
      if (typeof value === 'string') {
        carrier[key] = value;
      }
    }

    const parent = propagation.extract(ROOT_CONTEXT, carrier);

    await trace.getTracer('search-indexer').startActiveSpan(
      'OcrCompleted process',
      { kind: SpanKind.CONSUMER },
      parent,
      async (span) => {
        try {
          await runWithLogContext(
            {
              correlationId: parsed.event.correlation_id,
              jobId: parsed.event.payload.job_id,
            },
            () => this.processValidatedMessage(message, parsed, attempt),
          );
        } finally {
          span.end();
        }
      },
    );
  }

  private async processValidatedMessage(
    message: amqp.ConsumeMessage,
    parsed: ReturnType<typeof parseOcrCompletedMessage>,
    attempt: number,
  ): Promise<void> {

    if (attempt > this.maxAttempts) {
      this.logger.warn(
        `OcrCompleted message ${parsed.messageId} exceeded max attempts (${attempt}/${this.maxAttempts}); sending to DLQ`,
        'AmqpConsumerService',
      );
      this.nackPermanently(message);
      return;
    }

    try {
      const result = await this.processOcrCompleted.execute(parsed.event, {
        messageId: parsed.messageId,
      });
      indexingEvents.inc({ outcome: result.status });
      this.acknowledge(message);
      this.logger.log(
        `OcrCompleted message ${parsed.messageId} ${result.status}; acknowledged (attempt ${attempt}/${this.maxAttempts})`,
        'AmqpConsumerService',
      );
      return;
    } catch (error) {
      const kind = classifyProcessingError(error);

      if (kind === 'permanent') {
        this.logger.error(
          `Permanent error processing OcrCompleted message ${parsed.messageId}; sending to DLQ: ${this.describeError(error)}`,
          'AmqpConsumerService',
        );
        this.nackPermanently(message);
        return;
      }
    }

    if (attempt >= this.maxAttempts) {
      this.logger.error(
        `Transient error processing OcrCompleted message ${parsed.messageId} on the last attempt (${attempt}/${this.maxAttempts}); sending to DLQ`,
        'AmqpConsumerService',
      );
      this.nackPermanently(message);
      return;
    }

    const retryQueue = retryQueueForNextAttempt(attempt + 1);

    try {
      await this.retryPublisher.publishRetry(
        message,
        retryQueue.queue,
        attempt + 1,
      );
    } catch (publishError) {
      this.logger.error(
        `Failed to publish retry for OcrCompleted message ${parsed.messageId}; requeueing the original: ${this.describeError(publishError)}`,
        'AmqpConsumerService',
      );
      this.nackRequeue(message);
      return;
    }

    indexingRetries.inc({ queue: retryQueue.queue });
    this.acknowledge(message);
    this.logger.log(
      `Transient error processing OcrCompleted message ${parsed.messageId}; retry ${attempt + 1}/${this.maxAttempts} scheduled in ${retryQueue.queue} with TTL ${retryQueue.ttlMs} ms`,
      'AmqpConsumerService',
    );
  }

  private readAttempt(message: amqp.ConsumeMessage): number {
    const raw = message.properties.headers?.[ATTEMPT_HEADER];

    if (raw === undefined) {
      return 1;
    }

    const attempt =
      typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);

    if (!Number.isSafeInteger(attempt) || attempt < 1) {
      throw new PoisonMessageError(
        `${ATTEMPT_HEADER} must be a positive integer`,
      );
    }

    return attempt;
  }

  private acknowledge(message: amqp.ConsumeMessage): void {
    try {
      this.connectionService.getChannel().ack(message);
    } catch (error) {
      this.logger.error(
        `Failed to acknowledge AMQP message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
    }
  }

  private nackPermanently(message: amqp.ConsumeMessage): void {
    try {
      this.connectionService.getChannel().nack(message, false, false);
      indexingEvents.inc({ outcome: 'dead_lettered' });
    } catch (error) {
      this.logger.error(
        `Failed to nack AMQP message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
    }
  }

  private nackRequeue(message: amqp.ConsumeMessage): void {
    try {
      this.connectionService.getChannel().nack(message, false, true);
    } catch (error) {
      this.logger.error(
        `Failed to requeue AMQP message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
    }
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
