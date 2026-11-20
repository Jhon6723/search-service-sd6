import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module';
import {
  RABBITMQ_CONFIG,
  RabbitMqConfig,
  validateRabbitMqConfig,
} from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { AmqpConnectionService } from './infrastructure/amqp/amqp-connection.service';

/**
 * Entrypoint del indexador. Importar SearchModule asegura el indice al
 * boot y deja SEARCH_INDEX_STORE disponible para el consumidor AMQP de
 * la cola search.indexing (search-service#3).
 */
@Module({
  imports: [SearchModule],
  providers: [
    {
      provide: RABBITMQ_CONFIG,
      useFactory: () => validateRabbitMqConfig(),
    },
    {
      provide: AmqpConnectionService,
      useFactory: (config: RabbitMqConfig) =>
        new AmqpConnectionService(
          config,
          new JsonLogger('search-indexer-amqp'),
        ),
      inject: [RABBITMQ_CONFIG],
    },
  ],
})
export class IndexerModule {}
