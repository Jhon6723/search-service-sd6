import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadSearchConfig } from '../shared/config/search.config';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { IndexerModule } from './indexer.module';
import { startIndexerMetricsServer } from '../shared/observability/indexer-metrics';
import '../shared/observability/search-indexer-tracing';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('search-indexer');
  loadSearchConfig();
  validateRabbitMqConfig();
  const app = await NestFactory.createApplicationContext(IndexerModule, {
    logger,
  });

  const metricsServer = await startIndexerMetricsServer().catch(
    async (error: unknown) => {
      await app.close();
      throw error;
    },
  );

  const closeMetrics = (): void => {
    metricsServer.close();
  };

  process.once('SIGINT', closeMetrics);
  process.once('SIGTERM', closeMetrics);

  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  logger.log('Search indexer bootstrap OK', 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('search-indexer').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
