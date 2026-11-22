import * as amqp from 'amqplib';
import { DlqAdmin } from '../src/admin/dlq-admin';
import { AmqpConnectionService } from '../src/indexer/infrastructure/amqp/amqp-connection.service';
import { AmqpConsumerService } from '../src/indexer/infrastructure/amqp/amqp-consumer.service';
import { AmqpRetryPublisher } from '../src/indexer/infrastructure/amqp/amqp-retry.publisher';
import {
  ATTEMPT_HEADER,
  RETRY_QUEUE_HEADER,
} from '../src/indexer/infrastructure/amqp/amqp-retry.publisher';
import { AMQP_TOPOLOGY } from '../src/indexer/infrastructure/amqp/amqp.topology';
import { ProcessOcrCompletedUseCase } from '../src/search/application/use-cases/process-ocr-completed.use-case';
import { JsonLogger } from '../src/shared/logging/json.logger';

/**
 * Reproceso de la DLQ de indexacion (opt-in) contra RabbitMQ real:
 * un mensaje poison (cuerpo que viola el contrato) va a
 * search.indexing.dlq; list-dlq lo inspecciona sin consumirlo y
 * redrive-dlq lo reencola con x-attempt=1 para un presupuesto fresco de
 * reintentos. Requiere RUN_DLQ_E2E=1 y RABBITMQ_URL (docker compose up -d
 * rabbitmq). No usa Elasticsearch: el poison se rechaza en validacion,
 * antes del claim.
 */
const runE2E = process.env.RUN_DLQ_E2E === '1';
const rabbitmqUrl = process.env.RABBITMQ_URL;
const describeIfE2E = runE2E && rabbitmqUrl ? describe : describe.skip;

jest.setTimeout(45_000);

