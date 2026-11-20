import { EmbeddingProvider } from '../ports/embedding-provider.port';
import { OcrCompletedEvent, SearchDocumentRecord } from '../types/search.types';

/**
 * Traduce el evento del contrato OcrCompleted al documento indexable.
 * El embedding es opcional y lo aporta un EmbeddingProvider: hasta la
 * issue de embeddings (search-service#6) el documento puede indexarse
 * sin vector y el campo queda ausente en Elasticsearch.
 */
export function mapEventToSearchDocument(
  event: OcrCompletedEvent,
  embeddingProvider?: EmbeddingProvider,
): SearchDocumentRecord {
  const { payload } = event;
  const combinedText = `${payload.title} ${payload.text} ${payload.correspondent} ${payload.tags.join(' ')}`;
  const embedding = embeddingProvider?.embed(combinedText);

  return {
    document_id: payload.external_reference,
    job_id: payload.job_id,
    last_event_id: event.event_id,
    title: payload.title,
    content: payload.text,
    correspondent: payload.correspondent,
    document_type: payload.document_type,
    tags: payload.tags,
    language: payload.language,
    page_count: payload.page_count,
    result_ref: payload.result_ref,
    created_at: payload.created_at,
    indexed_at: new Date().toISOString(),
    ...(embedding !== undefined ? { embedding } : {}),
  };
}
