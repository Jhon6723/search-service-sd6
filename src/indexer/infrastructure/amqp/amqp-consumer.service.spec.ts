import type { ConsumeMessage } from 'amqplib';
import type { ProcessOcrCompletedUseCase } from '../../../search/application/use-cases/process-ocr-completed.use-case';
import { OcrCompletedProcessingDeferredError } from '../../../search/application/use-cases/process-ocr-completed.use-case';
import type { JsonLogger } from '../../../shared/logging/json.logger';
import type { AmqpConnectionService } from './amqp-connection.service';
import {
  AmqpConsumerService,
  CONSUMER_PREFETCH,
} from './amqp-consumer.service';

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
}

const validBody = {
  event_id: 'evt-1',
  event_type: 'OcrCompleted',
  occurred_at: '2026-11-20T00:00:00Z',
  correlation_id: 'corr-1',
  payload: {
    job_id: 'job-1',
    external_reference: 'doc-42',
    text: 'texto extraido',
    language: 'spa',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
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
      headers: {
        'x-schema-version': options.schemaVersion ?? 1,
      },
    },
  } as unknown as ConsumeMessage;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('AmqpConsumerService', () => {
  let channel: ChannelMock;
  let connectionService: ConnectionServiceMock;
  let processor: ProcessorMock;
  let logger: LoggerMock;
  let consumer: AmqpConsumerService;

  beforeEach(async () => {
    jest.clearAllMocks();
    channel = createChannelMock();
    connectionService = createConnectionServiceMock(channel);
    processor = {
      execute: jest
        .fn()
        .mockRejectedValue(
          new OcrCompletedProcessingDeferredError('not implemented'),
        ),
    };
    logger = createLoggerMock();
    consumer = new AmqpConsumerService(
      connectionService as unknown as AmqpConnectionService,
      processor as unknown as ProcessOcrCompletedUseCase,
      logger as unknown as JsonLogger,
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

  it.each([
    'job_id',
    'external_reference',
    'text',
    'language',
    'page_count',
    'result_ref',
  ])('rejects a payload without required field %s', async (field) => {
    const body = JSON.parse(JSON.stringify(validBody)) as {
      payload: Record<string, unknown>;
    };
    delete body.payload[field];
    const message = createMessage({ body });

    await deliver(message);

    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(processor.execute).not.toHaveBeenCalled();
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

  it('does not acknowledge a valid message when processing is deferred', async () => {
    const message = createMessage();

    await deliver(message);

    expect(processor.execute).toHaveBeenCalledWith(validBody, {
      messageId: 'msg-1',
    });
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('acknowledges only after the processing use case succeeds', async () => {
    processor.execute.mockResolvedValue(undefined);
    const message = createMessage();

    await deliver(message);

    expect(processor.execute).toHaveBeenCalledTimes(1);
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('leaves the message unacknowledged on an unexpected processing error', async () => {
    processor.execute.mockRejectedValue(new Error('Elasticsearch down'));
    const message = createMessage();

    await deliver(message);

    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('cancels the consumer and waits for in-flight work on shutdown', async () => {
    let resolveProcessing!: () => void;
    processor.execute.mockReturnValue(
      new Promise<void>((resolve) => {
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

    resolveProcessing();
    await stopping;

    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(connectionService.close).toHaveBeenCalledTimes(1);
  });
});
