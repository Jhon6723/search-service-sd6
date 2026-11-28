import type { ConsumeMessage } from 'amqplib';
import type { ProcessOcrCompletedUseCase } from '../../../search/application/use-cases/process-ocr-completed.use-case';
import { ElasticsearchRequestError } from '../../../search/infrastructure/elasticsearch/elasticsearch.error';
import type { JsonLogger } from '../../../shared/logging/json.logger';
import type { AmqpConnectionService } from './amqp-connection.service';
import {
  AmqpConsumerService,
  CONSUMER_PREFETCH,
} from './amqp-consumer.service';
import { ATTEMPT_HEADER } from './amqp-retry.publisher';
import type { AmqpRetryPublisher } from './amqp-retry.publisher';
import {
  indexingEvents,
  indexingRetries,
} from '../../../shared/observability/indexer-metrics';

interface ChannelMock {
  prefetch: jest.Mock;
  consume: jest.Mock;
  cancel: jest.Mock;
  ack: jest.Mock;
  nack: jest.Mock;
}

interface ConnectionServiceMock {
  ensureConnected: jest.Mock;
  registerDrainHandler: jest.Mock;
  getChannel: jest.Mock;
  close: jest.Mock;
}

interface ProcessorMock {
  execute: jest.Mock;
}

interface RetryPublisherMock {
  publishRetry: jest.Mock;
}

interface LoggerMock {
  log: jest.Mock;
  error: jest.Mock;
  warn: jest.Mock;
  debug: jest.Mock;
  verbose: jest.Mock;
  fatal: jest.Mock;
}

interface MessageOptions {
  body?: unknown;
  rawBody?: string;
  messageId?: string;
  type?: string;
  schemaVersion?: number;
  routingKey?: string;
  attempt?: number | string;
  timestamp?: number;
  extraHeaders?: Record<string, unknown>;
}

// AMQP timestamp: segundos desde epoch
const eventTimestamp = Math.floor(Date.parse('2026-11-20T00:00:00Z') / 1000);

const validBody = {
  job_id: 'job-1',
  artifact_ref: 'inbox/doc-42.pdf',
  result_ref: 'outputs/job-1/archive.pdf',
  external_reference: 'doc-42',
  correlation_id: 'corr-1',
  options: {},
  text: 'texto extraido',
  page_count: 2,
  language: 'spa',
  created_at: '2026-11-19T00:00:00Z',
  metadata: {
    title: 'Factura EPM',
    correspondent: 'EPM',
    document_type: 'factura',
    tags: ['hogar'],
    permissions: {
      owner_user_id: 7,
      viewer_user_ids: [7, 12],
      viewer_group_ids: [3],
    },
  },
};

const expectedEvent = {
  event_id: 'msg-1',
  event_type: 'OcrCompleted',
  occurred_at: new Date(eventTimestamp * 1000).toISOString(),
  correlation_id: 'corr-1',
  payload: {
    job_id: 'job-1',
    external_reference: 'doc-42',
    text: 'texto extraido',
    language: 'spa',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
    created_at: '2026-11-19T00:00:00Z',
    metadata: validBody.metadata,
  },
};

function createChannelMock(): ChannelMock {
  return {
    prefetch: jest.fn().mockResolvedValue({}),
    consume: jest.fn().mockResolvedValue({ consumerTag: 'consumer-1' }),
    cancel: jest.fn().mockResolvedValue({ consumerTag: 'consumer-1' }),
    ack: jest.fn(),
    nack: jest.fn(),
  };
}

function createConnectionServiceMock(
  channel: ChannelMock,
): ConnectionServiceMock {
  return {
    ensureConnected: jest.fn().mockResolvedValue(undefined),
    registerDrainHandler: jest.fn(),
    getChannel: jest.fn().mockReturnValue(channel),
    close: jest.fn().mockResolvedValue(undefined),
  };
}

function createLoggerMock(): LoggerMock {
  return {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    verbose: jest.fn(),
    fatal: jest.fn(),
  };
}

