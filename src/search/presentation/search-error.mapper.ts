export interface ErrorResponseBody {
  error_code: string;
  message: string;
}

export interface MappedError {
  status: number;
  body: ErrorResponseBody;
}

const UNAVAILABLE_MESSAGE = 'Search service is temporarily unavailable';
const INTERNAL_MESSAGE = 'An unexpected error occurred';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) {
    return Number(value.trim());
  }

  return undefined;
}

function isUnavailableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Clasifica fallos del backend de busqueda (Elasticsearch caido, timeout,
 * fetch failed o ElasticsearchRequestError 5xx/408/429) para que la capa
 * HTTP los traduzca a un 503 sin filtrar detalles internos.
 */
export function isElasticsearchUnavailable(error: unknown): boolean {
  const record = asRecord(error);
  const status =
    readStatus(record?.status) ?? readStatus(record?.statusCode);

  if (status !== undefined) {
    return isUnavailableStatus(status);
  }

  const code = typeof record?.code === 'string' ? record.code : undefined;

  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN'
  ) {
    return true;
  }

  const name = typeof record?.name === 'string' ? record.name : undefined;

  if (name === 'AbortError' || name === 'TimeoutError') {
    return true;
  }

  if (name === 'ElasticsearchRequestError') {
    return true;
  }

  const message =
    typeof record?.message === 'string' ? record.message.toLowerCase() : '';

  if (
    message.includes('fetch failed') ||
    message.includes('socket hang up') ||
    message.includes('network') ||
    message.includes('timed out') ||
    message.includes('timeout') ||
    message.includes('econnrefused') ||
    message.includes('econnreset') ||
    message.includes('enotfound') ||
    message.includes('eai_again')
  ) {
    return true;
  }

  const httpMatch = /elasticsearch http (\d{3})/.exec(message);

  return httpMatch !== null && isUnavailableStatus(Number(httpMatch[1]));
}

export function toSearchErrorResponse(error: unknown): MappedError {
  if (isElasticsearchUnavailable(error)) {
    return {
      status: 503,
      body: {
        error_code: 'SERVICE_UNAVAILABLE',
        message: UNAVAILABLE_MESSAGE,
      },
    };
  }

  return {
    status: 500,
    body: {
      error_code: 'INTERNAL_ERROR',
      message: INTERNAL_MESSAGE,
    },
  };
}

export function normalizeHttpExceptionBody(
  payload: unknown,
): ErrorResponseBody {
  const record = asRecord(payload);

  if (record !== undefined) {
    const errorCode =
      typeof record.error_code === 'string' ? record.error_code : undefined;
    const message =
      typeof record.message === 'string'
        ? record.message
        : Array.isArray(record.message)
          ? record.message.join(', ')
          : undefined;

    if (errorCode !== undefined && message !== undefined) {
      return { error_code: errorCode, message };
    }

    if (message !== undefined) {
      return { error_code: 'BAD_REQUEST', message };
    }
  }

  return {
    error_code: 'BAD_REQUEST',
    message: typeof payload === 'string' ? payload : 'Request failed',
  };
}
