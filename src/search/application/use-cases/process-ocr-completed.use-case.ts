import { Inject, Injectable, Optional } from '@nestjs/common';
import { ClaimInProgressError } from '../errors/claim-in-progress.error';
import { mapEventToSearchDocument } from '../../domain/mappers/search-document.mapper';
import {
  EMBEDDING_PROVIDER,
  EmbeddingProvider,
} from '../../domain/ports/embedding-provider.port';
import {
  SEARCH_INDEX_STORE,
  SearchIndexStore,
} from '../../domain/ports/search-index-store.port';
import type { OcrCompletedEvent } from '../../domain/types/search.types';
import {
  PROCESSED_EVENT_STORE,
  ProcessedEventStore,
} from '../ports/processed-event-store.port';

export interface OcrCompletedProcessingContext {
  messageId: string;
}

export type OcrCompletedProcessingStatus = 'indexed' | 'duplicate';

export interface OcrCompletedProcessingResult {
  status: OcrCompletedProcessingStatus;
  documentId: string;
  eventId: string;
}

@Injectable()
export class ProcessOcrCompletedUseCase {
  constructor(
    @Inject(SEARCH_INDEX_STORE)
    private readonly indexStore: SearchIndexStore,
    @Inject(PROCESSED_EVENT_STORE)
    private readonly processedEventStore: ProcessedEventStore,
    @Optional()
    @Inject(EMBEDDING_PROVIDER)
    private readonly embeddingProvider?: EmbeddingProvider,
  ) {}

  async execute(
    event: OcrCompletedEvent,
    context: OcrCompletedProcessingContext,
  ): Promise<OcrCompletedProcessingResult> {
    const document = await mapEventToSearchDocument(
      event,
      this.embeddingProvider,
    );

    const claim = await this.processedEventStore.tryClaim(context.messageId);

    if (claim === 'processed') {
      return {
        status: 'duplicate',
        documentId: document.document_id,
        eventId: event.event_id,
      };
    }

    if (claim === 'processing') {
      throw new ClaimInProgressError(context.messageId);
    }

    await this.indexStore.upsert(document);
    await this.processedEventStore.markProcessed(context.messageId);

    return {
      status: 'indexed',
      documentId: document.document_id,
      eventId: event.event_id,
    };
  }
}
