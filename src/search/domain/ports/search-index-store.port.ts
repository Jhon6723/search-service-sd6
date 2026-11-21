import { SearchDocumentRecord } from '../types/search.types';

export const SEARCH_INDEX_STORE = Symbol('SEARCH_INDEX_STORE');

/**
 * Puerto de dominio del indice de busqueda (Database per Service: el
 * indice paperless_documents_v2 es propiedad exclusiva de este servicio).
 * El dominio conoce el contrato, nunca el cliente de Elasticsearch.
 */
export interface SearchIndexStore {
  /**
   * Indexa o reemplaza el documento con clave document_id. Reindexar el
   * mismo document_id es idempotente: la ultima version gana.
   */
  upsert(document: SearchDocumentRecord): Promise<void>;

  /**
   * Sonda de conectividad usada por el readiness del servicio; adaptadores
   * sin dependencias remotas pueden omitirla.
   */
  ping?(): Promise<void>;
}
