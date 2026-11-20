import { requireEnv, validatePort } from './env.validation';

export const SEARCH_CONFIG = Symbol('SEARCH_CONFIG');
export const DEFAULT_INDEX_NAME = 'paperless_documents_v1';

export interface SearchConfig {
  elasticsearchNode: string;
  indexName: string;
  port: number;
  jwtIssuer: string;
  jwtAudience: string;
  jwksUri: string;
}

/**
 * Configuracion exclusiva por variables de entorno (12FA Factor III).
 * Fallo cerrado: si falta configuracion requerida el proceso no arranca.
 */
export function loadSearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): SearchConfig {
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
    jwksUri: requireEnv('JWKS_URI', env.JWKS_URI),
  };
}
