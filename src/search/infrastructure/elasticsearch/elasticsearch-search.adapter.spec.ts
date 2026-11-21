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

  describe('ensureIndex with ADR-0015 suggest contexts', () => {
    it('maps title_suggest as completion with an access category context', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(jsonResponse({ acknowledged: true }));

      await adapter.ensureIndex();

      const [, createInit] = fetchMock.mock.calls[1] as [
        string,
        RequestInit,
      ];
      const body = JSON.parse(createInit.body as string);
      const suggest = body.mappings.properties.title_suggest;

      expect(suggest.type).toBe('completion');
      expect(suggest.contexts).toEqual([
        { name: 'access', type: 'category' },
      ]);
    });
  });

  describe('upsert with permission contexts', () => {
    it('writes user:, group: and unscoped values into title_suggest.contexts.access', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ result: 'updated' }));

      await adapter.upsert(document);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(body.title_suggest.contexts.access).toEqual([
        'user:7',
        'user:7',
        'user:12',
        'group:3',
      ]);
    });

    it('writes unscoped when the document has no permissions', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ result: 'created' }));

      await adapter.upsert({ ...document, permissions: undefined });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(body.title_suggest.contexts.access).toEqual(['unscoped']);
    });
  });

  describe('search with permission filter', () => {
    const access = { userId: 7, groups: ['3', '5'] };

    it('includes the permission filter in the ES body for one identity', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          hits: { total: { value: 0 }, hits: [] },
        }),
      );

      await adapter.search({ q: 'contrato' }, access);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(body.query.bool.filter).toContainEqual({
        bool: {
          should: [
            { term: { 'permissions.owner_user_id': '7' } },
            { term: { 'permissions.viewer_user_ids': '7' } },
            { term: { 'permissions.viewer_group_ids': '3' } },
            { term: { 'permissions.viewer_group_ids': '5' } },
          ],
          minimum_should_match: 1,
        },
      });
    });

    it('denies every document when restricted and there is no identity', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          hits: { total: { value: 0 }, hits: [] },
        }),
      );

      const restrictedAdapter = new ElasticsearchSearchAdapter(
        'http://es.test:9200',
        'paperless_documents_v2',
        undefined,
        'restricted',
      );

      await restrictedAdapter.search({ q: 'contrato' });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(body.query.bool.filter).toContainEqual({
        bool: { must_not: [{ match_all: {} }] },
      });
    });

    it('produces a different filter for a different identity', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          hits: { total: { value: 0 }, hits: [] },
        }),
      );

      await adapter.search({ q: 'contrato' }, { userId: 99, groups: [] });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(body.query.bool.filter).toContainEqual({
        bool: {
          should: [
            { term: { 'permissions.owner_user_id': '99' } },
            { term: { 'permissions.viewer_user_ids': '99' } },
          ],
          minimum_should_match: 1,
        },
      });
    });
  });

  describe('suggest with access contexts', () => {
    it('sends the derived access contexts to Elasticsearch', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ suggest: { title_suggester: [{ options: [] }] } }),
      );

      await adapter.suggest('Poliza', 5, { userId: 7, groups: ['3'] });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string);

      expect(
        body.suggest.title_suggester.completion.contexts.access,
      ).toEqual(['user:7', 'group:3']);
    });

    it('does not call Elasticsearch when restricted and there are no contexts', async () => {
      await adapter.suggest('Poliza', 5);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
