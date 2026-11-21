import { createHash } from 'node:crypto';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from '../src/search/infrastructure/elasticsearch/elasticsearch-processed-event.store';

/**
 * Pruebas de integracion opt-in contra un Elasticsearch real: solo se
 * ejecutan cuando ELASTICSEARCH_NODE apunta a una instancia viva. Cada
 * proceso usa un indice unico y lo elimina en afterAll.
 */
const esNode = process.env.ELASTICSEARCH_NODE;
const describeIfEs = esNode ? describe : describe.skip;

const indexName = processedEventsIndexName(
  `paperless_documents_it_${process.pid}_${Date.now()}`,
);

function documentId(messageId: string): string {
  return createHash('sha256').update(messageId).digest('hex');
}

function documentUrl(messageId: string): string {
  return `${esNode}/${indexName}/_doc/${documentId(messageId)}`;
}

describeIfEs('ElasticsearchProcessedEventStore integration (opt-in)', () => {
  let store: ElasticsearchProcessedEventStore;

  beforeAll(async () => {
    store = new ElasticsearchProcessedEventStore(
      esNode as string,
      indexName,
    );
    await store.ensureIndex();
  });

  afterAll(async () => {
    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' });
  });

  it('claims a message only once', async () => {
    await expect(store.tryClaim('msg-once')).resolves.toBe('claimed');
    await expect(store.tryClaim('msg-once')).resolves.toBe('processing');
  });

  it('lets only one simultaneous claim win for the same messageId', async () => {
    const results = await Promise.all([
      store.tryClaim('msg-race'),
      store.tryClaim('msg-race'),
    ]);

    expect(results.filter((state) => state === 'claimed')).toHaveLength(1);
  });

  it('does not claim a message after markProcessed', async () => {
    await expect(store.tryClaim('msg-processed')).resolves.toBe('claimed');

    await store.markProcessed('msg-processed');

    await expect(store.tryClaim('msg-processed')).resolves.toBe('processed');
  });

  it('reclaims a message whose lease expired', async () => {
    const messageId = 'msg-expired';
    const write = await fetch(
      `${documentUrl(messageId)}?refresh=wait_for&op_type=create`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_id: messageId,
          state: 'processing',
          claimed_at: new Date(Date.now() - 10_000).toISOString(),
          lease_expires_at: new Date(Date.now() - 5_000).toISOString(),
        }),
      },
    );

    expect(write.ok).toBe(true);

    await expect(store.tryClaim(messageId)).resolves.toBe('claimed');

    const res = await fetch(documentUrl(messageId));
    const stored = (await res.json()) as {
      _source: { state: string; lease_expires_at: string };
    };

    expect(stored._source.state).toBe('processing');
    expect(Date.parse(stored._source.lease_expires_at)).toBeGreaterThan(
      Date.now(),
    );
  });

  it('uses a unique index per process', () => {
    expect(indexName).toContain(`_it_${process.pid}_`);
  });
});
