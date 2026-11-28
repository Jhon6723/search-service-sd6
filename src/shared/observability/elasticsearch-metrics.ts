import { Histogram } from 'prom-client';

export const elasticsearchRequestDuration = new Histogram({
  name: 'search_elasticsearch_request_duration_seconds',
  help: 'Duración de las peticiones a Elasticsearch en segundos',
  labelNames: ['method', 'outcome'] as const,
  registers: [],
});
