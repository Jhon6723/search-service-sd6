import { Injectable } from '@nestjs/common';
import type { OcrCompletedEvent } from '../../domain/types/search.types';

export interface OcrCompletedProcessingContext {
  messageId: string;
}

export class OcrCompletedProcessingDeferredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrCompletedProcessingDeferredError';
  }
}

@Injectable()
export class ProcessOcrCompletedUseCase {
  async execute(
    event: OcrCompletedEvent,
    context: OcrCompletedProcessingContext,
  ): Promise<void> {
    throw new OcrCompletedProcessingDeferredError(
      `OcrCompleted indexing is not implemented yet (messageId ${context.messageId}, job ${event.payload.job_id})`,
    );
  }
}
