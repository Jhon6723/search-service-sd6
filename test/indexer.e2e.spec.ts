import * as amqp from 'amqplib';
import { AmqpConnectionService } from '../src/indexer/infrastructure/amqp/amqp-connection.service';
import { AmqpConsumerService } from '../src/indexer/infrastructure/amqp/amqp-consumer.service';
import { AmqpRetryPublisher } from '../src/indexer/infrastructure/amqp/amqp-retry.publisher';
import { ATTEMPT_HEADER } from '../src/indexer/infrastructure/amqp/amqp-retry.publisher';
import { AMQP_TOPOLOGY } from '../src/indexer/infrastructure/amqp/amqp.topology';
import { ProcessOcrCompletedUseCase } from '../src/search/application/use-cases/process-ocr-completed.use-case';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from '../src/search/infrastructure/elasticsearch/elasticsearch-processed-event.store';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';
import { JsonLogger } from '../src/shared/logging/json.logger';

/**
 * E2E opt-in del indexador contra RabbitMQ y Elasticsearch reales.
 * Requiere RUN_INDEXER_E2E=1, RABBITMQ_URL y ELASTICSEARCH_NODE.
 *
 * La falla transitoria de los casos 4 y 5 es inyectada por el test; no
 * representa un fallo real del broker ni de Elasticsearch. Los fixtures
 * siguen el contrato plano del ADR-0015 que Search implementa, pero no
 * demuestran compatibilidad con el productor real hasta que ocr-service
 * emita text, result_ref, page_count y language en cada OcrCompleted.
 */
const runE2E = process.env.RUN_INDEXER_E2E === '1';
const rabbitmqUrl = process.env.RABBITMQ_URL;
const esNode = process.env.ELASTICSEARCH_NODE;
const describeIfE2E =
  runE2E && rabbitmqUrl && esNode ? describe : describe.skip;

jest.setTimeout(30_000);

const SEARCH_QUEUES = [
  AMQP_TOPOLOGY.indexingQueue,
  ...AMQP_TOPOLOGY.retryQueues.map((queue) => queue.queue),
  AMQP_TOPOLOGY.deadLetterQueue,
];

const indexPrefix = `paperless_documents_e2e_${process.pid}_${Date.now()}`;

const silentLogger = {
  log: (): void => undefined,
  error: (): void => undefined,
  warn: (): void => undefined,
  debug: (): void => undefined,
  verbose: (): void => undefined,
  fatal: (): void => undefined,
} as unknown as JsonLogger;

interface FlatOcrCompleted {
  job_id: string;
  artifact_ref: string;
  result_ref: string;
  external_reference: string;
  correlation_id: string;
  options: Record<string, unknown>;
  text: string;
  page_count: number;
  language: string;
  created_at?: string;
  metadata?: Record<string, unknown>;
}

