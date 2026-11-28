import { loadSearchConfig } from './shared/config/search.config';
import { JsonLogger } from './shared/logging/json.logger';
import { registerHttpMetrics } from './shared/observability/http-metrics';
import './shared/observability/search-api-tracing';
import './shared/observability/search-api-tracing';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('search-api');
  const config = loadSearchConfig();
  const app = await NestFactory.create(AppModule, { logger });

  registerHttpMetrics(app.getHttpAdapter().getInstance());
  
  await app.listen(config.port);
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('search-api').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
