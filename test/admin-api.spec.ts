import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ProcessOcrCompletedUseCase } from '../src/search/application/use-cases/process-ocr-completed.use-case';
import { ClaimInProgressError } from '../src/search/application/errors/claim-in-progress.error';
import {
  SEARCH_QUERY_STORE,
  SearchQueryStore,
} from '../src/search/domain/ports/search-query-store.port';
import { TOKEN_VERIFIER } from '../src/search/domain/ports/token-verifier.port';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';

const adapterMock = {
  ensureIndex: jest.fn().mockResolvedValue(undefined),
  ping: jest.fn().mockResolvedValue(undefined),
  upsert: jest.fn().mockResolvedValue(undefined),
};

const processMock = {
  execute: jest.fn(),
};

const queryStoreMock: { [K in keyof SearchQueryStore]: jest.Mock } = {
  search: jest.fn(),
  suggest: jest.fn(),
  listIndexedIds: jest.fn(),
};

const verifierMock = {
  verify: jest.fn(),
};

const adminIdentity = {
  sub: 'service-account-search-admin',
  clientId: 'search-admin',
  scopes: ['search:admin'],
  groups: [],
  realmRoles: [],
  claims: {},
};

function validEventBody(eventId = 'evt-reemit-1'): Record<string, unknown> {
  return {
    event_id: eventId,
    occurred_at: '2026-11-20T10:00:00.000Z',
    job_id: 'job-1',
    external_reference: 'doc-1',
    correlation_id: 'corr-1',
    text: 'texto extraido del documento',
    language: 'spa',
    page_count: 2,
    result_ref: 'outputs/job-1/archive.pdf',
    metadata: { title: 'Factura 1', document_type: 'factura' },
  };
}

