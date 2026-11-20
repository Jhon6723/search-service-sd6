import { Inject, Module, OnModuleInit } from '@nestjs/common';
import {
  SEARCH_CONFIG,
  loadSearchConfig,
  SearchConfig,
} from '../shared/config/search.config';
import { SEARCH_INDEX_STORE } from './domain/ports/search-index-store.port';
import {
  EMBEDDING_PROVIDER,
  EmbeddingProvider,
} from './domain/ports/embedding-provider.port';
import { ElasticsearchSearchAdapter } from './infrastructure/elasticsearch/elasticsearch-search.adapter';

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
        ),
      inject: [SEARCH_CONFIG, { token: EMBEDDING_PROVIDER, optional: true }],
    },
    {
      provide: SEARCH_INDEX_STORE,
      useExisting: ElasticsearchSearchAdapter,
    },
  ],
  exports: [SEARCH_INDEX_STORE, ElasticsearchSearchAdapter],
})
export class SearchModule implements OnModuleInit {
  constructor(
    @Inject(ElasticsearchSearchAdapter)
    private readonly adapter: ElasticsearchSearchAdapter,
  ) {}

  /**
   * Migracion del indice paperless_documents_v1: ensureIndex es
   * idempotente, el primer entrypoint en levantar (API o indexador) lo
   * crea y los demas lo detectan existente. Si Elasticsearch no responde
   * el proceso falla al boot, coherente con la config fail-closed;
   * compose ordena el arranque con depends_on healthy y la readiness
   * cubre caidas en caliente.
   */
  async onModuleInit(): Promise<void> {
    await this.adapter.ensureIndex();
  }
}
