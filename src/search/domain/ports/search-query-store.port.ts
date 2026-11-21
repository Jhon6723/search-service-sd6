import {
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from '../types/search.types';

export const SEARCH_QUERY_STORE = Symbol('SEARCH_QUERY_STORE');

/**
 * Contexto de acceso del consultante, extraido del JWT validado por el
 * guard. Se propaga hasta el puerto para que cada consulta filtre los
 * documentos que la identidad puede leer.
 */
export interface SearchAccessContext {
  userId?: number;
  groups: string[];
}

/**
 * Puerto de dominio para las consultas del contrato HTTP (GET /v1/search y
 * GET /v1/suggest). La presentacion depende de este puerto y no del
 * adaptador de Elasticsearch.
 */
export interface SearchQueryStore {
  search(
    params: SearchQueryParams,
    access?: SearchAccessContext,
  ): Promise<SearchResponseDto>;

  suggest(
    prefix: string,
    limit?: number,
    access?: SearchAccessContext,
  ): Promise<SuggestResponseDto>;
}
