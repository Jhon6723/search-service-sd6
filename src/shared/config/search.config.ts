import { requireEnv, validatePort } from './env.validation';

export const SEARCH_CONFIG = Symbol('SEARCH_CONFIG');
export const DEFAULT_INDEX_NAME = 'paperless_documents_v2';
export const DEFAULT_JWKS_COOLDOWN_MS = 30_000;
export const DEFAULT_JWKS_CACHE_MAX_AGE_MS = 600_000;
export const DEFAULT_SEARCH_DEFAULT_VISIBILITY: 'restricted' | 'open' = 'restricted';
export const DEFAULT_SEMANTIC_ENABLED = false;
export const DEFAULT_EMBEDDING_MODEL = 'intfloat/multilingual-e5-small';
export const MAX_GROUPS_PER_QUERY = 50;

export interface SearchConfig {
  elasticsearchNode: string;
  indexName: string;
  port: number;
  jwtIssuer: string;
  jwtAudience: string;
  jwksUri?: string;
  jwksJson?: string;
  jwksCooldownMs: number;
  jwksCacheMaxAgeMs: number;
  defaultVisibility: 'restricted' | 'open';
  /**
   * Activa el EmbeddingProvider real (Transformers.js + e5-small) para
   * indexar vectores 384 dims y responder mode=semantic/hybrid. Con el
   * valor por defecto (false) esos modos responden 501 y el indice se
   * alimenta solo de fulltext (ADR-0016).
   */
  semanticEnabled: boolean;
  embeddingModel: string;
}

function readPositiveInt(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return fallback;
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer`);
  }

  const parsed = Number(trimmed);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

function readJwksUri(value: string | undefined): string | undefined {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return undefined;
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('JWKS_URI must be a valid URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('JWKS_URI must use the http or https scheme');
  }

  return trimmed;
}

function readDefaultVisibility(value: string | undefined): 'restricted' | 'open' {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return DEFAULT_SEARCH_DEFAULT_VISIBILITY;
  }

  if (trimmed !== 'restricted' && trimmed !== 'open') {
    throw new Error(
      `SEARCH_DEFAULT_VISIBILITY must be 'restricted' or 'open', got '${trimmed}'`,
    );
  }

  return trimmed;
}

function readBooleanFlag(
  name: string,
  value: string | undefined,
  fallback: boolean,
): boolean {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return fallback;
  }

  if (trimmed === 'true') {
    return true;
  }

  if (trimmed === 'false') {
    return false;
  }

  throw new Error(`${name} must be 'true' or 'false', got '${trimmed}'`);
}

function readJwksJson(value: string | undefined): string | undefined {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    return undefined;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('JWT_JWKS_JSON must be valid JSON');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { keys?: unknown }).keys)
  ) {
    throw new Error(
      'JWT_JWKS_JSON must be a JWKS JSON document with a keys array',
    );
  }

  return trimmed;
}

/**
 * Configuracion exclusiva por variables de entorno (12FA Factor III).
 * Fallo cerrado: si falta configuracion requerida el proceso no arranca.
 *
 * La fuente de claves JWT puede ser remota (JWKS_URI) o inline para
 * CI/local (JWT_JWKS_JSON). Al menos una es obligatoria; si JWT_JWKS_JSON
 * esta presente tiene prioridad en tiempo de verificacion, pero la firma,
 * issuer, audience, expiracion y scope se validan igual.
 */
export function loadSearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): SearchConfig {
  const jwksUri = readJwksUri(env.JWKS_URI);
  const jwksJson = readJwksJson(env.JWT_JWKS_JSON);

  if (jwksUri === undefined && jwksJson === undefined) {
    throw new Error('JWKS_URI or JWT_JWKS_JSON is required');
  }

  return {
    elasticsearchNode: requireEnv(
      'ELASTICSEARCH_NODE',
      env.ELASTICSEARCH_NODE,
    ),
    indexName:
      env.SEARCH_INDEX_NAME?.trim() && env.SEARCH_INDEX_NAME.trim().length > 0
        ? env.SEARCH_INDEX_NAME.trim()
        : DEFAULT_INDEX_NAME,
    port: validatePort(env.PORT),
    jwtIssuer: requireEnv('JWT_ISSUER', env.JWT_ISSUER),
    jwtAudience: requireEnv('JWT_AUDIENCE', env.JWT_AUDIENCE),
    jwksUri,
    jwksJson,
    jwksCooldownMs: readPositiveInt(
      'JWKS_COOLDOWN_MS',
      env.JWKS_COOLDOWN_MS,
      DEFAULT_JWKS_COOLDOWN_MS,
    ),
    jwksCacheMaxAgeMs: readPositiveInt(
      'JWKS_CACHE_MAX_AGE_MS',
      env.JWKS_CACHE_MAX_AGE_MS,
      DEFAULT_JWKS_CACHE_MAX_AGE_MS,
    ),
    defaultVisibility: readDefaultVisibility(env.SEARCH_DEFAULT_VISIBILITY),
    semanticEnabled: readBooleanFlag(
      'SEARCH_SEMANTIC_ENABLED',
      env.SEARCH_SEMANTIC_ENABLED,
      DEFAULT_SEMANTIC_ENABLED,
    ),
    embeddingModel:
      env.SEARCH_EMBEDDING_MODEL?.trim() && env.SEARCH_EMBEDDING_MODEL.trim().length > 0
        ? env.SEARCH_EMBEDDING_MODEL.trim()
        : DEFAULT_EMBEDDING_MODEL,
  };
}
