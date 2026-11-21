import { createHash } from 'node:crypto';
import {
  ElasticsearchProcessedEventStore,
  PROCESSED_EVENT_CLAIM_LEASE_MS,
  processedEventsIndexName,
} from './elasticsearch-processed-event.store';

const baseUrl = 'http://elasticsearch:9200';
const indexName = 'paperless_documents_v1_processed_events';

function response(status: number, body = ''): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    json: async () => JSON.parse(body),
  } as Response;
}

function jsonResponse(status: number, body: unknown): Response {
  return response(status, JSON.stringify(body));
}

function documentId(messageId: string): string {
  return createHash('sha256').update(messageId).digest('hex');
}

describe('ElasticsearchProcessedEventStore', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('derives the processed events index from the search index', () => {
    expect(processedEventsIndexName('paperless_documents_v1')).toBe(
      'paperless_documents_v1_processed_events',
    );
  });

  it('claims a new message atomically with a processing lease', async () => {
    fetchMock
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(jsonResponse(201, { result: 'created' }));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('claimed');

    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${baseUrl}/${indexName}/_doc/${documentId('msg-1')}?refresh=wait_for&op_type=create`,
      expect.objectContaining({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const body = JSON.parse(
      fetchMock.mock.calls[2][1].body as string,
    ) as Record<string, string>;
    expect(body.message_id).toBe('msg-1');
    expect(body.state).toBe('processing');
    expect(Date.parse(body.lease_expires_at)).toBeGreaterThan(Date.now());
    expect(Date.parse(body.lease_expires_at)).toBeLessThanOrEqual(
      Date.now() + PROCESSED_EVENT_CLAIM_LEASE_MS,
    );
  });

  it('reports an already processed message as processed', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'version conflict' }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          _seq_no: 3,
          _primary_term: 1,
          _source: { state: 'processed' },
        }),
      );

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('processed');
  });

  it('reports a live processing lease as processing, not as duplicate', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'version conflict' }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          _seq_no: 3,
          _primary_term: 1,
          _source: {
            state: 'processing',
            lease_expires_at: new Date(Date.now() + 1000).toISOString(),
          },
        }),
      );

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('processing');
  });

  it('reclaims an expired lease with optimistic concurrency', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'version conflict' }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          _seq_no: 7,
          _primary_term: 2,
          _source: {
            state: 'processing',
            lease_expires_at: new Date(Date.now() - 1).toISOString(),
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { result: 'updated' }));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('claimed');

    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      `${baseUrl}/${indexName}/_doc/${documentId('msg-1')}?refresh=wait_for&if_seq_no=7&if_primary_term=2`,
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('reports processing when it loses an optimistic race for an expired lease', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'version conflict' }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          _seq_no: 7,
          _primary_term: 2,
          _source: {
            state: 'processing',
            lease_expires_at: new Date(Date.now() - 1).toISOString(),
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'version conflict' }),
      );

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('processing');
  });

  it('marks a claimed message as processed', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(jsonResponse(200, { result: 'updated' }));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await store.markProcessed('msg-1');

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${baseUrl}/${indexName}/_doc/${documentId('msg-1')}?refresh=wait_for`,
      expect.objectContaining({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const body = JSON.parse(
      fetchMock.mock.calls[1][1].body as string,
    ) as Record<string, string>;
    expect(body.message_id).toBe('msg-1');
    expect(body.state).toBe('processed');
    expect(typeof body.processed_at).toBe('string');
  });

  it('creates the processed events index only once when missing', async () => {
    fetchMock
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(jsonResponse(201, { result: 'created' }))
      .mockResolvedValueOnce(jsonResponse(201, { result: 'created' }));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).resolves.toBe('claimed');
    await expect(store.tryClaim('msg-2')).resolves.toBe('claimed');

    const headCalls = fetchMock.mock.calls.filter(
      (call: unknown[]) =>
        (call[1] as { method?: string } | undefined)?.method === 'HEAD',
    );
    expect(headCalls).toHaveLength(1);
  });

  it('fails closed when the claim cannot be created', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(400, 'malformed claim'));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.tryClaim('msg-1')).rejects.toThrow(
      'Elasticsearch HTTP 400 on paperless_documents_v1_processed_events processed event claim: malformed claim',
    );
  });

  it('fails closed when marking a message cannot be persisted', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(503, 'write rejected'));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.markProcessed('msg-1')).rejects.toThrow(
      'Elasticsearch HTTP 503 on paperless_documents_v1_processed_events processed event write: write rejected',
    );
  });
});
