import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module';

/**
 * Entrypoint del indexador. Importar SearchModule asegura el indice al
 * boot y deja SEARCH_INDEX_STORE disponible para el consumidor AMQP de
 * la cola search.indexing (search-service#3).
 */
@Module({
  imports: [SearchModule],
})
export class IndexerModule {}
