import {
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from '../types/search.types';

export const SEARCH_QUERY_STORE = Symbol('SEARCH_QUERY_STORE');

/**
 * Puerto de dominio para las consultas del contrato HTTP (GET /v1/search y
 * GET /v1/suggest). La presentacion depende de este puerto y no del
 * adaptador de Elasticsearch.
 */
export interface SearchQueryStore {
  search(params: SearchQueryParams): Promise<SearchResponseDto>;

  suggest(prefix: string, limit?: number): Promise<SuggestResponseDto>;
}
