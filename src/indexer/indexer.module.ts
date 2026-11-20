import { Module } from '@nestjs/common';

/**
 * Entrypoint del indexador. El consumidor AMQP de la cola search.indexing
 * se implementa en search-service#3; el scaffold solo valida la
 * configuracion requerida y deja el contexto Nest listo para cablearlo.
 */
@Module({})
export class IndexerModule {}
