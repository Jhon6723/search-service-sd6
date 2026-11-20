export const INDEXING_CONFIG = Symbol('INDEXING_CONFIG');

export const DEFAULT_INDEXING_MAX_ATTEMPTS = 4;

const MAX_ATTEMPTS_ERROR =
  'SEARCH_INDEXING_MAX_ATTEMPTS must be a positive integer';

export interface IndexingConfig {
  maxAttempts: number;
}

/**
 * Limite de entregas de un mismo OcrCompleted: el intento inicial mas
 * los reintentos con backoff. Al agotarlo el mensaje va a
 * search.indexing.dlq. El valor por defecto (4) cubre los tres tramos de
 * backoff definidos en la topologia.
 */
export function loadIndexingConfig(
  env: NodeJS.ProcessEnv = process.env,
): IndexingConfig {
  return {
    maxAttempts: parseMaxAttempts(env.SEARCH_INDEXING_MAX_ATTEMPTS),
  };
}

function parseMaxAttempts(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_INDEXING_MAX_ATTEMPTS;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error(MAX_ATTEMPTS_ERROR);
  }

  const maxAttempts = Number(value);

  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(MAX_ATTEMPTS_ERROR);
  }

  return maxAttempts;
}
