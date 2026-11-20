import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadSearchConfig } from '../shared/config/search.config';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { IndexerModule } from './indexer.module';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('search-indexer');
  loadSearchConfig();
  validateRabbitMqConfig();
  const app = await NestFactory.createApplicationContext(IndexerModule, {
    logger,
  });
  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  logger.log(
    'Search indexer bootstrap OK; AMQP consumer arrives in search-service#3',
    'Bootstrap',
  );
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('search-indexer').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
