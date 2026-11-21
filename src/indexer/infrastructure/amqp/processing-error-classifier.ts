import {
  ElasticsearchRequestError,
  isPermanentElasticsearchStatus,
} from '../../../search/infrastructure/elasticsearch/elasticsearch.error';
import { ClaimInProgressError } from '../../../search/application/errors/claim-in-progress.error';
import { PoisonMessageError } from './poison-message.error';

export type ProcessingErrorKind = 'transient' | 'permanent';

export class PermanentProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentProcessingError';
  }
}

/**
 * Clasificacion conservadora:
 * - Mensajes de validacion y errores de dominio permanentes: DLQ.
 * - HTTP 4xx de Elasticsearch salvo 408/409/425/429: DLQ.
 * - HTTP 5xx, 408/409/425/429, red/timeouts y errores desconocidos:
 *   retry con backoff. Un error desconocido nunca se descarta de forma
 *   silenciosa: se reintenta hasta el maximo y luego termina en DLQ.
 */
export function classifyProcessingError(
  error: unknown,
): ProcessingErrorKind {
  if (error instanceof PoisonMessageError) {
    return 'permanent';
  }

  if (error instanceof PermanentProcessingError) {
    return 'permanent';
  }

  if (error instanceof ClaimInProgressError) {
    return 'transient';
  }

  if (error instanceof ElasticsearchRequestError) {
    return isPermanentElasticsearchStatus(error.status)
      ? 'permanent'
      : 'transient';
  }

  const message = error instanceof Error ? error.message : String(error);
  const statusMatch = /HTTP[^\d]*(\d{3})/.exec(message);

  if (statusMatch) {
    const status = Number(statusMatch[1]);

    if (status >= 400 && status < 600) {
      return isPermanentElasticsearchStatus(status)
        ? 'permanent'
        : 'transient';
    }
  }

  return 'transient';
}
