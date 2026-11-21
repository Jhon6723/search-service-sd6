import { SearchAccessContext } from '../ports/search-query-store.port';

export type SearchVisibilityPolicy = 'restricted' | 'open';

export interface PermissionFilterInput {
  access?: SearchAccessContext;
  defaultVisibility: SearchVisibilityPolicy;
}

const NUMERIC_GROUP = /^\d+$/;

function numericGroups(groups: string[]): number[] {
  return groups
    .map((value) => {
      const trimmed = value.trim();

      if (!NUMERIC_GROUP.test(trimmed)) {
        return undefined;
      }

      const parsed = Number(trimmed);

      return Number.isSafeInteger(parsed) ? parsed : undefined;
    })
    .filter((value): value is number => value !== undefined);
}

export const MAX_SUGGEST_GROUPS = 50;

/**
 * Deriva los valores del contexto de categoria `access` para el
 * completion suggester a partir de la identidad del consultante.
 *
 * - "user:<userId>" si identity.userId existe.
 * - "group:<n>" por cada group estrictamente numerico del token, limitado a
 *   MAX_SUGGEST_GROUPS.
 * - "unscoped" solo si la politica es open (documentos sin permisos son
 *   sugeribles para cualquiera).
 *
 * La politica se resuelve en tiempo de consulta, no de indexacion.
 */
export function buildSuggestContexts(
  access: SearchAccessContext | undefined,
  defaultVisibility: SearchVisibilityPolicy,
  maxGroups: number = MAX_SUGGEST_GROUPS,
): string[] {
  const contexts: string[] = [];

  if (access?.userId !== undefined) {
    contexts.push(`user:${access.userId}`);
  }

  const groups = numericGroups(access?.groups ?? []);

  for (const group of groups.slice(0, maxGroups)) {
    contexts.push(`group:${group}`);
  }

  if (defaultVisibility === 'open') {
    contexts.push('unscoped');
  }

  return contexts;
}

/**
 * Construye la clausula de filtro de permisos de Elasticsearch para una
 * consulta de busqueda. Siempre devuelve una clausula (nunca undefined):
 *
 * - Con identidad (userId o grupos numericos): documentos cuyo
 *   permissions.owner_user_id o permissions.viewer_user_ids contengan el
 *   userId, o permissions.viewer_group_ids contenga alguno de los grupos
 *   numericos del token.
 * - Sin identidad y politica restricted: ningun documento visible
 *   (fail-closed).
 * - Politica open: ademas se admiten documentos sin bloque de permisos
 *   declarados (must_not exists permissions), combinado con OR frente a los
 *   que matchean la identidad.
 *
 * El resultado se combina con AND al resto de filtros de la consulta.
 */
export function buildPermissionFilter(
  input: PermissionFilterInput,
): Record<string, unknown> {
  const access = input.access;
  const userId = access?.userId;
  const groups = numericGroups(access?.groups ?? []);

  const shouldClauses: Record<string, unknown>[] = [];

  if (userId !== undefined) {
    const uid = String(userId);

    shouldClauses.push({ term: { 'permissions.owner_user_id': uid } });
    shouldClauses.push({ term: { 'permissions.viewer_user_ids': uid } });
  }

  for (const group of groups) {
    shouldClauses.push({
      term: { 'permissions.viewer_group_ids': String(group) },
    });
  }

  if (shouldClauses.length > 0) {
    if (input.defaultVisibility === 'open') {
      shouldClauses.push({
        bool: { must_not: [{ exists: { field: 'permissions' } }] },
      });
    }

    return {
      bool: { should: shouldClauses, minimum_should_match: 1 },
    };
  }

  if (input.defaultVisibility === 'open') {
    return { bool: { must_not: [{ exists: { field: 'permissions' } }] } };
  }

  return { bool: { must_not: [{ match_all: {} }] } };
}
