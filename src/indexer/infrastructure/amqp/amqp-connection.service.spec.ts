import type { Channel, ChannelModel } from 'amqplib';
import * as amqp from 'amqplib';
import type { RabbitMqConfig } from '../../../shared/config/rabbitmq.config';
import type { JsonLogger } from '../../../shared/logging/json.logger';
import {
  AmqpConnectionService,
  maskAmqpUrl,
} from './amqp-connection.service';

jest.mock('amqplib', () => ({ connect: jest.fn() }));

interface ChannelMock {
  assertExchange: jest.Mock;
  assertQueue: jest.Mock;
  bindQueue: jest.Mock;
  close: jest.Mock;
  on: jest.Mock;
}

interface ConnectionMock {
  createConfirmChannel: jest.Mock;
  close: jest.Mock;
  on: jest.Mock;
}

interface LoggerMock {
  log: jest.Mock;
  error: jest.Mock;
  warn: jest.Mock;
  debug: jest.Mock;
  verbose: jest.Mock;
  fatal: jest.Mock;
}

const connectMock = amqp.connect as unknown as jest.Mock;
const config: RabbitMqConfig = {
  url: 'amqp://indexer:supersecret@rabbitmq:5672',
};

function createChannelMock(): ChannelMock {
  return {
    assertExchange: jest.fn().mockResolvedValue({}),
    assertQueue: jest.fn().mockResolvedValue({}),
    bindQueue: jest.fn().mockResolvedValue({}),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
  };
}

