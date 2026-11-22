import {
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from '../types/search.types';

export const SEARCH_QUERY_STORE = Symbol('SEARCH_QUERY_STORE');

/**
 * Ventana temporal de reconciliacion: lista los documentos indexados en
 * un rango de created_at para compararlos contra los trabajos SUCCEEDED
 * que ocr-service espera (poc-busqueda-cap-evaluacion.md 6.3).
 */
export interface IndexedDocumentsWindow {
  dateFrom?: string;
  dateTo?: string;
}

export interface IndexedDocumentsResult {
  total: number;
  document_ids: string[];
  /**
   * true cuando hay mas IDs en la ventana que el tope operativo de la
   * respuesta; el llamador debe acotar la ventana.
   */
  truncated: boolean;
}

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
 * Puerto de dominio para las consultas del contrato HTTP (GET /v1/search,
 * GET /v1/suggest y GET /v1/admin/indexed-documents). La presentacion
 * depende de este puerto y no del adaptador de Elasticsearch.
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

  listIndexedIds(
    window: IndexedDocumentsWindow,
  ): Promise<IndexedDocumentsResult>;
}
