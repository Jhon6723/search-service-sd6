export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');

/**
 * Identidad validada a partir del JWT. Solo expone claims; la traduccion a
 * permisos documentales es responsabilidad del prompt 3.
 */
export interface VerifiedIdentity {
  sub: string;
  clientId?: string;
  scopes: string[];
  groups: string[];
  realmRoles: string[];
  userId?: number;
  claims: Record<string, unknown>;
}

export const SEARCH_SCOPE = 'search';

/**
 * Scope de los endpoints administrativos (espejo HTTP de eventos,
 * consultas de reconciliacion y futuros comandos operativos). Es
 * deliberadamente distinto del scope de consulta para que un token de
 * usuario final con scope search nunca pueda disparar reindexaciones.
 */
export const SEARCH_ADMIN_SCOPE = 'search:admin';

export interface TokenVerifier {
  verify(token: string): Promise<VerifiedIdentity>;
}
