import type { Express } from 'express';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import { embeddingDuration } from './embedding-metrics';
import { elasticsearchRequestDuration } from './elasticsearch-metrics';

export function registerHttpMetrics(server: Express): void {
  const registry = new Registry();
  registry.setDefaultLabels({ service: 'search-api' });
  registry.registerMetric(embeddingDuration);
  registry.registerMetric(elasticsearchRequestDuration);
  collectDefaultMetrics({ register: registry });

  const labelNames = ['method', 'route', 'status_code'] as const;

  const requests = new Counter({
    name: 'http_requests_total',
    help: 'Total de peticiones HTTP completadas',
    labelNames,
    registers: [registry],
  });

  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duración de peticiones HTTP en segundos',
    labelNames: ['method', 'route', 'status_code', 'mode'] as const,
    registers: [registry],
  });

  server.get('/metrics', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', registry.contentType);
      response.send(await registry.metrics());
    } catch (error) {
      next(error);
    }
  });

  server.use((request, response, next) => {
    const stopTimer = duration.startTimer();

    response.once('finish', () => {
      const route = request.route?.path;
      const labels = {
        method: request.method,
        route: typeof route === 'string' ? route : 'unmatched',
        status_code: String(response.statusCode),
      };

      requests.inc(labels);
      let mode = 'none';

      if (labels.route === '/v1/search') {
        const rawMode = request.query.mode;
        const requestedMode =
          typeof rawMode === 'string' ? rawMode.trim() : rawMode;

        if (requestedMode === undefined) {
          mode = 'fulltext';
        } else if (
          requestedMode === 'fulltext' ||
          requestedMode === 'semantic' ||
          requestedMode === 'hybrid'
        ) {
          mode = requestedMode;
        } else {
          mode = 'invalid';
        }
      }

      stopTimer({ ...labels, mode });
    });

    next();
  });
}
