import type { Channel } from 'amqplib';

export const AMQP_TOPOLOGY = {
  eventsExchange: 'ocr.events',
  completedRoutingKey: 'ocr.completed.v1',
  indexingQueue: 'search.indexing',
  retryQueue: 'search.indexing.retry.queue',
  retryTtlMs: 5000,
  deadLetterExchange: 'search.indexing.dlx',
  deadLetterQueue: 'search.indexing.dlq',
  deadLetterRoutingKey: 'search.indexing.failed',
} as const;

export async function declareTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(AMQP_TOPOLOGY.eventsExchange, 'topic', {
    durable: true,
  });

  await channel.assertExchange(AMQP_TOPOLOGY.deadLetterExchange, 'direct', {
    durable: true,
  });

  await channel.assertQueue(AMQP_TOPOLOGY.deadLetterQueue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });

  await channel.bindQueue(
    AMQP_TOPOLOGY.deadLetterQueue,
    AMQP_TOPOLOGY.deadLetterExchange,
    AMQP_TOPOLOGY.deadLetterRoutingKey,
  );

  await channel.assertQueue(AMQP_TOPOLOGY.indexingQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': AMQP_TOPOLOGY.deadLetterExchange,
      'x-dead-letter-routing-key': AMQP_TOPOLOGY.deadLetterRoutingKey,
    },
  });

  await channel.bindQueue(
    AMQP_TOPOLOGY.indexingQueue,
    AMQP_TOPOLOGY.eventsExchange,
    AMQP_TOPOLOGY.completedRoutingKey,
  );

  await channel.assertQueue(AMQP_TOPOLOGY.retryQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': AMQP_TOPOLOGY.retryTtlMs,
      'x-dead-letter-exchange': AMQP_TOPOLOGY.eventsExchange,
      'x-dead-letter-routing-key': AMQP_TOPOLOGY.completedRoutingKey,
    },
  });
}
