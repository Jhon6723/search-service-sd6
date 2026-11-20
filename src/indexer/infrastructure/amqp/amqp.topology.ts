import type { Channel } from 'amqplib';

export interface RetryQueueDefinition {
  queue: string;
  ttlMs: number;
}

/**
 * Backoff progresivo de search.indexing. Los mensajes se publican en la
 * cola del siguiente intento y, al vencer su TTL, el DLX los devuelve a
 * ocr.events con la routing key original. Un fallo persistente no se
 * reencola indefinidamente: el consumidor aplica el maximo de intentos
 * configurado y luego hace nack sin requeue hacia search.indexing.dlq.
 */
export const RETRY_BACKOFF_MS = [5_000, 30_000, 120_000] as const;

export const RETRY_QUEUES: readonly RetryQueueDefinition[] = [
  {
    queue: 'search.indexing.retry.queue',
    ttlMs: RETRY_BACKOFF_MS[0],
  },
  {
    queue: 'search.indexing.retry.30s.queue',
    ttlMs: RETRY_BACKOFF_MS[1],
  },
  {
    queue: 'search.indexing.retry.2m.queue',
    ttlMs: RETRY_BACKOFF_MS[2],
  },
];

export const AMQP_TOPOLOGY = {
  eventsExchange: 'ocr.events',
  completedRoutingKey: 'ocr.completed.v1',
  indexingQueue: 'search.indexing',
  retryQueue: RETRY_QUEUES[0].queue,
  retryTtlMs: RETRY_QUEUES[0].ttlMs,
  retryQueues: RETRY_QUEUES,
  deadLetterExchange: 'search.indexing.dlx',
  deadLetterQueue: 'search.indexing.dlq',
  deadLetterRoutingKey: 'search.indexing.failed',
} as const;

export function retryQueueForNextAttempt(
  nextAttempt: number,
): RetryQueueDefinition {
  const index = Math.min(
    Math.max(nextAttempt - 2, 0),
    RETRY_QUEUES.length - 1,
  );

  return RETRY_QUEUES[index];
}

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

  for (const retryQueue of AMQP_TOPOLOGY.retryQueues) {
    await channel.assertQueue(retryQueue.queue, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-message-ttl': retryQueue.ttlMs,
        'x-dead-letter-exchange': AMQP_TOPOLOGY.eventsExchange,
        'x-dead-letter-routing-key': AMQP_TOPOLOGY.completedRoutingKey,
      },
    });
  }
}