function createConnectionMock(channel: ChannelMock): ConnectionMock {
  return {
    createConfirmChannel: jest.fn().mockResolvedValue(channel),
    close: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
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

function createService(logger: LoggerMock): AmqpConnectionService {
  return new AmqpConnectionService(
    config,
    logger as unknown as JsonLogger,
  );
}

class TestableConnectionService extends AmqpConnectionService {
  readonly exitMock = jest.fn();

  protected override exitProcess(code: number): void {
    this.exitMock(code);
  }
}

function emitted(mock: jest.Mock, event: string): (...args: unknown[]) => void {
  const call = mock.mock.calls.find(([name]) => name === event) as
    | [string, (...args: unknown[]) => void]
    | undefined;

  if (call === undefined) {
    throw new Error(`no '${event}' listener registered`);
  }

  return call[1];
}

function asChannelModel(connection: ConnectionMock): ChannelModel {
  return connection as unknown as ChannelModel;
}

describe('AmqpConnectionService', () => {
  let channel: ChannelMock;
  let connection: ConnectionMock;
  let logger: LoggerMock;

  beforeEach(() => {
    jest.clearAllMocks();
    channel = createChannelMock();
    connection = createConnectionMock(channel);
    logger = createLoggerMock();
    connectMock.mockResolvedValue(asChannelModel(connection));
  });

  it('connects, creates the channel, declares the topology and exposes the channel', async () => {
    const service = createService(logger);

    await service.onModuleInit();

    expect(connectMock).toHaveBeenCalledWith(config.url, {
      timeout: 5000,
    });
    expect(connection.createConfirmChannel).toHaveBeenCalledTimes(1);
    expect(channel.assertExchange).toHaveBeenCalledWith(
      'ocr.events',
      'topic',
      { durable: true },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith('search.indexing', {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': 'search.indexing.dlx',
        'x-dead-letter-routing-key': 'search.indexing.failed',
      },
    });
    expect(channel.bindQueue).toHaveBeenCalledWith(
      'search.indexing',
      'ocr.events',
      'ocr.completed.v1',
    );
    expect(service.getChannel()).toBe(channel as unknown as Channel);
  });

  it('masks credentials when logging the broker url', async () => {
    const service = createService(logger);

    await service.onModuleInit();

    const logged = logger.log.mock.calls.flat().join(' ');

    expect(logged).toContain('amqp://***:***@rabbitmq:5672');
    expect(logged).not.toContain('supersecret');
    expect(logged).not.toContain(config.url);
  });

  it('fails closed with a clear error when the broker is unavailable', async () => {
    connectMock.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5672'));
    const service = createService(logger);

    await expect(service.onModuleInit()).rejects.toThrow(
      'RabbitMQ connection failed for amqp://***:***@rabbitmq:5672: ECONNREFUSED 127.0.0.1:5672',
    );

    expect(() => service.getChannel()).toThrow(
      'RabbitMQ channel is not initialized',
    );
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain(
      'supersecret',
    );
  });

  it('closes the connection if topology declaration fails', async () => {
    channel.assertQueue.mockRejectedValueOnce(
      new Error('PRECONDITION_FAILED - inequivalent arg'),
    );
    const service = createService(logger);

    await expect(service.onModuleInit()).rejects.toThrow(
      'RabbitMQ initialization failed',
    );

    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(() => service.getChannel()).toThrow(
      'RabbitMQ channel is not initialized',
    );
  });

  it('closes the channel before the connection and is idempotent on destroy', async () => {
    const service = createService(logger);
    await service.onModuleInit();

    await service.onModuleDestroy();

    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(channel.close.mock.invocationCallOrder[0]).toBeLessThan(
      connection.close.mock.invocationCallOrder[0],
    );
    expect(() => service.getChannel()).toThrow(
      'RabbitMQ channel is not initialized',
    );

    await service.onModuleDestroy();

    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('does not open a second connection when initialized twice', async () => {
    const service = createService(logger);

    await service.onModuleInit();
    await service.onModuleInit();

    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('shares a single connection attempt for concurrent callers', async () => {
    const service = createService(logger);

    await Promise.all([
      service.ensureConnected(),
      service.ensureConnected(),
    ]);

    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('runs drain handlers before closing the channel', async () => {
    const service = createService(logger);
    await service.onModuleInit();

    const order: string[] = [];
    channel.close.mockImplementation(async () => {
      order.push('channel');
    });
    service.registerDrainHandler(async () => {
      order.push('drain');
    });

    await service.close();

    expect(order).toEqual(['drain', 'channel']);
  });

  describe('fail-fast on unexpected close', () => {
    it('exits when the connection closes outside a graceful shutdown', async () => {
      const service = new TestableConnectionService(
        config,
        logger as unknown as JsonLogger,
      );
      await service.onModuleInit();

      emitted(connection.on, 'close')(new Error('broker went away'));

      expect(service.exitMock).toHaveBeenCalledWith(1);
      expect(logger.error.mock.calls.flat().join(' ')).toContain(
        'connection closed unexpectedly',
      );
    });

    it('exits when the channel closes outside a graceful shutdown', async () => {
      const service = new TestableConnectionService(
        config,
        logger as unknown as JsonLogger,
      );
      await service.onModuleInit();

      emitted(channel.on, 'close')();

      expect(service.exitMock).toHaveBeenCalledWith(1);
    });

    it('does not exit when the close is part of a graceful shutdown', async () => {
      const service = new TestableConnectionService(
        config,
        logger as unknown as JsonLogger,
      );
      await service.onModuleInit();

      const closing = service.close();
      emitted(channel.on, 'close')();
      emitted(connection.on, 'close')();
      await closing;

      expect(service.exitMock).not.toHaveBeenCalled();
    });

    it('does not register close listeners if topology declaration fails', async () => {
      channel.assertExchange.mockRejectedValue(new Error('boom'));
      const service = new TestableConnectionService(
        config,
        logger as unknown as JsonLogger,
      );

      await expect(service.onModuleInit()).rejects.toThrow();

      expect(
        connection.on.mock.calls.some(([name]) => name === 'close'),
      ).toBe(false);
    });
  });
});

describe('maskAmqpUrl', () => {
  it('masks username and password', () => {
    expect(
      maskAmqpUrl('amqp://user:password@rabbitmq:5672/vhost'),
    ).toBe('amqp://***:***@rabbitmq:5672/vhost');
  });

  it('keeps urls without credentials untouched', () => {
    expect(maskAmqpUrl('amqp://rabbitmq:5672')).toBe(
      'amqp://rabbitmq:5672',
    );
  });

  it('does not leak the raw value when the url is invalid', () => {
    expect(maskAmqpUrl('not-a-valid-url')).toBe('<invalid-amqp-url>');
  });
});
