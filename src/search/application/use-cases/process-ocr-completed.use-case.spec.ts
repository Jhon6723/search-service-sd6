import type { SearchIndexStore } from '../../domain/ports/search-index-store.port';
import type {
  OcrCompletedEvent,
  SearchDocumentRecord,
} from '../../domain/types/search.types';
import { ClaimInProgressError } from '../errors/claim-in-progress.error';
import type {
  ClaimState,
  ProcessedEventStore,
} from '../ports/processed-event-store.port';
import { ProcessOcrCompletedUseCase } from './process-ocr-completed.use-case';

const event: OcrCompletedEvent = {
  event_id: 'evt-1',
  event_type: 'OcrCompleted',
  occurred_at: '2026-11-20T00:00:00Z',
  correlation_id: 'corr-1',
  payload: {
    job_id: 'job-1',
    external_reference: 'doc-42',
    text: 'texto extraido',
    language: 'spa',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
    created_at: '2026-11-19T00:00:00Z',
    metadata: {
      title: 'Factura EPM',
      correspondent: 'EPM',
      document_type: 'factura',
      tags: ['hogar'],
      permissions: {
        owner_user_id: 7,
        viewer_user_ids: [7, 12],
      },
    },
  },
};

interface IndexStoreMock {
  upsert: jest.Mock<Promise<void>, [SearchDocumentRecord]>;
}

interface ProcessedStoreMock {
  tryClaim: jest.Mock<Promise<ClaimState>, [string]>;
  markProcessed: jest.Mock<Promise<void>, [string]>;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('ProcessOcrCompletedUseCase', () => {
  let indexStore: IndexStoreMock;
  let processedStore: ProcessedStoreMock;
  let useCase: ProcessOcrCompletedUseCase;

  beforeEach(() => {
    indexStore = {
      upsert: jest.fn().mockResolvedValue(undefined),
    };
    processedStore = {
      tryClaim: jest.fn().mockResolvedValue('claimed'),
      markProcessed: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new ProcessOcrCompletedUseCase(
      indexStore as unknown as SearchIndexStore,
      processedStore as unknown as ProcessedEventStore,
    );
  });

  it('maps and indexes the document before marking the message as processed', async () => {
    const result = await useCase.execute(event, { messageId: 'msg-1' });

    expect(processedStore.tryClaim).toHaveBeenCalledWith('msg-1');
    expect(indexStore.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        document_id: 'doc-42',
        job_id: 'job-1',
        last_event_id: 'evt-1',
        title: 'Factura EPM',
        content: 'texto extraido',
        correspondent: 'EPM',
        document_type: 'factura',
        tags: ['hogar'],
        language: 'spa',
        page_count: 2,
        result_ref: 'outputs/job-1/archive.pdf',
      }),
    );
    expect(processedStore.markProcessed).toHaveBeenCalledWith('msg-1');
    expect(
      indexStore.upsert.mock.invocationCallOrder[0],
    ).toBeLessThan(processedStore.markProcessed.mock.invocationCallOrder[0]);
    expect(result).toEqual({
      status: 'indexed',
      documentId: 'doc-42',
      eventId: 'evt-1',
    });
  });

  it('does not index or mark a message that was already processed', async () => {
    processedStore.tryClaim.mockResolvedValue('processed');

    const result = await useCase.execute(event, { messageId: 'msg-1' });

    expect(indexStore.upsert).not.toHaveBeenCalled();
    expect(processedStore.markProcessed).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: 'duplicate',
      documentId: 'doc-42',
      eventId: 'evt-1',
    });
  });

  it('lets only one simultaneous delivery claim and index the message', async () => {
    let releaseFirst!: (claim: ClaimState) => void;
    processedStore.tryClaim
      .mockImplementationOnce(
        () =>
          new Promise<ClaimState>((resolve) => {
            releaseFirst = resolve;
          }),
      )
      .mockResolvedValueOnce('processed');

    const first = useCase.execute(event, { messageId: 'msg-1' });
    const second = useCase.execute(event, { messageId: 'msg-1' });

    await flush();

    expect(indexStore.upsert).not.toHaveBeenCalled();

    releaseFirst('claimed');

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(indexStore.upsert).toHaveBeenCalledTimes(1);
    expect(processedStore.markProcessed).toHaveBeenCalledTimes(1);
    expect(firstResult.status).toBe('indexed');
    expect(secondResult.status).toBe('duplicate');
  });

  it('does not ack as duplicate when the lease is still live (own lease on redelivery)', async () => {
    processedStore.tryClaim.mockResolvedValue('processing');

    await expect(
      useCase.execute(event, { messageId: 'msg-1' }),
    ).rejects.toBeInstanceOf(ClaimInProgressError);

    expect(indexStore.upsert).not.toHaveBeenCalled();
    expect(processedStore.markProcessed).not.toHaveBeenCalled();
  });

  it('does not mark the message when indexing fails', async () => {
    indexStore.upsert.mockRejectedValue(new Error('Elasticsearch down'));

    await expect(
      useCase.execute(event, { messageId: 'msg-1' }),
    ).rejects.toThrow('Elasticsearch down');

    expect(processedStore.markProcessed).not.toHaveBeenCalled();
  });

  it('propagates a persistence failure so the message is not acknowledged', async () => {
    processedStore.markProcessed.mockRejectedValue(
      new Error('processed event write failed'),
    );

    await expect(
      useCase.execute(event, { messageId: 'msg-1' }),
    ).rejects.toThrow('processed event write failed');

    expect(indexStore.upsert).toHaveBeenCalledTimes(1);
  });

  it('does not index when the idempotency claim fails', async () => {
    processedStore.tryClaim.mockRejectedValue(
      new Error('processed event lookup failed'),
    );

    await expect(
      useCase.execute(event, { messageId: 'msg-1' }),
    ).rejects.toThrow('processed event lookup failed');

    expect(indexStore.upsert).not.toHaveBeenCalled();
  });
});
