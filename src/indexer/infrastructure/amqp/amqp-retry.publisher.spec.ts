import type { ConsumeMessage } from 'amqplib';
import type { AmqpConnectionService } from './amqp-connection.service';
import { JsonLogger } from '../../../shared/logging/json.logger';
import {
  ATTEMPT_HEADER,
  AmqpRetryPublisher,
  ORIGINAL_MESSAGE_ID_HEADER,
  RETRY_QUEUE_HEADER,
} from './amqp-retry.publisher';

interface LoggerMock {
  log: jest.Mock;
  error: jest.Mock;
  warn: jest.Mock;
  debug: jest.Mock;
  verbose: jest.Mock;
  fatal: jest.Mock;
}

function createMessage(): ConsumeMessage {
  return {
    content: Buffer.from('{"event_id":"evt-1"}'),
    properties: {
      messageId: 'msg-1',
      correlationId: 'corr-1',
      type: 'OcrCompleted',
      contentType: 'application/json',
      timestamp: 123,
      headers: {
        'x-schema-version': 1,
        'x-attempt': 1,
      },
    },
  } as unknown as ConsumeMessage;
}

describe('AmqpRetryPublisher', () => {
  const logger: LoggerMock = {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    verbose: jest.fn(),
    fatal: jest.fn(),
  };

  function createChannel(
    callback: (error: Error | null) => void,
  ): { sendToQueue: jest.Mock } {
    return {
      sendToQueue: jest.fn((_q, _c, _o, cb) => cb(callback(null))),
    };
  }

  it('publishes the original content with the next attempt header', async () => {
    const channel = createChannel((error) => error);
    const connection = {
      getChannel: jest.fn().mockReturnValue(channel),
    };
    const publisher = new AmqpRetryPublisher(
      connection as unknown as AmqpConnectionService,
      logger as unknown as JsonLogger,
    );
    const message = createMessage();

    await publisher.publishRetry(
      message,
      'search.indexing.retry.queue',
      2,
    );

    expect(channel.sendToQueue).toHaveBeenCalledTimes(1);
    const [queue, content, options] = channel.sendToQueue.mock.calls[0] as [
      string,
      Buffer,
      Record<string, unknown>,
    ];

    expect(queue).toBe('search.indexing.retry.queue');
    expect(content.toString()).toBe('{"event_id":"evt-1"}');
    expect(options.persistent).toBe(true);
    expect(options.messageId).toBe('msg-1');
    expect(options.correlationId).toBe('corr-1');
    expect(options.type).toBe('OcrCompleted');
    expect(options.headers).toMatchObject({
      'x-schema-version': 1,
      [ATTEMPT_HEADER]: 2,
      [ORIGINAL_MESSAGE_ID_HEADER]: 'msg-1',
      [RETRY_QUEUE_HEADER]: 'search.indexing.retry.queue',
    });
  });

  it('rejects when the broker does not confirm the retry', async () => {
    const channel = {
      sendToQueue: jest.fn((_q, _c, _o, cb) =>
        cb(new Error('channel closed')),
      ),
    };
    const connection = {
      getChannel: jest.fn().mockReturnValue(channel),
    };
    const publisher = new AmqpRetryPublisher(
      connection as unknown as AmqpConnectionService,
      logger as unknown as JsonLogger,
    );

    await expect(
      publisher.publishRetry(
        createMessage(),
        'search.indexing.retry.queue',
        2,
      ),
    ).rejects.toThrow('channel closed');
  });

  it('rejects an invalid attempt without publishing', async () => {
    const channel = createChannel((error) => error);
    const connection = {
      getChannel: jest.fn().mockReturnValue(channel),
    };
    const publisher = new AmqpRetryPublisher(
      connection as unknown as AmqpConnectionService,
      logger as unknown as JsonLogger,
    );

    await expect(
      publisher.publishRetry(
        createMessage(),
        'search.indexing.retry.queue',
        0,
      ),
    ).rejects.toThrow('Invalid retry attempt: 0');

    expect(channel.sendToQueue).not.toHaveBeenCalled();
  });
});
