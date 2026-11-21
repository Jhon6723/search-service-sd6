import {
  buildPermissionFilter,
  buildSuggestContexts,
  MAX_SUGGEST_GROUPS,
} from './permission-filter';
import { SearchAccessContext } from '../ports/search-query-store.port';

const accessOf = (
  userId?: number,
  groups: string[] = [],
): SearchAccessContext => ({ userId, groups });

describe('buildPermissionFilter', () => {
  it('genera un filtro should con owner, viewer_user_ids y viewer_group_ids', () => {
    const filter = buildPermissionFilter({
      access: accessOf(7, ['3', '5']),
      defaultVisibility: 'restricted',
    });

    expect(filter).toEqual({
      bool: {
        should: [
          { term: { 'permissions.owner_user_id': '7' } },
          { term: { 'permissions.viewer_user_ids': '7' } },
          { term: { 'permissions.viewer_group_ids': '3' } },
          { term: { 'permissions.viewer_group_ids': '5' } },
        ],
        minimum_should_match: 1,
      },
    });
  });

  it('ignora los grupos del token que no son numericos', () => {
    const filter = buildPermissionFilter({
      access: accessOf(undefined, ['admin', '3', 'not-a-number']),
      defaultVisibility: 'restricted',
    });

    expect(filter).toEqual({
      bool: {
        should: [{ term: { 'permissions.viewer_group_ids': '3' } }],
        minimum_should_match: 1,
      },
    });
  });

  it('con identidad y politica open tambien admite documentos sin permisos', () => {
    const filter = buildPermissionFilter({
      access: accessOf(7),
      defaultVisibility: 'open',
    });

    expect(filter).toEqual({
      bool: {
        should: [
          { term: { 'permissions.owner_user_id': '7' } },
          { term: { 'permissions.viewer_user_ids': '7' } },
          { bool: { must_not: [{ exists: { field: 'permissions' } }] } },
        ],
        minimum_should_match: 1,
      },
    });
  });

  it('sin identidad y politica open solo admite documentos sin permisos', () => {
    const filter = buildPermissionFilter({
      access: accessOf(undefined, []),
      defaultVisibility: 'open',
    });

    expect(filter).toEqual({
      bool: { must_not: [{ exists: { field: 'permissions' } }] },
    });
  });

  it('sin identidad y politica restricted niega todo (fail-closed)', () => {
    const filter = buildPermissionFilter({
      access: accessOf(undefined, []),
      defaultVisibility: 'restricted',
    });

    expect(filter).toEqual({
      bool: { must_not: [{ match_all: {} }] },
    });
  });

  it('solo con userId filtra por owner y viewer_user_ids', () => {
    const filter = buildPermissionFilter({
      access: accessOf(12),
      defaultVisibility: 'restricted',
    });

    expect(filter).toEqual({
      bool: {
        should: [
          { term: { 'permissions.owner_user_id': '12' } },
          { term: { 'permissions.viewer_user_ids': '12' } },
        ],
        minimum_should_match: 1,
      },
    });
  });
});

describe('buildSuggestContexts', () => {
  it('deriva user y group de la identidad', () => {
    expect(buildSuggestContexts(accessOf(7, ['3', '5']), 'restricted')).toEqual(
      ['user:7', 'group:3', 'group:5'],
    );
  });

  it('agrega unscoped solo en politica open', () => {
    expect(
      buildSuggestContexts(accessOf(7), 'open'),
    ).toEqual(['user:7', 'unscoped']);
    expect(
      buildSuggestContexts(accessOf(7), 'restricted'),
    ).toEqual(['user:7']);
  });

  it('devuelve lista vacia en restricted sin identidad', () => {
    expect(buildSuggestContexts(undefined, 'restricted')).toEqual([]);
  });

  it('limita la cantidad de grupos enviados', () => {
    const groups: string[] = [];
    for (let i = 1; i <= MAX_SUGGEST_GROUPS + 5; i += 1) {
      groups.push(String(i));
    }

    const contexts = buildSuggestContexts(
      accessOf(undefined, groups),
      'restricted',
      MAX_SUGGEST_GROUPS,
    );

    expect(contexts).toHaveLength(MAX_SUGGEST_GROUPS);
    expect(contexts[0]).toBe('group:1');
    expect(contexts[MAX_SUGGEST_GROUPS - 1]).toBe(
      `group:${MAX_SUGGEST_GROUPS}`,
    );
  });
});
