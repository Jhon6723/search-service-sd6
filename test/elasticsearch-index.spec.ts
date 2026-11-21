import { SearchDocumentRecord } from '../src/search/domain/types/search.types';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';

/**
 * Pruebas de integracion opt-in contra un Elasticsearch real: solo se
 * ejecutan cuando ELASTICSEARCH_NODE apunta a una instancia viva (p.ej.
 * docker compose up -d elasticsearch). En CI sin la variable se omiten.
 */
const esNode = process.env.ELASTICSEARCH_NODE;
const describeIfEs = esNode ? describe : describe.skip;

const indexName = `paperless_documents_it_${process.pid}`;

const document: SearchDocumentRecord = {
  document_id: 'doc-it-1',
  job_id: 'job-it-1',
  last_event_id: 'evt-it-1',
  title: 'Factura de prueba integracion',
  content: 'texto extraido por el motor ocr sobre la factura',
  correspondent: 'EPM',
  document_type: 'factura',
  tags: ['integracion'],
  language: 'es',
  page_count: 3,
  result_ref: 'outputs/job-it-1/archive.pdf',
  created_at: '2026-11-19T00:00:00Z',
  indexed_at: '2026-11-20T00:00:00Z',
  permissions: {
    owner_user_id: 7,
    viewer_user_ids: [7, 12],
    viewer_group_ids: [3],
  },
};

describeIfEs('Elasticsearch integration (opt-in)', () => {
  let adapter: ElasticsearchSearchAdapter;

  beforeAll(async () => {
    adapter = new ElasticsearchSearchAdapter(esNode as string, indexName);
    await adapter.ensureIndex();
  });

  afterAll(async () => {
    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' });
  });

  it('creates the index with the PoC mappings and ADR-0015 permissions', async () => {
    const res = await fetch(`${esNode}/${indexName}/_mapping`);
    interface MappingField {
      analyzer?: string;
      type?: string;
      dims?: number;
      properties?: Record<string, { type?: string }>;
    }
    const body = (await res.json()) as Record<
      string,
      { mappings: { properties: Record<string, MappingField> } }
    >;
    const props = body[indexName].mappings.properties;

    expect(props.title.analyzer).toBe('spanish_custom');
    expect(props.title_suggest.type).toBe('completion');
    expect(props.embedding.dims).toBe(384);
    expect(props.permissions.properties?.viewer_user_ids?.type).toBe(
      'keyword',
    );
  });

  it('is idempotent: upserting the same document_id keeps a single doc', async () => {
    await adapter.upsert(document);
    await adapter.upsert(
      { ...document, title: 'Factura de prueba integracion v2' },
      true,
    );

    expect(await adapter.countDocuments()).toBe(1);

    const res = await fetch(
      `${esNode}/${indexName}/_doc/${document.document_id}`,
    );
    const stored = (await res.json()) as {
      _source: { title: string; permissions: { owner_user_id: number } };
    };
    expect(stored._source.title).toBe('Factura de prueba integracion v2');
    expect(stored._source.permissions.owner_user_id).toBe(7);
  });

  it('answers a basic fulltext query for the document owner', async () => {
    const response = await adapter.search(
      {
        q: 'factura',
        mode: 'fulltext',
      },
      { userId: 7, groups: [] },
    );

    expect(response.total).toBeGreaterThanOrEqual(1);
    expect(response.items[0].document_id).toBe('doc-it-1');
  });

  it('hides the document without an access context (fail-closed)', async () => {
    const response = await adapter.search({
      q: 'factura',
      mode: 'fulltext',
    });

    expect(response.total).toBe(0);
  });
});