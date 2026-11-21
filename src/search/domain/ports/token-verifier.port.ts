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

export interface TokenVerifier {
  verify(token: string): Promise<VerifiedIdentity>;
}
