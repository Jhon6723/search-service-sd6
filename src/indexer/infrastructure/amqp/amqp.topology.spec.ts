import type { Channel } from 'amqplib';
import {
  AMQP_TOPOLOGY,
  RETRY_BACKOFF_MS,
  declareTopology,
  retryQueueForNextAttempt,
} from './amqp.topology';

interface ChannelMock {
  assertExchange: jest.Mock;
  assertQueue: jest.Mock;
  bindQueue: jest.Mock;
}

function createChannelMock(): ChannelMock {
  return {
    assertExchange: jest.fn().mockResolvedValue({}),
    assertQueue: jest.fn().mockResolvedValue({}),
    bindQueue: jest.fn().mockResolvedValue({}),
  };
}

function asChannel(channel: ChannelMock): Channel {
  return channel as unknown as Channel;
}

describe('declareTopology', () => {
  it('declares ocr.events as a durable topic exchange', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));

    expect(channel.assertExchange).toHaveBeenCalledWith(
      'ocr.events',
      'topic',
      { durable: true },
    );
  });

  it('declares search.indexing as a durable quorum queue with its DLX', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));

    expect(channel.assertQueue).toHaveBeenCalledWith('search.indexing', {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': 'search.indexing.dlx',
        'x-dead-letter-routing-key': 'search.indexing.failed',
      },
    });
  });

  it('binds search.indexing to ocr.events with ocr.completed.v1', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));

    expect(channel.bindQueue).toHaveBeenCalledWith(
      'search.indexing',
      'ocr.events',
      'ocr.completed.v1',
    );
  });

  it('declares progressive retry queues with their TTL and DLX', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));

    expect(RETRY_BACKOFF_MS).toEqual([5000, 30000, 120000]);
    expect(AMQP_TOPOLOGY.retryQueues).toHaveLength(3);
    expect(channel.assertQueue).toHaveBeenCalledWith(
      'search.indexing.retry.queue',
      {
        durable: true,
        arguments: {
          'x-queue-type': 'quorum',
          'x-message-ttl': 5000,
          'x-dead-letter-exchange': 'ocr.events',
          'x-dead-letter-routing-key': 'ocr.completed.v1',
        },
      },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith(
      'search.indexing.retry.30s.queue',
      {
        durable: true,
        arguments: {
          'x-queue-type': 'quorum',
          'x-message-ttl': 30000,
          'x-dead-letter-exchange': 'ocr.events',
          'x-dead-letter-routing-key': 'ocr.completed.v1',
        },
      },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith(
      'search.indexing.retry.2m.queue',
      {
        durable: true,
        arguments: {
          'x-queue-type': 'quorum',
          'x-message-ttl': 120000,
          'x-dead-letter-exchange': 'ocr.events',
          'x-dead-letter-routing-key': 'ocr.completed.v1',
        },
      },
    );
  });

  it('declares the direct DLX, the quorum DLQ and their binding', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));

    expect(channel.assertExchange).toHaveBeenCalledWith(
      'search.indexing.dlx',
      'direct',
      { durable: true },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith('search.indexing.dlq', {
      durable: true,
      arguments: { 'x-queue-type': 'quorum' },
    });
    expect(channel.bindQueue).toHaveBeenCalledWith(
      'search.indexing.dlq',
      'search.indexing.dlx',
      'search.indexing.failed',
    );
  });

  it('is idempotent when invoked repeatedly with the same arguments', async () => {
    const channel = createChannelMock();

    await declareTopology(asChannel(channel));
    await declareTopology(asChannel(channel));

    expect(channel.assertExchange).toHaveBeenCalledTimes(4);
    expect(channel.assertQueue).toHaveBeenCalledTimes(10);
    expect(channel.bindQueue).toHaveBeenCalledTimes(4);

    expect(channel.assertQueue.mock.calls).toEqual([
      ['search.indexing.dlq', expect.any(Object)],
      ['search.indexing', expect.any(Object)],
      ['search.indexing.retry.queue', expect.any(Object)],
      ['search.indexing.retry.30s.queue', expect.any(Object)],
      ['search.indexing.retry.2m.queue', expect.any(Object)],
      ['search.indexing.dlq', expect.any(Object)],
      ['search.indexing', expect.any(Object)],
      ['search.indexing.retry.queue', expect.any(Object)],
      ['search.indexing.retry.30s.queue', expect.any(Object)],
      ['search.indexing.retry.2m.queue', expect.any(Object)],
    ]);
  });
});

describe('retryQueueForNextAttempt', () => {
  it('selects the progressive backoff queue and caps at the last level', () => {
    expect(retryQueueForNextAttempt(2).ttlMs).toBe(5000);
    expect(retryQueueForNextAttempt(3).ttlMs).toBe(30000);
    expect(retryQueueForNextAttempt(4).ttlMs).toBe(120000);
    expect(retryQueueForNextAttempt(5).ttlMs).toBe(120000);
    expect(retryQueueForNextAttempt(1).ttlMs).toBe(5000);
  });
});
