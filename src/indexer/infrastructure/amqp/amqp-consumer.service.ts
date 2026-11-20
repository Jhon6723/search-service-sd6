import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type * as amqp from 'amqplib';
import {
  OcrCompletedProcessingDeferredError,
  ProcessOcrCompletedUseCase,
} from '../../../search/application/use-cases/process-ocr-completed.use-case';
import { JsonLogger } from '../../../shared/logging/json.logger';
import { AmqpConnectionService } from './amqp-connection.service';
import { AMQP_TOPOLOGY } from './amqp.topology';
import { parseOcrCompletedMessage } from './ocr-completed.validator';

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
    private readonly logger: JsonLogger,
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
      `Consuming ${AMQP_TOPOLOGY.indexingQueue} with prefetch ${CONSUMER_PREFETCH}`,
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

    try {
      parsed = parseOcrCompletedMessage(message);
    } catch (error) {
      this.logger.warn(
        `Rejecting non-processable OcrCompleted message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
      this.nackPermanently(message);
      return;
    }

    try {
      await this.processOcrCompleted.execute(parsed.event, {
        messageId: parsed.messageId,
      });
      this.acknowledge(message);
      this.logger.log(
        `OcrCompleted message ${parsed.messageId} processed and acknowledged`,
        'AmqpConsumerService',
      );
    } catch (error) {
      if (error instanceof OcrCompletedProcessingDeferredError) {
        this.logger.warn(
          `OcrCompleted message ${parsed.messageId} is valid but processing is deferred; leaving it unacknowledged`,
          'AmqpConsumerService',
        );
        return;
      }

      this.logger.error(
        `Unexpected error processing OcrCompleted message ${parsed.messageId}; leaving it unacknowledged: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
    }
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
    } catch (error) {
      this.logger.error(
        `Failed to nack AMQP message: ${this.describeError(error)}`,
        'AmqpConsumerService',
      );
    }
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
