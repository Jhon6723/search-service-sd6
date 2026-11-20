import { OcrCompletedEvent } from '../types/search.types';
import { mapEventToSearchDocument } from './search-document.mapper';

const event: OcrCompletedEvent = {
  event_id: 'evt-1',
  event_type: 'OcrCompleted',
  occurred_at: '2026-11-20T00:00:00Z',
  correlation_id: 'corr-1',
  payload: {
    job_id: 'job-1',
    external_reference: 'doc-42',
    title: 'Factura EPM',
    text: 'pago de energia electrica',
    correspondent: 'EPM',
    document_type: 'factura',
    tags: ['hogar', 'servicios'],
    language: 'es',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
    created_at: '2026-11-19T00:00:00Z',
  },
};

describe('mapEventToSearchDocument', () => {
  it('maps the event payload to an indexable record', () => {
    const record = mapEventToSearchDocument(event);

    expect(record.document_id).toBe('doc-42');
    expect(record.job_id).toBe('job-1');
    expect(record.last_event_id).toBe('evt-1');
    expect(record.title).toBe('Factura EPM');
    expect(record.content).toBe('pago de energia electrica');
    expect(record.correspondent).toBe('EPM');
    expect(record.document_type).toBe('factura');
    expect(record.tags).toEqual(['hogar', 'servicios']);
    expect(record.language).toBe('es');
    expect(record.page_count).toBe(2);
    expect(record.result_ref).toBe('outputs/job-1/archive.pdf');
    expect(record.created_at).toBe('2026-11-19T00:00:00Z');
    expect(record.indexed_at).toBeDefined();
    expect(record.embedding).toBeUndefined();
  });

  it('includes the embedding when a provider is given', () => {
    const record = mapEventToSearchDocument(event, {
      embed: () => [0.1, 0.2],
    });

    expect(record.embedding).toEqual([0.1, 0.2]);
  });
});
