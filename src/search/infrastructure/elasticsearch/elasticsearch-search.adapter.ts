import { EmbeddingProvider } from '../../domain/ports/embedding-provider.port';
import { SearchIndexStore } from '../../domain/ports/search-index-store.port';
import { ElasticsearchRequestError } from './elasticsearch.error';
import {
  IndexedDocumentsResult,
  IndexedDocumentsWindow,
  SearchQueryStore,
  SearchAccessContext,
} from '../../domain/ports/search-query-store.port';
import {
  buildPermissionFilter,
  buildSuggestContexts,
  MAX_SUGGEST_GROUPS,
} from '../../domain/services/permission-filter';
import {
  SearchDocumentRecord,
  SearchHitItem,
  SearchMode,
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from '../../domain/types/search.types';
import { elasticsearchRequestDuration } from '../../../shared/observability/elasticsearch-metrics';

/**
 * Dimension del campo embedding segun ADR-0016 (multilingual-e5-small,
 * 384 dims). El proveedor real se cablea en search-service#6; crear el
 * indice ya con 384 evita reindexar cuando llegue.
 */
export const EMBEDDING_DIMS = 384;

/**
 * Tope operativo de IDs por respuesta de reconciliacion y tamano de
 * pagina con search_after (ventana tipica de 24 h, mucho menor que el
 * tope; si se alcanza, la respuesta llega truncated=true).
 */
export const MAX_INDEXED_IDS_PER_RESPONSE = 10_000;
export const INDEXED_IDS_PAGE_SIZE = 5_000;

/**
 * Adaptador Elasticsearch detras del puerto SearchIndexStore, portado
 * desde la PoC (ocr-service/pocs/search-poc/src/elastic.adapter.ts) con
 * el bloque permissions del ADR-0015.
 */
export class ElasticsearchSearchAdapter
  implements SearchIndexStore, SearchQueryStore {
  constructor(
    private readonly baseUrl: string,
    private readonly indexName: string,
    private readonly embeddingProvider?: EmbeddingProvider,
    private readonly defaultVisibility: 'restricted' | 'open' = 'restricted',
  ) {}

  private async request<T = unknown>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    const stopTimer = elasticsearchRequestDuration.startTimer({
      method: init?.method ?? 'GET',
    });

    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers || {}),
        },
      });

      if (!res.ok) {
        const body = await res.text();
        throw new ElasticsearchRequestError(
          `Elasticsearch HTTP ${res.status} on ${path}: ${body}`,
          res.status,
          path,
        );
      }

      const result = (await res.json()) as T;
      stopTimer({ outcome: 'success' });
      return result;
    } catch (error) {
      stopTimer({ outcome: 'error' });
      throw error;
    }
  }

  /**
   * Sonda de readiness: el cluster debe responder, no estar en rojo
   * (amarillo es aceptable en despliegue single-node) y el indice debe
   * estar provisionado. ensureIndex es idempotente, de modo que la sonda
   * crea el indice de forma perezosa si el intento del boot encontro a
   * Elasticsearch todavia apagado.
   */
  async ping(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/_cluster/health`);
    if (!res.ok) {
      throw new ElasticsearchRequestError(
        `Elasticsearch cluster health HTTP ${res.status}`,
        res.status,
        '/_cluster/health',
      );
    }
    const health = (await res.json()) as { status?: string };
    if (health.status === 'red') {
      throw new Error('Elasticsearch cluster status is red');
    }
    await this.ensureIndex();
  }

  async ensureIndex(): Promise<void> {
    const headRes = await fetch(`${this.baseUrl}/${this.indexName}`, {
      method: 'HEAD',
    });
    if (headRes.ok) {
      return;
    }

    await this.request(`/${this.indexName}`, {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          number_of_shards: 1,
          number_of_replicas: 0,
          refresh_interval: '1s',
          analysis: {
            analyzer: {
              spanish_custom: {
                type: 'spanish',
              },
            },
          },
        },
        mappings: {
          properties: {
            document_id: { type: 'keyword' },
            job_id: { type: 'keyword' },
            last_event_id: { type: 'keyword' },
            title: {
              type: 'text',
              analyzer: 'spanish_custom',
              fields: {
                raw: { type: 'keyword' },
              },
            },
            title_suggest: {
              type: 'completion',
              analyzer: 'simple',
              contexts: [
                {
                  name: 'access',
                  type: 'category',
                },
              ],
            },
            content: {
              type: 'text',
              analyzer: 'spanish_custom',
            },
            correspondent: { type: 'keyword' },
            document_type: { type: 'keyword' },
            tags: { type: 'keyword' },
            language: { type: 'keyword' },
            page_count: { type: 'integer' },
            result_ref: { type: 'keyword', index: false },
            created_at: { type: 'date' },
            indexed_at: { type: 'date' },
            permissions: {
              properties: {
                owner_user_id: { type: 'keyword' },
                viewer_user_ids: { type: 'keyword' },
                viewer_group_ids: { type: 'keyword' },
              },
            },
            embedding: {
              type: 'dense_vector',
              dims: EMBEDDING_DIMS,
              index: true,
              similarity: 'cosine',
            },
          },
        },
      }),
    });
  }

  /**
   * Upsert por document_id: reindexar el mismo documento reemplaza la
   * version previa (last write wins), idempotente ante eventos repetidos.
   */
  async upsert(
    document: SearchDocumentRecord,
    refresh = false,
  ): Promise<void> {
    const suggestInput = [
      document.title || document.document_id,
      `${document.document_type} ${document.correspondent}`.trim(),
    ].filter((value) => value.length > 0);

    const accessValues: string[] = [];
    if (document.permissions?.owner_user_id !== undefined) {
      accessValues.push(`user:${document.permissions.owner_user_id}`);
    }
    for (const viewerId of document.permissions?.viewer_user_ids ?? []) {
      accessValues.push(`user:${viewerId}`);
    }
    for (const groupId of document.permissions?.viewer_group_ids ?? []) {
      accessValues.push(`group:${groupId}`);
    }
    if (accessValues.length === 0) {
      accessValues.push('unscoped');
    }

    const body = {
      ...document,
      title_suggest: {
        input: suggestInput,
        weight: Math.max(1, 20 - (document.page_count % 10)),
        contexts: {
          access: accessValues,
        },
      },
    };
    const qs = refresh ? '?refresh=true' : '';
    await this.request(
      `/${this.indexName}/_doc/${encodeURIComponent(document.document_id)}${qs}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  }

  async countDocuments(): Promise<number> {
    const res = await this.request<{ count: number }>(
      `/${this.indexName}/_count`,
    );
    return res.count;
  }

  /**
   * IDs de documentos indexados en una ventana de created_at, para la
   * reconciliacion por ventana temporal (comparacion contra los trabajos
   * SUCCEEDED de ocr-service). Sin filtro de permisos: es un endpoint
   * administrativo con scope search:admin.
   */
  async listIndexedIds(
    window: IndexedDocumentsWindow,
  ): Promise<IndexedDocumentsResult> {
    const filterClauses: Record<string, unknown>[] = [];

    if (window.dateFrom || window.dateTo) {
      const range: Record<string, string> = {};
      if (window.dateFrom) range.gte = window.dateFrom;
      if (window.dateTo) range.lte = window.dateTo;
      filterClauses.push({ range: { created_at: range } });
    }

    const documentIds: string[] = [];
    let searchAfter: unknown[] | undefined;
    let total = 0;

    while (documentIds.length < MAX_INDEXED_IDS_PER_RESPONSE) {
      const size = Math.min(
        INDEXED_IDS_PAGE_SIZE,
        MAX_INDEXED_IDS_PER_RESPONSE - documentIds.length,
      );

      const res = await this.request<{
        hits?: {
          total?: { value: number };
          hits?: Array<{ _id: string; sort?: unknown[] }>;
        };
      }>(`/${this.indexName}/_search`, {
        method: 'POST',
        body: JSON.stringify({
          size,
          _source: false,
          track_total_hits: true,
          sort: [{ document_id: 'asc' }],
          ...(searchAfter ? { search_after: searchAfter } : {}),
          query:
            filterClauses.length > 0
              ? { bool: { filter: filterClauses } }
              : { match_all: {} },
        }),
      });

      total = res.hits?.total?.value ?? documentIds.length;
      const hits = res.hits?.hits ?? [];

      for (const hit of hits) {
        documentIds.push(hit._id);
      }

      if (documentIds.length >= total || hits.length < size) {
        break;
      }

      searchAfter = hits[hits.length - 1]?.sort;

      if (searchAfter === undefined) {
        break;
      }
    }

    return {
      total,
      document_ids: documentIds,
      truncated: documentIds.length < total,
    };
  }

  async search(
    params: SearchQueryParams,
    access?: SearchAccessContext,
  ): Promise<SearchResponseDto> {
    const start = performance.now();
    const q = (params.q || '').trim();
    const mode: SearchMode = params.mode || 'fulltext';
    const page = Math.max(1, Number(params.page || 1));
    const pageSize = Math.min(50, Math.max(1, Number(params.page_size || 10)));
    const from = (page - 1) * pageSize;

    const filterClauses: Record<string, unknown>[] = [];
    if (params.document_type) {
      filterClauses.push({ term: { document_type: params.document_type } });
    }
    if (params.correspondent) {
      filterClauses.push({ term: { correspondent: params.correspondent } });
    }
    if (params.tag) {
      filterClauses.push({ term: { tags: params.tag } });
    }
    if (params.date_from || params.date_to) {
      const range: Record<string, string> = {};
      if (params.date_from) range.gte = params.date_from;
      if (params.date_to) range.lte = params.date_to;
      filterClauses.push({ range: { created_at: range } });
    }

    filterClauses.push(
      buildPermissionFilter({
        access,
        defaultVisibility: this.defaultVisibility,
      }),
    );

    const esBody: Record<string, unknown> = {
      from,
      size: pageSize,
      track_total_hits: true,
      highlight: {
        pre_tags: ['<mark>'],
        post_tags: ['</mark>'],
        fields: {
          title: { number_of_fragments: 1 },
          content: { fragment_size: 160, number_of_fragments: 2 },
        },
      },
    };

    if (mode === 'semantic' && q && this.embeddingProvider) {
      esBody.knn = {
        field: 'embedding',
        query_vector: await this.embeddingProvider.embed(q, 'query'),
        k: Math.max(10, pageSize),
        num_candidates: 50,
        ...(filterClauses.length > 0 ? { filter: filterClauses } : {}),
      };
    } else if (mode === 'hybrid' && q && this.embeddingProvider) {
      esBody.query = {
        bool: {
          should: [
            {
              multi_match: {
                query: q,
                fields: ['title^3', 'content'],
                fuzziness: 'AUTO',
              },
            },
          ],
          filter: filterClauses,
        },
      };
      esBody.knn = {
        field: 'embedding',
        query_vector: await this.embeddingProvider.embed(q, 'query'),
        k: Math.max(10, pageSize),
        num_candidates: 50,
        boost: 0.6,
        ...(filterClauses.length > 0 ? { filter: filterClauses } : {}),
      };
    } else {
      esBody.query = {
        bool: {
          must: q
            ? [
                {
                  multi_match: {
                    query: q,
                    fields: ['title^3', 'content'],
                    fuzziness: 'AUTO',
                  },
                },
              ]
            : [{ match_all: {} }],
          filter: filterClauses,
        },
      };
    }

    const res = await this.request<{
      hits?: {
        total?: { value: number };
        hits?: Array<{
          _score: number | null;
          _source: SearchHitItem & { content: string };
          highlight?: Record<string, string[]>;
        }>;
      };
    }>(`/${this.indexName}/_search`, {
      method: 'POST',
      body: JSON.stringify(esBody),
    });

    const tookMs = Number((performance.now() - start).toFixed(2));
    const hits = res.hits?.hits || [];
    const items: SearchHitItem[] = hits.map((h) => {
      const src = h._source;
      const highlights: string[] = [
        ...(h.highlight?.title || []),
        ...(h.highlight?.content || []),
      ];
      return {
        document_id: src.document_id,
        job_id: src.job_id,
        title: src.title,
        correspondent: src.correspondent,
        document_type: src.document_type,
        tags: src.tags,
        page_count: src.page_count,
        created_at: src.created_at,
        score: Number((h._score || 0).toFixed(4)),
        highlights:
          highlights.length > 0
            ? highlights
            : [src.content.slice(0, 140) + '...'],
      };
    });

    return {
      engine: 'elasticsearch',
      mode,
      query: q,
      total: res.hits?.total?.value ?? items.length,
      page,
      page_size: pageSize,
      took_ms: tookMs,
      items,
    };
  }

  async suggest(
    prefix: string,
    limit = 5,
    access?: SearchAccessContext,
  ): Promise<SuggestResponseDto> {
    const start = performance.now();
    const cleanPrefix = prefix.trim();

    const suggestContexts = buildSuggestContexts(
      access,
      this.defaultVisibility,
      MAX_SUGGEST_GROUPS,
    );

    if (suggestContexts.length === 0 && this.defaultVisibility === 'restricted') {
      return {
        engine: 'elasticsearch',
        prefix: cleanPrefix,
        took_ms: 0,
        suggestions: [],
      };
    }

    const res = await this.request<{
      suggest?: {
        title_suggester?: Array<{
          options?: Array<{
            text: string;
            _score: number;
            _source?: { title?: string; document_id?: string; document_type?: string };
          }>;
        }>;
      };
    }>(`/${this.indexName}/_search`, {
      method: 'POST',
      body: JSON.stringify({
        size: 0,
        _source: ['document_id', 'title', 'document_type'],
        suggest: {
          title_suggester: {
            prefix: cleanPrefix,
            completion: {
              field: 'title_suggest',
              size: limit,
              skip_duplicates: true,
              fuzzy: {
                fuzziness: 1,
              },
              contexts: {
                access: suggestContexts,
              },
            },
          },
        },
      }),
    });

    const tookMs = Number((performance.now() - start).toFixed(2));
    const options = res.suggest?.title_suggester?.[0]?.options || [];
    return {
      engine: 'elasticsearch',
      prefix: cleanPrefix,
      took_ms: tookMs,
      suggestions: options.map((opt) => ({
        text: opt._source?.title || opt.text,
        document_id: opt._source?.document_id || '',
        document_type: opt._source?.document_type || '',
        score: Number((opt._score || 0).toFixed(2)),
      })),
    };
  }
}
