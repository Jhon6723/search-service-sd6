import { Module } from '@nestjs/common';
import { PROCESSED_EVENT_STORE } from '../search/application/ports/processed-event-store.port';
import { ProcessOcrCompletedUseCase } from '../search/application/use-cases/process-ocr-completed.use-case';
import {
  ElasticsearchProcessedEventStore,
  processedEventsIndexName,
} from '../search/infrastructure/elasticsearch/elasticsearch-processed-event.store';
import { SearchModule } from '../search/search.module';
import {
  INDEXING_CONFIG,
  IndexingConfig,
  loadIndexingConfig,
} from '../shared/config/indexing.config';
import { SEARCH_CONFIG, SearchConfig } from '../shared/config/search.config';
import {
  RABBITMQ_CONFIG,
  RabbitMqConfig,
  validateRabbitMqConfig,
} from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { AmqpConnectionService } from './infrastructure/amqp/amqp-connection.service';
import { AmqpConsumerService } from './infrastructure/amqp/amqp-consumer.service';
import { AmqpRetryPublisher } from './infrastructure/amqp/amqp-retry.publisher';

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
      provide: INDEXING_CONFIG,
      useFactory: () => loadIndexingConfig(),
    },
    {
      provide: AmqpRetryPublisher,
      useFactory: (connectionService: AmqpConnectionService) =>
        new AmqpRetryPublisher(
          connectionService,
          new JsonLogger('search-indexer-retry'),
        ),
      inject: [AmqpConnectionService],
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
      useFactory: (config: SearchConfig) =>
        new ElasticsearchProcessedEventStore(
          config.elasticsearchNode,
          processedEventsIndexName(config.indexName),
        ),
      inject: [SEARCH_CONFIG],
    },
    ProcessOcrCompletedUseCase,
    {
      provide: AmqpConsumerService,
      useFactory: (
        connectionService: AmqpConnectionService,
        processOcrCompleted: ProcessOcrCompletedUseCase,
        retryPublisher: AmqpRetryPublisher,
        config: IndexingConfig,
      ) =>
        new AmqpConsumerService(
          connectionService,
          processOcrCompleted,
          retryPublisher,
          new JsonLogger('search-indexer-consumer'),
          config.maxAttempts,
        ),
      inject: [
        AmqpConnectionService,
        ProcessOcrCompletedUseCase,
        AmqpRetryPublisher,
        INDEXING_CONFIG,
      ],
    },
  ],
})
export class IndexerModule {}
