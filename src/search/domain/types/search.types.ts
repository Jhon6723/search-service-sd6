// Contrato portado desde la PoC (ocr-service/pocs/search-poc/src/types.ts)
// y docs/openapi-search-v1.yaml. El campo engine queda fijado a
// 'elasticsearch': la comparativa MongoDB fue materia de la PoC (ADR-0010).

export type SearchMode = 'fulltext' | 'semantic' | 'hybrid';

export interface OcrCompletedEvent {
  event_id: string;
  event_type: 'OcrCompleted';
  occurred_at: string;
  correlation_id: string;
  payload: {
    job_id: string;
    external_reference: string;
    title: string;
    text: string;
    correspondent: string;
    document_type: string;
    tags: string[];
    language: string;
    page_count: number;
    result_ref: string;
    created_at: string;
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
