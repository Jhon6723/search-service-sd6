import { EmbeddingProvider } from '../ports/embedding-provider.port';
import { OcrCompletedEvent, SearchDocumentRecord } from '../types/search.types';

/**
 * Traduce el evento del contrato OcrCompleted al documento indexable.
 * El bloque metadata del payload es best-effort (ADR-0015): los campos
 * ausentes quedan como cadena vacia o arreglo vacio y el documento sigue
 * siendo indexable por su texto. El embedding es opcional y lo aporta un
 * EmbeddingProvider: hasta la issue de embeddings (search-service#6) el
 * documento puede indexarse sin vector y el campo queda ausente.
 */
export function mapEventToSearchDocument(
  event: OcrCompletedEvent,
  embeddingProvider?: EmbeddingProvider,
): SearchDocumentRecord {
  const { payload } = event;
  const metadata = payload.metadata ?? {};
  const title = metadata.title ?? '';
  const correspondent = metadata.correspondent ?? '';
  const documentType = metadata.document_type ?? '';
  const tags = metadata.tags ?? [];

  const combinedText = `${title} ${payload.text} ${correspondent} ${tags.join(' ')}`;
  const embedding = embeddingProvider?.embed(combinedText);

  return {
    document_id: payload.external_reference,
    job_id: payload.job_id,
    last_event_id: event.event_id,
    title,
    content: payload.text,
    correspondent,
    document_type: documentType,
    tags,
    language: payload.language,
    page_count: payload.page_count,
    result_ref: payload.result_ref,
    created_at: payload.created_at ?? event.occurred_at,
    indexed_at: new Date().toISOString(),
    ...(metadata.permissions !== undefined
      ? { permissions: metadata.permissions }
      : {}),
    ...(embedding !== undefined ? { embedding } : {}),
  };
}
