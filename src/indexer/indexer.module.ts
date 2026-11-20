import { Module } from '@nestjs/common';
import { PROCESSED_EVENT_STORE } from '../search/application/ports/processed-event-store.port';
import { ProcessOcrCompletedUseCase } from '../search/application/use-cases/process-ocr-completed.use-case';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from '../search/infrastructure/elasticsearch/elasticsearch-processed-event.store';
import { SearchModule } from '../search/search.module';
import { loadSearchConfig } from '../shared/config/search.config';
import {
  RABBITMQ_CONFIG,
  RabbitMqConfig,
  validateRabbitMqConfig,
} from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { AmqpConnectionService } from './infrastructure/amqp/amqp-connection.service';
import { AmqpConsumerService } from './infrastructure/amqp/amqp-consumer.service';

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
    {
      provide: PROCESSED_EVENT_STORE,
      useFactory: () => {
        const config = loadSearchConfig();
        return new ElasticsearchProcessedEventStore(
          config.elasticsearchNode,
          processedEventsIndexName(config.indexName),
        );
      },
    },
    ProcessOcrCompletedUseCase,
    {
      provide: AmqpConsumerService,
      useFactory: (
        connectionService: AmqpConnectionService,
        processOcrCompleted: ProcessOcrCompletedUseCase,
      ) =>
        new AmqpConsumerService(
          connectionService,
          processOcrCompleted,
          new JsonLogger('search-indexer-consumer'),
        ),
      inject: [AmqpConnectionService, ProcessOcrCompletedUseCase],
    },
  ],
})
export class IndexerModule {}
