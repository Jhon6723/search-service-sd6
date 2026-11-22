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
    text: 'pago de energia electrica',
    language: 'es',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
    created_at: '2026-11-19T00:00:00Z',
    metadata: {
      title: 'Factura EPM',
      correspondent: 'EPM',
      document_type: 'factura',
      tags: ['hogar', 'servicios'],
      permissions: {
        owner_user_id: 7,
        viewer_user_ids: [7, 12],
        viewer_group_ids: [3],
      },
    },
  },
};

describe('mapEventToSearchDocument', () => {
  it('maps the event payload and metadata to an indexable record', async () => {
    const record = await mapEventToSearchDocument(event);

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
    expect(record.permissions).toEqual({
      owner_user_id: 7,
      viewer_user_ids: [7, 12],
      viewer_group_ids: [3],
    });
    expect(record.indexed_at).toBeDefined();
    expect(record.embedding).toBeUndefined();
  });

  it('indexes a minimal event when the metadata block is absent', async () => {
    const minimal: OcrCompletedEvent = {
      ...event,
      payload: {
        job_id: 'job-2',
        external_reference: 'doc-9',
        text: 'contenido ocr',
        language: 'es',
        page_count: 1,
        result_ref: 'outputs/job-2/archive.pdf',
      },
    };

    const record = await mapEventToSearchDocument(minimal);

    expect(record.document_id).toBe('doc-9');
    expect(record.title).toBe('');
    expect(record.correspondent).toBe('');
    expect(record.document_type).toBe('');
    expect(record.tags).toEqual([]);
    expect(record.permissions).toBeUndefined();
    expect(record.created_at).toBe('2026-11-20T00:00:00Z');
  });

  it('embeds the combined text as a passage when a provider is given', async () => {
    const embed = jest.fn().mockResolvedValue([0.1, 0.2]);
    const record = await mapEventToSearchDocument(event, { embed });

    expect(embed).toHaveBeenCalledWith(
      'Factura EPM pago de energia electrica EPM hogar servicios',
      'passage',
    );
    expect(record.embedding).toEqual([0.1, 0.2]);
  });
});