function createMessage(options: MessageOptions = {}): ConsumeMessage {
  const content =
    options.rawBody !== undefined
      ? options.rawBody
      : JSON.stringify(options.body ?? validBody);

  const headers: Record<string, unknown> = {
    'x-schema-version': options.schemaVersion ?? 1,
    ...(options.extraHeaders ?? {}),
  };

  if (options.attempt !== undefined) {
    headers[ATTEMPT_HEADER] = options.attempt;
  }

  return {
    content: Buffer.from(content),
    fields: {
      deliveryTag: 1,
      redelivered: false,
      exchange: 'ocr.events',
      routingKey: options.routingKey ?? 'ocr.completed.v1',
    },
    properties: {
      messageId: options.messageId ?? 'msg-1',
      type: options.type ?? 'OcrCompleted',
      correlationId: 'corr-1',
      timestamp: options.timestamp ?? eventTimestamp,
      headers,
    },
  } as unknown as ConsumeMessage;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function readCounter(
  counter: typeof indexingEvents | typeof indexingRetries,
  label: 'outcome' | 'queue',
  value: string,
): Promise<number> {
  const { values } = await counter.get();
  const sample = values.find(({ labels }) =>
    Object.entries(labels).some(([key, labelValue]) => key === label && labelValue === value),
  );
  return sample?.value ?? 0;
}

describe('AmqpConsumerService', () => {
  let channel: ChannelMock;
  let connectionService: ConnectionServiceMock;
  let processor: ProcessorMock;
  let retryPublisher: RetryPublisherMock;
  let logger: LoggerMock;
  let consumer: AmqpConsumerService;

  beforeEach(async () => {
    jest.clearAllMocks();
    channel = createChannelMock();
    connectionService = createConnectionServiceMock(channel);
    processor = {
      execute: jest.fn().mockResolvedValue({
        status: 'indexed',
        documentId: 'doc-42',
        eventId: 'evt-1',
      }),
    };
    retryPublisher = {
      publishRetry: jest.fn().mockResolvedValue(undefined),
    };
    logger = createLoggerMock();
    consumer = new AmqpConsumerService(
      connectionService as unknown as AmqpConnectionService,
      processor as unknown as ProcessOcrCompletedUseCase,
      retryPublisher as unknown as AmqpRetryPublisher,
      logger as unknown as JsonLogger,
      3,
    );

    await consumer.onModuleInit();
  });

  async function deliver(message: ConsumeMessage): Promise<void> {
    const handler = channel.consume.mock.calls[0][1] as (
      value: ConsumeMessage | null,
    ) => void;

    handler(message);
    await flush();
  }

  it('consumes search.indexing without auto-ack and with bounded prefetch', async () => {
    expect(channel.prefetch).toHaveBeenCalledWith(CONSUMER_PREFETCH);
    expect(channel.prefetch).toHaveBeenCalledWith(1);
    expect(channel.consume).toHaveBeenCalledWith(
      'search.indexing',
      expect.any(Function),
      { noAck: false },
    );
  });

  it('acknowledges a valid indexed message only after the use case resolves', async () => {
    const message = createMessage();

    await deliver(message);

    expect(processor.execute).toHaveBeenCalledWith(expectedEvent, {
      messageId: 'msg-1',
    });
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(retryPublisher.publishRetry).not.toHaveBeenCalled();
  });

  it('derives event_id from the AMQP messageId', async () => {
    const message = createMessage({ messageId: 'msg-42' });

    await deliver(message);

    expect(processor.execute).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: 'msg-42' }),
      { messageId: 'msg-42' },
    );
  });

  it('uses the AMQP timestamp as occurred_at', async () => {
    // AMQP timestamp en segundos (no milisegundos)
    const timestamp = Math.floor(Date.parse('2026-11-18T12:34:56Z') / 1000);
    const message = createMessage({ timestamp });

    await deliver(message);

    expect(processor.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        occurred_at: new Date(timestamp * 1000).toISOString(),
      }),
      { messageId: 'msg-1' },
    );
    expect(processor.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        occurred_at: '2026-11-18T12:34:56.000Z',
      }),
      { messageId: 'msg-1' },
    );
  });

  it('falls back to the reception time when the AMQP timestamp is absent', async () => {
    const before = Date.now();
    const message = createMessage();
    delete (message.properties as { timestamp?: number }).timestamp;

    await deliver(message);

    const event = processor.execute.mock.calls[0][0] as {
      occurred_at: string;
    };
    const occurredAt = Date.parse(event.occurred_at);

    expect(occurredAt).toBeGreaterThanOrEqual(before);
    expect(occurredAt).toBeLessThanOrEqual(Date.now());
  });

  it('rejects the legacy five-field flat body as poison', async () => {
    const message = createMessage({
      body: {
        job_id: 'job-1',
        artifact_ref: 'inbox/doc-42.pdf',
        options: {},
        external_reference: 'doc-42',
        correlation_id: 'corr-1',
      },
    });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(processor.execute).not.toHaveBeenCalled();
  });

  it('rejects a flat body without text, result_ref, page_count or language', async () => {
    const message = createMessage({
      body: {
        job_id: 'job-1',
        external_reference: 'doc-42',
        correlation_id: 'corr-1',
      },
    });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(processor.execute).not.toHaveBeenCalled();
  });

  it('acknowledges a duplicate without retrying', async () => {
    processor.execute.mockResolvedValue({
      status: 'duplicate',
      documentId: 'doc-42',
      eventId: 'evt-1',
    });
    const message = createMessage();

    const before = await readCounter(indexingEvents, 'outcome', 'duplicate');
    await deliver(message);
    expect(await readCounter(indexingEvents, 'outcome', 'duplicate')).toBe(before + 1);

    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(retryPublisher.publishRetry).not.toHaveBeenCalled();
  });

  it('rejects a message whose body is not valid JSON', async () => {
    const message = createMessage({ rawBody: '{' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(processor.execute).not.toHaveBeenCalled();
  });

  it('rejects a message without messageId', async () => {
    const message = createMessage({ messageId: '' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('rejects a message with an unexpected AMQP type', async () => {
    const message = createMessage({ type: 'JobQueued' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('rejects a message with an unexpected x-schema-version header', async () => {
    const message = createMessage({ schemaVersion: 2 });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('rejects a message with an unexpected routing key', async () => {
    const message = createMessage({ routingKey: 'ocr.completed.v2' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('rejects a message with a malformed attempt header', async () => {
    const message = createMessage({ attempt: 'not-a-number' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(processor.execute).not.toHaveBeenCalled();
  });

  it('sends a message that already exceeded the maximum attempts to the DLQ', async () => {
    const message = createMessage({ attempt: 4 });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(processor.execute).not.toHaveBeenCalled();
  });

  it('publishes a transient failure to the first retry queue and acks the original', async () => {
    processor.execute.mockRejectedValue(new Error('fetch failed'));
    const message = createMessage({ attempt: 1 });

    const before = await readCounter(indexingRetries, 'queue', 'search.indexing.retry.queue');
    await deliver(message);
    expect(await readCounter(indexingRetries, 'queue', 'search.indexing.retry.queue')).toBe(before + 1);

    expect(retryPublisher.publishRetry).toHaveBeenCalledWith(
      message,
      'search.indexing.retry.queue',
      2,
    );
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('advances to the next backoff queue on the second retry', async () => {
    processor.execute.mockRejectedValue(new Error('socket timeout'));
    const message = createMessage({ attempt: 2 });

    await deliver(message);

    expect(retryPublisher.publishRetry).toHaveBeenCalledWith(
      message,
      'search.indexing.retry.30s.queue',
      3,
    );
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('sends a transient failure on the last attempt to the DLQ', async () => {
    processor.execute.mockRejectedValue(new Error('fetch failed'));
    const message = createMessage({ attempt: 3 });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(retryPublisher.publishRetry).not.toHaveBeenCalled();
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('sends a permanent processing failure directly to the DLQ', async () => {
    processor.execute.mockRejectedValue(
      new ElasticsearchRequestError('Elasticsearch HTTP 400 on /_doc', 400),
    );
    const message = createMessage();

    const before = await readCounter(indexingEvents, 'outcome', 'dead_lettered');
    await deliver(message);
    expect(await readCounter(indexingEvents, 'outcome', 'dead_lettered')).toBe(before + 1);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(retryPublisher.publishRetry).not.toHaveBeenCalled();
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('requeues the original when retry publication fails', async () => {
    processor.execute.mockRejectedValue(new Error('fetch failed'));
    retryPublisher.publishRetry.mockRejectedValue(
      new Error('channel closed'),
    );
    const message = createMessage();

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, true);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('never requeues poison messages with nack(..., true)', async () => {
    const message = createMessage({ type: 'SomethingElse' });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalled();
    expect(
      channel.nack.mock.calls.every(
        (call: unknown[]) => call[2] === false,
      ),
    ).toBe(true);
  });

  it('cancels the consumer and waits for in-flight work on shutdown', async () => {
    let resolveProcessing!: (value: {
      status: string;
      documentId: string;
      eventId: string;
    }) => void;
    processor.execute.mockReturnValue(
      new Promise<{
        status: string;
        documentId: string;
        eventId: string;
      }>((resolve) => {
        resolveProcessing = resolve;
      }),
    );
    const message = createMessage();

    await deliver(message);

    let settled = false;
    const stopping = consumer.onModuleDestroy().then(() => {
      settled = true;
    });

    expect(channel.cancel).toHaveBeenCalledWith('consumer-1');
    await flush();
    expect(settled).toBe(false);

    resolveProcessing({
      status: 'indexed',
      documentId: 'doc-42',
      eventId: 'evt-1',
    });
    await stopping;

    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(connectionService.close).toHaveBeenCalledTimes(1);
  });
});