const silentLogger = {
  log: (): void => undefined,
  error: (): void => undefined,
  warn: (): void => undefined,
  debug: (): void => undefined,
  verbose: (): void => undefined,
  fatal: (): void => undefined,
} as unknown as JsonLogger;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describeIfE2E('DLQ de indexacion: list-dlq y redrive-dlq (opt-in)', () => {
  let connectionService: AmqpConnectionService;
  let consumer: AmqpConsumerService | null = null;
  let publisherConnection: amqp.ChannelModel | null = null;
  let publisherChannel: amqp.ConfirmChannel | null = null;
  let probeChannel: amqp.Channel | null = null;

  const SEARCH_QUEUES = [
    AMQP_TOPOLOGY.indexingQueue,
    ...AMQP_TOPOLOGY.retryQueues.map((queue) => queue.queue),
    AMQP_TOPOLOGY.deadLetterQueue,
  ];

  async function purgeQueues(channel: amqp.Channel): Promise<void> {
    for (const queue of SEARCH_QUEUES) {
      await channel.purgeQueue(queue).catch(() => undefined);
    }
  }

  async function publishPoison(messageId: string): Promise<void> {
    if (publisherChannel === null) {
      throw new Error('publisher channel is not ready');
    }

    publisherChannel.publish(
      AMQP_TOPOLOGY.eventsExchange,
      AMQP_TOPOLOGY.completedRoutingKey,
      Buffer.from(JSON.stringify({ job_id: 'job-dlq-e2e' })),
      {
        persistent: true,
        contentType: 'application/json',
        messageId,
        type: 'OcrCompleted',
        timestamp: Math.floor(Date.now() / 1000),
        headers: { 'x-schema-version': 1 },
      },
    );

    await publisherChannel.waitForConfirms();
  }

  async function waitForQueueCount(
    queue: string,
    minimum: number,
    timeoutMs = 20_000,
  ): Promise<number> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (probeChannel === null) {
        throw new Error('probe channel is not ready');
      }

      const { messageCount } = await probeChannel.checkQueue(queue);

      if (messageCount >= minimum) {
        return messageCount;
      }

      await delay(200);
    }

    throw new Error(`Timed out waiting for ${minimum} message(s) in ${queue}`);
  }

  beforeAll(async () => {
    process.env.RABBITMQ_URL = rabbitmqUrl as string;
    publisherConnection = await amqp.connect(rabbitmqUrl as string);
    publisherChannel = await publisherConnection.createConfirmChannel();
    probeChannel = await publisherConnection.createChannel();

    const topologyChannel = await publisherConnection.createChannel();
    await purgeQueues(topologyChannel);
    await topologyChannel.close();

    connectionService = new AmqpConnectionService(
      { url: rabbitmqUrl as string },
      silentLogger,
    );
    await connectionService.ensureConnected();
  });

  afterAll(async () => {
    await consumer?.onModuleDestroy().catch(() => undefined);
    await connectionService?.close().catch(() => undefined);
    await publisherConnection?.close().catch(() => undefined);
  });

  beforeEach(async () => {
    if (probeChannel !== null) {
      await purgeQueues(probeChannel);
    }
  });

  it('poison -> DLQ -> list -> redrive con presupuesto fresco de intentos', async () => {
    // Consumidor con un use case que no debe llegar a ejecutarse: el
    // poison se rechaza en validacion antes del claim.
    const execute = jest.fn();
    const useCase = {
      execute,
    } as unknown as ProcessOcrCompletedUseCase;

    consumer = new AmqpConsumerService(
      connectionService,
      useCase,
      new AmqpRetryPublisher(connectionService, silentLogger),
      silentLogger,
      4,
    );
    await consumer.onModuleInit();

    // 1. Mensaje poison (falta external_reference, text, language,
    //    page_count y result_ref): validacion permanente -> DLQ directa.
    await publishPoison('msg-dlq-e2e-1');
    await waitForQueueCount(AMQP_TOPOLOGY.deadLetterQueue, 1);
    expect(execute).not.toHaveBeenCalled();

    // 2. list-dlq inspecciona sin consumir.
    const dlqAdmin = new DlqAdmin();
    const listed = await dlqAdmin.list(10);

    expect(listed.queue).toBe(AMQP_TOPOLOGY.deadLetterQueue);
    expect(listed.depth).toBe(1);
    expect(listed.messages[0]).toEqual(
      expect.objectContaining({
        messageId: 'msg-dlq-e2e-1',
        jobId: 'job-dlq-e2e',
      }),
    );

    const afterList = await waitForQueueCount(
      AMQP_TOPOLOGY.deadLetterQueue,
      1,
    );
    expect(afterList).toBe(1);

    // 3. Detiene el consumidor para observar el reencolado de forma
    //    determinista (prefetch 1 se lo comeria antes del peek).
    await consumer.onModuleDestroy();
    consumer = null;

    // 4. redrive-dlq reencola hacia la cola de retry con x-attempt=1.
    const redriven = await dlqAdmin.redrive(10);
    expect(redriven.redriven).toBe(1);
    expect(redriven.messages[0].messageId).toBe('msg-dlq-e2e-1');
    expect(
      await waitForQueueCount(AMQP_TOPOLOGY.retryQueue, 1),
    ).toBe(1);

    if (probeChannel === null) {
      throw new Error('probe channel is not ready');
    }

    const retryMessage = await probeChannel.get(AMQP_TOPOLOGY.retryQueue, {
      noAck: false,
    });

    if (retryMessage === false) {
      throw new Error(`Expected a message in ${AMQP_TOPOLOGY.retryQueue}`);
    }

    expect(retryMessage.properties.messageId).toBe('msg-dlq-e2e-1');
    expect(retryMessage.properties.headers?.[ATTEMPT_HEADER]).toBe(1);
    expect(retryMessage.properties.headers?.[RETRY_QUEUE_HEADER]).toBe(
      AMQP_TOPOLOGY.retryQueue,
    );
    // Se devuelve para que el ciclo complete hacia search.indexing.
    await probeChannel.nack(retryMessage, false, true);

    // 5. Tras el TTL de 5 s el mensaje reingresa a search.indexing.
    await waitForQueueCount(AMQP_TOPOLOGY.indexingQueue, 1);

    const requeued = await probeChannel.get(AMQP_TOPOLOGY.indexingQueue, {
      noAck: false,
    });

    if (requeued === false) {
      throw new Error(`Expected a message in ${AMQP_TOPOLOGY.indexingQueue}`);
    }

    expect(requeued.properties.messageId).toBe('msg-dlq-e2e-1');
    expect(requeued.properties.headers?.[ATTEMPT_HEADER]).toBe(1);
    // Limpieza: vuelve a la DLQ para el afterEach.
    await probeChannel.nack(requeued, false, false);
  });
});