describe('Admin API (events mirror + reconciliation)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.ELASTICSEARCH_NODE = 'http://es.test:9200';
    process.env.JWT_ISSUER = 'http://keycloak.test/realms/paperless-ocr';
    process.env.JWT_AUDIENCE = 'search-api';
    process.env.JWKS_URI = 'http://keycloak.test/certs';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ElasticsearchSearchAdapter)
      .useValue(adapterMock)
      .overrideProvider(SEARCH_QUERY_STORE)
      .useValue(queryStoreMock)
      .overrideProvider(TOKEN_VERIFIER)
      .useValue(verifierMock)
      .overrideProvider(ProcessOcrCompletedUseCase)
      .useValue(processMock)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    processMock.execute.mockReset();
    queryStoreMock.listIndexedIds.mockReset();
    verifierMock.verify.mockReset();
    verifierMock.verify.mockResolvedValue(adminIdentity);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /v1/events/ocr-completed', () => {
    it('responds 202 INDEXED and processes the event with event_id as messageId', async () => {
      processMock.execute.mockResolvedValue({
        status: 'indexed',
        documentId: 'doc-1',
        eventId: 'evt-reemit-1',
      });

      const response = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', 'Bearer admin-token')
        .send(validEventBody())
        .expect(202);

      expect(response.body).toEqual({
        status: 'INDEXED',
        document_id: 'doc-1',
        event_id: 'evt-reemit-1',
      });
      expect(processMock.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          event_id: 'evt-reemit-1',
          payload: expect.objectContaining({
            job_id: 'job-1',
            external_reference: 'doc-1',
          }),
        }),
        { messageId: 'evt-reemit-1' },
      );
    });

    it('responds 202 DUPLICATE when the event was already processed', async () => {
      processMock.execute.mockResolvedValue({
        status: 'duplicate',
        documentId: 'doc-1',
        eventId: 'evt-reemit-1',
      });

      const response = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', 'Bearer admin-token')
        .send(validEventBody())
        .expect(202);

      expect(response.body.status).toBe('DUPLICATE');
    });

    it('responds 409 when the event has a processing claim in progress', async () => {
      processMock.execute.mockRejectedValue(
        new ClaimInProgressError('evt-reemit-1'),
      );

      const response = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', 'Bearer admin-token')
        .send(validEventBody())
        .expect(409);

      expect(response.body.error_code).toBe('EVENT_IN_PROGRESS');
    });

    const invalidBodies: Array<[unknown, string]> = [
      [[], 'body'],
      [{ ...validEventBody(), event_id: 123 }, 'event_id'],
      [{ ...validEventBody(), event_id: '' }, 'event_id'],
      [{ ...validEventBody(), job_id: '' }, 'job_id'],
      [{ ...validEventBody(), text: undefined }, 'text'],
      [{ ...validEventBody(), page_count: -1 }, 'page_count'],
      [{ ...validEventBody(), result_ref: '' }, 'result_ref'],
      [
        {
          ...validEventBody(),
          metadata: { permissions: { viewer_user_ids: [1.5] } },
        },
        'metadata.permissions.viewer_user_ids',
      ],
      [{}, 'event_id'],
    ];

    it.each(invalidBodies)(
      'responds 400 INVALID_EVENT for invalid body (%s)',
      async (body) => {
      const response = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', 'Bearer admin-token')
        .set('Content-Type', 'application/json')
        .send(body as string | object)
        .expect(400);

      expect(response.body.error_code).toBe('INVALID_EVENT');
      expect(processMock.execute).not.toHaveBeenCalled();
    });

    it('responds 401 without Bearer token', async () => {
      await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .send(validEventBody())
        .expect(401)
        .expect('WWW-Authenticate', 'Bearer');
    });

    it('responds 401 INSUFFICIENT_SCOPE with a query-only token', async () => {
      verifierMock.verify.mockResolvedValue({
        ...adminIdentity,
        scopes: ['search'],
      });

      const response = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', 'Bearer query-token')
        .send(validEventBody())
        .expect(401);

      expect(response.body.error_code).toBe('INSUFFICIENT_SCOPE');
      expect(processMock.execute).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/admin/indexed-documents', () => {
    it('lists indexed ids in the requested window', async () => {
      queryStoreMock.listIndexedIds.mockResolvedValue({
        total: 2,
        document_ids: ['doc-1', 'doc-2'],
        truncated: false,
      });

      const response = await request(app.getHttpServer())
        .get('/v1/admin/indexed-documents')
        .query({
          date_from: '2026-11-01T00:00:00.000Z',
          date_to: '2026-11-30T23:59:59.000Z',
        })
        .set('Authorization', 'Bearer admin-token')
        .expect(200);

      expect(response.body).toEqual({
        engine: 'elasticsearch',
        date_from: '2026-11-01T00:00:00.000Z',
        date_to: '2026-11-30T23:59:59.000Z',
        total: 2,
        document_ids: ['doc-1', 'doc-2'],
        truncated: false,
      });
      expect(queryStoreMock.listIndexedIds).toHaveBeenCalledWith({
        dateFrom: '2026-11-01T00:00:00.000Z',
        dateTo: '2026-11-30T23:59:59.000Z',
      });
    });

    it('lists the whole index when no window is given', async () => {
      queryStoreMock.listIndexedIds.mockResolvedValue({
        total: 0,
        document_ids: [],
        truncated: false,
      });

      const response = await request(app.getHttpServer())
        .get('/v1/admin/indexed-documents')
        .set('Authorization', 'Bearer admin-token')
        .expect(200);

      expect(response.body.total).toBe(0);
      expect(queryStoreMock.listIndexedIds).toHaveBeenCalledWith({});
    });

    it('responds 400 for an invalid window', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/admin/indexed-documents')
        .query({
          date_from: '2026-11-30T23:59:59.000Z',
          date_to: '2026-11-01T00:00:00.000Z',
        })
        .set('Authorization', 'Bearer admin-token')
        .expect(400);

      expect(response.body.error_code).toBe('INVALID_DATE_RANGE');
    });
  });
});
