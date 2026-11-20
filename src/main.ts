import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadSearchConfig } from './shared/config/search.config';
import { JsonLogger } from './shared/logging/json.logger';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('search-api');
  const config = loadSearchConfig();
  const app = await NestFactory.create(AppModule, { logger });

  await app.listen(config.port);
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('search-api').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