function flatEvent(overrides: Partial<FlatOcrCompleted> = {}): FlatOcrCompleted {
  return {
    job_id: 'job-e2e-1',
    artifact_ref: 'inbox/doc-e2e-1.pdf',
    result_ref: 'outputs/job-e2e-1/archive.pdf',
    external_reference: 'doc-e2e-1',
    correlation_id: 'corr-e2e-1',
    options: {},
    text: 'factura electronica de prueba e2e',
    page_count: 1,
    language: 'spa',
    created_at: '2026-11-19T00:00:00Z',
    metadata: {
      title: 'Factura E2E',
      correspondent: 'EPM',
      document_type: 'factura',
      tags: ['e2e'],
      permissions: {
        owner_user_id: 7,
        viewer_user_ids: [7, 12],
        viewer_group_ids: [3],
      },
    },
    ...overrides,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describeIfE2E('Indexer end-to-end (opt-in)', () => {
  let indexName: string;
  let testCounter = 0;
  let connectionService: AmqpConnectionService;
  let consumer: AmqpConsumerService | null = null;
  let publisherConnection: amqp.ChannelModel | null = null;
  let publisherChannel: amqp.ConfirmChannel | null = null;
  let topologyChannel: amqp.Channel | null = null;
  let adapter: ElasticsearchSearchAdapter;
  let processedStore: ElasticsearchProcessedEventStore;

  beforeAll(async () => {
    publisherConnection = await amqp.connect(rabbitmqUrl as string);
    publisherChannel = await publisherConnection.createConfirmChannel();
    topologyChannel = await publisherConnection.createChannel();
  });

  afterAll(async () => {
    await publisherConnection?.close();
  });

  beforeEach(async () => {
    indexName = `${indexPrefix}_${++testCounter}`;
    adapter = new ElasticsearchSearchAdapter(esNode as string, indexName);
    await adapter.ensureIndex();
    processedStore = new ElasticsearchProcessedEventStore(
      esNode as string,
      processedEventsIndexName(indexName),
    );

    connectionService = new AmqpConnectionService(
      { url: rabbitmqUrl as string },
      silentLogger,
    );
    await connectionService.ensureConnected();

    if (topologyChannel !== null) {
      await purgeSearchQueues(topologyChannel);
    }
  });

  afterEach(async () => {
    await consumer?.onModuleDestroy();
    consumer = null;

    if (topologyChannel !== null) {
      await purgeSearchQueues(topologyChannel).catch(() => undefined);
    }

    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' });
  });

  function startConsumer(
    processor: ProcessOcrCompletedUseCase,
    maxAttempts = 4,
  ): void {
    consumer = new AmqpConsumerService(
      connectionService,
      processor,
      new AmqpRetryPublisher(connectionService, silentLogger),
      silentLogger,
      maxAttempts,
    );
  }

  async function startAndWait(
    processor: ProcessOcrCompletedUseCase,
    maxAttempts = 4,
  ): Promise<void> {
    startConsumer(processor, maxAttempts);
    await consumer?.onModuleInit();
  }

  function realUseCase(): ProcessOcrCompletedUseCase {
    return new ProcessOcrCompletedUseCase(
      adapter,
      processedStore,
    );
  }

  async function publish(
    body: unknown,
    messageId: string,
  ): Promise<void> {
    if (publisherChannel === null) {
      throw new Error('publisher channel is not ready');
    }

    publisherChannel.publish(
      AMQP_TOPOLOGY.eventsExchange,
      AMQP_TOPOLOGY.completedRoutingKey,
      Buffer.from(JSON.stringify(body)),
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

  async function getDocument(
    documentId: string,
  ): Promise<Record<string, unknown> | null> {
    const res = await fetch(
      `${esNode}/${indexName}/_doc/${encodeURIComponent(documentId)}`,
    );

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Elasticsearch GET failed with ${res.status}`);
    }

    const body = (await res.json()) as {
      _source?: Record<string, unknown>;
    };

    return body._source ?? null;
  }

  async function waitFor<T>(
    probe: () => Promise<T | null | undefined | false>,
    description: string,
    timeoutMs = 15_000,
    intervalMs = 200,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const value = await probe();

      if (value !== null && value !== undefined && value !== false) {
        return value;
      }

      await delay(intervalMs);
    }

    throw new Error(`Timed out waiting for ${description}`);
  }

  async function queueCount(queue: string): Promise<number> {
    if (topologyChannel === null) {
      throw new Error('topology channel is not ready');
    }

    const info = await topologyChannel.checkQueue(queue);
    return info.messageCount;
  }

  async function waitForQueueCount(
    queue: string,
    minimum: number,
    timeoutMs = 15_000,
  ): Promise<number> {
    return waitFor(
      async () => {
        const count = await queueCount(queue);
        return count >= minimum ? count : null;
      },
      `${minimum} message(s) in ${queue}`,
      timeoutMs,
    );
  }

  async function peekRetryMessage(
    queue: string,
  ): Promise<amqp.GetMessage> {
    if (topologyChannel === null) {
      throw new Error('topology channel is not ready');
    }

    const message = await topologyChannel.get(queue, { noAck: false });

    if (message === false) {
      throw new Error(`Expected a message in ${queue}`);
    }

    topologyChannel.nack(message, false, true);
    return message;
  }

  it('indexes a valid flat event and acknowledges it', async () => {
    await startAndWait(realUseCase());

    await publish(flatEvent(), 'msg-e2e-valid');

    const document = await waitFor(
      () => getDocument('doc-e2e-1'),
      'the indexed document in Elasticsearch',
    );

    expect(document.job_id).toBe('job-e2e-1');
    expect(document.content).toBe('factura electronica de prueba e2e');
    expect(document.title).toBe('Factura E2E');
    expect(document.last_event_id).toBe('msg-e2e-valid');

    const search = await waitFor(
      async () => {
        // Identidad del dueño del fixture (owner_user_id 7): con la
        // politica restricted por defecto, sin contexto de acceso el
        // filtro de permisos no deja ver ningun documento.
        const result = await adapter.search(
          {
            q: 'factura',
            mode: 'fulltext',
          },
          { userId: 7, groups: [] },
        );
        return result.total >= 1 ? result : null;
      },
      'the document to become searchable',
    );
    expect(search.items[0].document_id).toBe('doc-e2e-1');

    await consumer?.stopConsuming();
    expect(await queueCount(AMQP_TOPOLOGY.indexingQueue)).toBe(0);
  });

  it('keeps a single document and ignores a duplicate messageId', async () => {
    const calls: string[] = [];
    const real = realUseCase();
    const processor = {
      execute: async (
        event: Parameters<ProcessOcrCompletedUseCase['execute']>[0],
        context: Parameters<ProcessOcrCompletedUseCase['execute']>[1],
      ) => {
        calls.push(context.messageId);
        return real.execute(event, context);
      },
    } as unknown as ProcessOcrCompletedUseCase;

    await startAndWait(processor);

    await publish(flatEvent(), 'msg-e2e-duplicate');
    await waitFor(
      () => getDocument('doc-e2e-1'),
      'the first indexed document',
    );

    const markerRes = await fetch(
      `${esNode}/${indexName}/_update/${encodeURIComponent('doc-e2e-1')}?refresh=wait_for`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc: { external_marker: 'keep-me' } }),
      },
    );
    expect(markerRes.ok).toBe(true);

    await publish(flatEvent(), 'msg-e2e-duplicate');
    await waitFor(
      async () => (calls.length === 2 ? true : null),
      'the duplicate delivery to be consumed',
    );

    const document = await getDocument('doc-e2e-1');
    expect(document?.external_marker).toBe('keep-me');
    expect(await adapter.countDocuments()).toBe(1);
  });

  it('routes invalid bodies to the DLQ without retrying', async () => {
    await startAndWait(realUseCase());

    await publish({}, 'msg-e2e-invalid-empty');
    await publish(
      {
        job_id: 'job-legacy',
        artifact_ref: 'inbox/legacy.pdf',
        options: {},
        external_reference: 'doc-legacy',
        correlation_id: 'corr-legacy',
      },
      'msg-e2e-invalid-legacy',
    );

    expect(
      await waitForQueueCount(AMQP_TOPOLOGY.deadLetterQueue, 2),
    ).toBeGreaterThanOrEqual(2);
    expect(await queueCount(AMQP_TOPOLOGY.indexingQueue)).toBe(0);

    for (const retryQueue of AMQP_TOPOLOGY.retryQueues) {
      expect(await queueCount(retryQueue.queue)).toBe(0);
    }
  });

  it('retries an injected transient failure and indexes on the next attempt', async () => {
    const real = realUseCase();
    let attempts = 0;
    const processor = {
      execute: async (
        event: Parameters<ProcessOcrCompletedUseCase['execute']>[0],
        context: Parameters<ProcessOcrCompletedUseCase['execute']>[1],
      ) => {
        attempts += 1;

        if (attempts === 1) {
          throw new Error('fetch failed');
        }

        return real.execute(event, context);
      },
    } as unknown as ProcessOcrCompletedUseCase;

    await startAndWait(processor, 4);

    await publish(flatEvent(), 'msg-e2e-transient');

    await waitForQueueCount(AMQP_TOPOLOGY.retryQueue, 1);
    const retryMessage = await peekRetryMessage(AMQP_TOPOLOGY.retryQueue);

    expect(retryMessage.properties.messageId).toBe('msg-e2e-transient');
    expect(retryMessage.properties.headers?.[ATTEMPT_HEADER]).toBe(2);

    await waitFor(
      () => getDocument('doc-e2e-1'),
      'the document indexed after the retry',
      20_000,
    );

    expect(attempts).toBe(2);
  });

  it('sends a persistent transient failure to the DLQ after maxAttempts', async () => {
    const processor = {
      execute: async () => {
        throw new Error('fetch failed');
      },
    } as unknown as ProcessOcrCompletedUseCase;

    await startAndWait(processor, 2);

    await publish(flatEvent(), 'msg-e2e-max-attempts');

    expect(
      await waitForQueueCount(AMQP_TOPOLOGY.deadLetterQueue, 1, 20_000),
    ).toBeGreaterThanOrEqual(1);

    const deadLetter = await peekRetryMessage(AMQP_TOPOLOGY.deadLetterQueue);

    expect(deadLetter.properties.messageId).toBe('msg-e2e-max-attempts');
    expect(deadLetter.properties.headers?.[ATTEMPT_HEADER]).toBe(2);
    expect(await queueCount(AMQP_TOPOLOGY.indexingQueue)).toBe(0);

    for (const retryQueue of AMQP_TOPOLOGY.retryQueues) {
      expect(await queueCount(retryQueue.queue)).toBe(0);
    }
  });
});

async function purgeSearchQueues(channel: amqp.Channel): Promise<void> {
  for (const queue of SEARCH_QUEUES) {
    await channel.purgeQueue(queue);
  }
}
