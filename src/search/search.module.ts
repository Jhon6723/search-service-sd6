import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { JsonLogger } from '../shared/logging/json.logger';
import {
  SEARCH_CONFIG,
  loadSearchConfig,
  SearchConfig,
} from '../shared/config/search.config';
import { SEARCH_INDEX_STORE } from './domain/ports/search-index-store.port';
import { SEARCH_QUERY_STORE } from './domain/ports/search-query-store.port';
import {
  EMBEDDING_PROVIDER,
  EmbeddingProvider,
} from './domain/ports/embedding-provider.port';
import { PROCESSED_EVENT_STORE } from './application/ports/processed-event-store.port';
import { ElasticsearchSearchAdapter } from './infrastructure/elasticsearch/elasticsearch-search.adapter';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from './infrastructure/elasticsearch/elasticsearch-processed-event.store';
import { TransformersEmbeddingProvider } from './infrastructure/embedding/transformers-embedding.provider';

@Module({
  providers: [
    {
      provide: SEARCH_CONFIG,
      useFactory: loadSearchConfig,
    },
    {
      provide: ElasticsearchSearchAdapter,
      useFactory: (
        config: SearchConfig,
        embeddingProvider?: EmbeddingProvider,
      ) =>
        new ElasticsearchSearchAdapter(
          config.elasticsearchNode,
          config.indexName,
          embeddingProvider,
          config.defaultVisibility,
        ),
      inject: [SEARCH_CONFIG, { token: EMBEDDING_PROVIDER, optional: true }],
    },
    {
      provide: SEARCH_INDEX_STORE,
      useExisting: ElasticsearchSearchAdapter,
    },
    {
      provide: SEARCH_QUERY_STORE,
      useExisting: ElasticsearchSearchAdapter,
    },
    {
      provide: PROCESSED_EVENT_STORE,
      useFactory: (config: SearchConfig) =>
        new ElasticsearchProcessedEventStore(
          config.elasticsearchNode,
          processedEventsIndexName(config.indexName),
        ),
      inject: [SEARCH_CONFIG],
    },
    {
      provide: EMBEDDING_PROVIDER,
      useFactory: (config: SearchConfig) =>
        config.semanticEnabled
          ? new TransformersEmbeddingProvider(config.embeddingModel)
          : undefined,
      inject: [SEARCH_CONFIG],
    },
  ],
  exports: [SEARCH_CONFIG, SEARCH_INDEX_STORE, SEARCH_QUERY_STORE, PROCESSED_EVENT_STORE, EMBEDDING_PROVIDER, ElasticsearchSearchAdapter],
})
export class SearchModule implements OnModuleInit {
  constructor(
    @Inject(ElasticsearchSearchAdapter)
    private readonly adapter: ElasticsearchSearchAdapter,
  ) {}

  /**
   * Migracion del indice paperless_documents_v2: ensureIndex es
   * idempotente, el primer entrypoint en levantar (API o indexador) lo
   * crea y los demas lo detectan existente. Si Elasticsearch aun no
   * responde el boot continua igualmente —liveness debe sobrevivir— y
   * la sonda de readiness reintenta el provisionamiento en cada llamada,
   * de modo que el indice se crea en cuanto el cluster llega.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.adapter.ensureIndex();
    } catch (error) {
      new JsonLogger('search-index-init').warn({
        message:
          'Index initialization deferred to readiness: Elasticsearch unreachable',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
