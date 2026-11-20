import { createHash } from 'node:crypto';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from './elasticsearch-processed-event.store';

const baseUrl = 'http://elasticsearch:9200';
const indexName = 'paperless_documents_v1_processed_events';

function response(status: number, body = ''): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as Response;
}

function documentId(messageId: string): string {
  return createHash('sha256').update(messageId).digest('hex');
}

describe('ElasticsearchProcessedEventStore', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('derives the processed events index from the search index', () => {
    expect(processedEventsIndexName('paperless_documents_v1')).toBe(
      'paperless_documents_v1_processed_events',
    );
  });

  it('reports an unknown message as not processed', async () => {
    fetchMock
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(404));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.isProcessed('msg-1')).resolves.toBe(false);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${baseUrl}/${indexName}`,
      { method: 'HEAD' },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${baseUrl}/${indexName}/_doc/${documentId('msg-1')}`,
    );
  });

  it('reports a stored message as processed', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200, '{"found":true}'));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.isProcessed('msg-1')).resolves.toBe(true);
  });

  it('marks a message as processed using a deterministic document id', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(201));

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
    ) as Record<string, unknown>;
    expect(body.message_id).toBe('msg-1');
    expect(typeof body.processed_at).toBe('string');
  });

  it('creates the processed events index only once when missing', async () => {
    fetchMock
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.isProcessed('msg-1')).resolves.toBe(false);
    await expect(store.isProcessed('msg-2')).resolves.toBe(true);

    const headCalls = fetchMock.mock.calls.filter(
      (call: unknown[]) =>
        (call[1] as { method?: string } | undefined)?.method === 'HEAD',
    );
    expect(headCalls).toHaveLength(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${baseUrl}/${indexName}`,
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('fails closed when the index cannot be checked', async () => {
    fetchMock.mockResolvedValueOnce(response(500, 'cluster unavailable'));

    const store = new ElasticsearchProcessedEventStore(baseUrl, indexName);

    await expect(store.isProcessed('msg-1')).rejects.toThrow(
      'Elasticsearch HTTP 500 checking processed events index',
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
