import { Inject, Injectable } from '@nestjs/common';
import { mapEventToSearchDocument } from '../../domain/mappers/search-document.mapper';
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
  ) {}

  async execute(
    event: OcrCompletedEvent,
    context: OcrCompletedProcessingContext,
  ): Promise<OcrCompletedProcessingResult> {
    const document = mapEventToSearchDocument(event);

    if (await this.processedEventStore.isProcessed(context.messageId)) {
      return {
        status: 'duplicate',
        documentId: document.document_id,
        eventId: event.event_id,
      };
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
