import { EmbeddingProvider } from '../ports/embedding-provider.port';
import { OcrCompletedEvent, SearchDocumentRecord } from '../types/search.types';

/**
 * Traduce el evento del contrato OcrCompleted al documento indexable.
 * El bloque metadata del payload es best-effort (ADR-0015): los campos
 * ausentes quedan como cadena vacia o arreglo vacio y el documento sigue
 * siendo indexable por su texto. Cuando hay EmbeddingProvider configurado
 * (search-service#6, ADR-0016) el documento se enriquece con su vector
 * 384 dims calculado localmente; sin proveedor el campo queda ausente y
 * el indice solo sirve fulltext.
 */
export async function mapEventToSearchDocument(
  event: OcrCompletedEvent,
  embeddingProvider?: EmbeddingProvider,
): Promise<SearchDocumentRecord> {
  const { payload } = event;
  const metadata = payload.metadata ?? {};
  const title = metadata.title ?? '';
  const correspondent = metadata.correspondent ?? '';
  const documentType = metadata.document_type ?? '';
  const tags = metadata.tags ?? [];

  const combinedText = `${title} ${payload.text} ${correspondent} ${tags.join(' ')}`;
  const embedding = embeddingProvider
    ? await embeddingProvider.embed(combinedText, 'passage')
    : undefined;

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
