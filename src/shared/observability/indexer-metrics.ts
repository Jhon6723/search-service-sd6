import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { collectDefaultMetrics, Registry, Counter } from 'prom-client';

const registry = new Registry();
registry.setDefaultLabels({ service: 'search-indexer' });

export const indexingEvents = new Counter({
  name: 'search_indexing_events_total',
  help: 'Eventos OcrCompleted por resultado',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export const indexingRetries = new Counter({
  name: 'search_indexing_retries_total',
  help: 'Reintentos de indexación programados por cola de backoff',
  labelNames: ['queue'] as const,
  registers: [registry],
});

export function startIndexerMetricsServer(): Promise<Server> {
  collectDefaultMetrics({ register: registry });

  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }

    void registry.metrics().then(
      (metrics) => {
        response.writeHead(200, { 'Content-Type': registry.contentType });
        response.end(metrics);
      },
      () => {
        response.writeHead(500).end();
      },
    );
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(9466, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
