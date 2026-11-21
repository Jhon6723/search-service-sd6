import { SearchDocumentRecord } from '../../domain/types/search.types';
import { ElasticsearchSearchAdapter } from './elasticsearch-search.adapter';

const document: SearchDocumentRecord = {
  document_id: 'doc-42',
  job_id: 'job-1',
  last_event_id: 'evt-1',
  title: 'Factura EPM',
  content: 'pago de energia electrica',
  correspondent: 'EPM',
  document_type: 'factura',
  tags: ['hogar'],
  language: 'es',
  page_count: 2,
  result_ref: 'outputs/job-1/archive.pdf',
  created_at: '2026-11-19T00:00:00Z',
  indexed_at: '2026-11-20T00:00:00Z',
  permissions: {
    owner_user_id: 7,
    viewer_user_ids: [7, 12],
    viewer_group_ids: [3],
  },
};

function jsonResponse(body: unknown, init?: { status?: number }): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ElasticsearchSearchAdapter', () => {
  let adapter: ElasticsearchSearchAdapter;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    adapter = new ElasticsearchSearchAdapter(
      'http://es.test:9200',
      'paperless_documents_v1',
    );
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  describe('ensureIndex', () => {
    it('creates the index with PoC mappings and ADR-0015 permissions when missing', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(jsonResponse({ acknowledged: true }));

      await adapter.ensureIndex();

      const [createUrl, createInit] = fetchMock.mock.calls[1] as [
        string,
        RequestInit,
      ];
      expect(createUrl).toBe(
        'http://es.test:9200/paperless_documents_v1',
      );
      expect(createInit.method).toBe('PUT');

      const body = JSON.parse(createInit.body as string);
      const props = body.mappings.properties;
      expect(props.title.analyzer).toBe('spanish_custom');
      expect(props.title_suggest.type).toBe('completion');
      expect(props.embedding).toMatchObject({
        type: 'dense_vector',
        dims: 384,
        similarity: 'cosine',
      });
      expect(props.result_ref).toMatchObject({
        type: 'keyword',
        index: false,
      });
      expect(props.permissions.properties).toEqual({
        owner_user_id: { type: 'keyword' },
        viewer_user_ids: { type: 'keyword' },
        viewer_group_ids: { type: 'keyword' },
      });
      expect(body.settings.number_of_replicas).toBe(0);
    });

    it('skips creation when the index already exists', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

      await adapter.ensureIndex();

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('upsert', () => {
    it('puts the document under _doc/{document_id} with the suggest payload', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ result: 'updated' }));

      await adapter.upsert(document);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'http://es.test:9200/paperless_documents_v1/_doc/doc-42',
      );
      expect(init.method).toBe('PUT');

      const body = JSON.parse(init.body as string);
      expect(body.document_id).toBe('doc-42');
      expect(body.last_event_id).toBe('evt-1');
      expect(body.permissions.owner_user_id).toBe(7);
      expect(body.title_suggest.input).toEqual([
        'Factura EPM',
        'factura EPM',
      ]);
    });

    it('falls back to document_id in the suggest input when metadata is absent', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ result: 'created' }));

      await adapter.upsert({
        ...document,
        title: '',
        correspondent: '',
        document_type: '',
        permissions: undefined,
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);
      expect(body.title_suggest.input).toEqual(['doc-42']);
    });
  });

  describe('ping', () => {
    it('resolves when the cluster is healthy and the index exists', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ status: 'yellow' }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      await expect(adapter.ping()).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('provisions the index lazily when it is still missing', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ status: 'green' }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(jsonResponse({ acknowledged: true }));

      await expect(adapter.ping()).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('throws when the cluster reports red', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'red' }));

      await expect(adapter.ping()).rejects.toThrow('red');
    });

    it('throws when Elasticsearch does not answer HTTP 200', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

      await expect(adapter.ping()).rejects.toThrow('503');
    });
  });
});
