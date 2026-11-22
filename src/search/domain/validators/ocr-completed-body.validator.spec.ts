import {
  OcrCompletedContractError,
  parseOcrCompletedBody,
  resolveOccurredAtIso,
} from './ocr-completed-body.validator';

const envelope = {
  eventId: 'evt-1',
  occurredAt: '2026-11-20T10:00:00.000Z',
};

function validBody(): Record<string, unknown> {
  return {
    job_id: 'job-1',
    external_reference: 'doc-1',
    correlation_id: 'corr-1',
    text: 'texto extraido',
    language: 'spa',
    page_count: 3,
    result_ref: 'outputs/job-1/archive.pdf',
  };
}

describe('parseOcrCompletedBody', () => {
  it('maps a valid ADR-0015 flat body to the internal event', () => {
    const event = parseOcrCompletedBody(validBody(), envelope);

    expect(event).toEqual({
      event_id: 'evt-1',
      event_type: 'OcrCompleted',
      occurred_at: '2026-11-20T10:00:00.000Z',
      correlation_id: 'corr-1',
      payload: {
        job_id: 'job-1',
        external_reference: 'doc-1',
        text: 'texto extraido',
        language: 'spa',
        page_count: 3,
        result_ref: 'outputs/job-1/archive.pdf',
      },
    });
  });

  it('keeps created_at and metadata when present', () => {
    const event = parseOcrCompletedBody(
      {
        ...validBody(),
        created_at: '2026-11-19T00:00:00.000Z',
        metadata: {
          title: 'Factura',
          correspondent: 'EPM',
          document_type: 'factura',
          tags: ['e2e'],
          permissions: {
            owner_user_id: 7,
            viewer_user_ids: [7, 12],
            viewer_group_ids: [3],
          },
        },
      },
      envelope,
    );

    expect(event.payload.created_at).toBe('2026-11-19T00:00:00.000Z');
    expect(event.payload.metadata?.title).toBe('Factura');
    expect(event.payload.metadata?.permissions?.viewer_group_ids).toEqual([3]);
  });

  it('accepts artifact_ref and options for producer compatibility and ignores them', () => {
    const event = parseOcrCompletedBody(
      { ...validBody(), artifact_ref: 'inbox/doc-1.pdf', options: {} },
      envelope,
    );

    expect(event.payload).not.toHaveProperty('artifact_ref');
    expect(event.payload).not.toHaveProperty('options');
  });

  it('accepts an empty text but rejects a missing one', () => {
    expect(() =>
      parseOcrCompletedBody({ ...validBody(), text: '' }, envelope),
    ).not.toThrow();

    const body = validBody();
    delete body.text;

    expect(() => parseOcrCompletedBody(body, envelope)).toThrow(
      OcrCompletedContractError,
    );
  });

  it.each([
    ['job_id', (body: Record<string, unknown>) => ({ ...body, job_id: '' })],
    [
      'external_reference',
      (body: Record<string, unknown>) => ({ ...body, external_reference: 7 }),
    ],
    [
      'correlation_id',
      (body: Record<string, unknown>) => ({ ...body, correlation_id: null }),
    ],
    [
      'language',
      (body: Record<string, unknown>) => ({ ...body, language: '' }),
    ],
    [
      'page_count negative',
      (body: Record<string, unknown>) => ({ ...body, page_count: -1 }),
    ],
    [
      'page_count non integer',
      (body: Record<string, unknown>) => ({ ...body, page_count: 1.5 }),
    ],
    [
      'result_ref',
      (body: Record<string, unknown>) => ({ ...body, result_ref: '' }),
    ],
    [
      'metadata.permissions.owner_user_id',
      (body: Record<string, unknown>) => ({
        ...body,
        metadata: { permissions: { owner_user_id: -2 } },
      }),
    ],
    [
      'metadata.tags',
      (body: Record<string, unknown>) => ({
        ...body,
        metadata: { tags: [1, 2] },
      }),
    ],
  ])('rejects invalid body: %s', (_label, mutate) => {
    expect(() => parseOcrCompletedBody(mutate(validBody()), envelope)).toThrow(
      OcrCompletedContractError,
    );
  });
});

describe('resolveOccurredAtIso', () => {
  it('defaults to the current time when absent', () => {
    const before = Date.now();

    expect(Date.parse(resolveOccurredAtIso(undefined))).toBeGreaterThanOrEqual(
      before,
    );
  });

  it('accepts a valid ISO date-time', () => {
    expect(resolveOccurredAtIso('2026-11-20T10:00:00.000Z')).toBe(
      '2026-11-20T10:00:00.000Z',
    );
  });

  it.each([[null], [''], ['not-a-date'], [1730000000000]])(
    'rejects invalid occurred_at: %p',
    (value) => {
      expect(() => resolveOccurredAtIso(value)).toThrow(
        OcrCompletedContractError,
      );
    },
  );
});
