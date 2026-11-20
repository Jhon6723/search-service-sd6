// Contrato portado desde la PoC (ocr-service/pocs/search-poc/src/types.ts)
// y docs/openapi-search-v1.yaml. El campo engine queda fijado a
// 'elasticsearch': la comparativa MongoDB fue materia de la PoC (ADR-0010).

export type SearchMode = 'fulltext' | 'semantic' | 'hybrid';

/**
 * Bloque de permisos propagado por el contrato (ADR-0015). La fuente de
 * verdad es el registro Document del monolito; el bloque es best-effort
 * y cada campo puede estar ausente.
 */
export interface DocumentPermissions {
  owner_user_id?: number;
  viewer_user_ids?: number[];
  viewer_group_ids?: number[];
}

/**
 * Metadatos documentales del bloque metadata aditivo de OcrCompleted
 * (ADR-0015): el plugin los lee del ORM de Django en la subida y viajan
 * plugin -> ACL -> ocr_job -> evento sin reinterpretarse.
 */
export interface DocumentMetadata {
  title?: string;
  correspondent?: string;
  document_type?: string;
  tags?: string[];
  permissions?: DocumentPermissions;
}

export interface OcrCompletedEvent {
  event_id: string;
  event_type: 'OcrCompleted';
  occurred_at: string;
  correlation_id: string;
  payload: {
    job_id: string;
    external_reference: string;
    text: string;
    language: string;
    page_count: number;
    result_ref: string;
    created_at?: string;
    metadata?: DocumentMetadata;
  };
}

export interface SearchDocumentRecord {
  document_id: string;
  job_id: string;
  last_event_id: string;
  title: string;
  content: string;
  correspondent: string;
  document_type: string;
  tags: string[];
  language: string;
  page_count: number;
  result_ref: string;
  created_at: string;
  indexed_at: string;
  permissions?: DocumentPermissions;
  embedding?: number[];
}

export interface SearchQueryParams {
  q?: string;
  mode?: SearchMode;
  document_type?: string;
  correspondent?: string;
  tag?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

export interface SearchHitItem {
  document_id: string;
  job_id: string;
  title: string;
  correspondent: string;
  document_type: string;
  tags: string[];
  page_count: number;
  created_at: string;
  score: number;
  highlights: string[];
}

export interface SearchResponseDto {
  engine: 'elasticsearch';
  mode: SearchMode;
  query: string;
  total: number;
  page: number;
  page_size: number;
  took_ms: number;
  items: SearchHitItem[];
}

export interface SuggestItemDto {
  text: string;
  document_id: string;
  document_type: string;
  score: number;
}

export interface SuggestResponseDto {
  engine: 'elasticsearch';
  prefix: string;
  took_ms: number;
  suggestions: SuggestItemDto[];
}
