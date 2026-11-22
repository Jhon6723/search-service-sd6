import {
  INestApplication,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { SEARCH_QUERY_STORE } from '../src/search/domain/ports/search-query-store.port';
import { SearchAccessContext } from '../src/search/domain/ports/search-query-store.port';
import { EMBEDDING_PROVIDER } from '../src/search/domain/ports/embedding-provider.port';
import { TOKEN_VERIFIER } from '../src/search/domain/ports/token-verifier.port';
import { AuthUnavailableError } from '../src/search/domain/errors/auth.errors';
import {
  SearchResponseDto,
  SuggestResponseDto,
} from '../src/search/domain/types/search.types';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';

const adapterMock = {
  ensureIndex: jest.fn().mockResolvedValue(undefined),
  ping: jest.fn().mockResolvedValue(undefined),
  upsert: jest.fn().mockResolvedValue(undefined),
};

const queryStoreMock = {
  search: jest.fn(),
  suggest: jest.fn(),
};

const verifierMock = {
  verify: jest.fn(),
};const searchResponse: SearchResponseDto = {
  engine: 'elasticsearch',
  mode: 'fulltext',
  query: 'contrato',
  total: 1,
  page: 1,
  page_size: 10,
  took_ms: 3.5,
  items: [
    {
      document_id: 'doc-001',
      job_id: '00000000-0000-4000-8000-000000000001',
      title: 'Contrato de arrendamiento',
      correspondent: 'Inmobiliaria Andina SAS',
      document_type: 'contrato',
      tags: ['legal'],
      page_count: 5,
      created_at: '2026-04-01T00:00:00.000Z',
      score: 4.8123,
      highlights: ['...<mark>contrato</mark>...'],
    },
  ],
};

const suggestResponse: SuggestResponseDto = {
  engine: 'elasticsearch',
  prefix: 'Poliza',
  took_ms: 2.1,
  suggestions: [
    {
      text: 'Poliza colectiva de seguro medico',
      document_id: 'doc-005',
      document_type: 'poliza',
      score: 19,
    },
  ],
};

describe('Search API', () => {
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
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    queryStoreMock.search.mockReset();
    queryStoreMock.suggest.mockReset();
    verifierMock.verify.mockReset();
    queryStoreMock.search.mockResolvedValue(searchResponse);
    queryStoreMock.suggest.mockResolvedValue(suggestResponse);
    verifierMock.verify.mockResolvedValue({
      sub: 'user-1',
      userId: 7,
      clientId: 'search-api',
      scopes: ['search'],
      groups: ['3', '5'],
      realmRoles: [],
      claims: {},
    });
  });

  const access: SearchAccessContext = { userId: 7, groups: ['3', '5'] };

  afterAll(async () => {
    await app.close();
  });

  describe('GET /v1/search', () => {
    it('responds 200 with the SearchResponse contract shape', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(200);

      expect(response.body).toEqual(searchResponse);
    });

    it('passes pagination and filters to the SearchQueryStore port', async () => {
      const dateFrom = '2026-04-01T00:00:00.000Z';
      const dateTo = '2026-10-31T23:59:59.000Z';

      await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({
          q: 'incumplimiento penalidad',
          document_type: 'contrato',
          correspondent: 'Inmobiliaria Andina SAS',
          tag: 'legal',
          date_from: dateFrom,
          date_to: dateTo,
          page: 2,
          page_size: 5,
        })
        .expect(200);

      expect(queryStoreMock.search).toHaveBeenCalledWith({
        q: 'incumplimiento penalidad',
        mode: 'fulltext',
        document_type: 'contrato',
        correspondent: 'Inmobiliaria Andina SAS',
        tag: 'legal',
        date_from: dateFrom,
        date_to: dateTo,
        page: 2,
        page_size: 5,
      }, access);
    });

    it('applies the OpenAPI pagination defaults', async () => {
      await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(200);

      expect(queryStoreMock.search).toHaveBeenCalledWith({
        q: 'contrato',
        mode: 'fulltext',
        page: 1,
        page_size: 10,
      }, access);
    });

    it.each([
      [{ mode: 'fuzzy' }, 'INVALID_MODE'],
      [{ document_type: 'otro' }, 'INVALID_DOCUMENT_TYPE'],
      [{ page: 0 }, 'INVALID_PAGE'],
      [{ page: 'abc' }, 'INVALID_PAGE'],
      [{ page_size: 51 }, 'INVALID_PAGE_SIZE'],
      [{ date_from: 'not-a-date' }, 'INVALID_DATE_FROM'],
      [{ date_to: 'not-a-date' }, 'INVALID_DATE_TO'],
      [
        {
          date_from: '2026-10-31T23:59:59.000Z',
          date_to: '2026-04-01T00:00:00.000Z',
        },
        'INVALID_DATE_RANGE',
      ],
      [{ engine: 'solr' }, 'INVALID_ENGINE'],
    ])(
      'responds 400 for invalid parameters %#',
      async (query, errorCode) => {
        const response = await request(app.getHttpServer())
          .get('/v1/search')
          .set('Authorization', 'Bearer test-token')
          .query(query)
          .expect(400);

        expect(response.body).toEqual({
          error_code: errorCode,
          message: expect.any(String),
        });
        expect(queryStoreMock.search).not.toHaveBeenCalled();
      },
    );

    it.each(['semantic', 'hybrid'])(
      'responds 501 for the %s mode',
      async (mode) => {
        const response = await request(app.getHttpServer())
          .get('/v1/search')
          .set('Authorization', 'Bearer test-token')
          .query({ mode })
          .expect(501);

        expect(response.body).toEqual({
          error_code: 'NOT_IMPLEMENTED',
          message: expect.stringContaining(mode),
        });
        expect(queryStoreMock.search).not.toHaveBeenCalled();
      },
    );

    describe('with a configured embedding provider', () => {
      let semanticApp: INestApplication;
      const embedMock = jest.fn().mockResolvedValue(new Array(384).fill(0));

      beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
          imports: [AppModule],
        })
          .overrideProvider(ElasticsearchSearchAdapter)
          .useValue(adapterMock)
          .overrideProvider(SEARCH_QUERY_STORE)
          .useValue(queryStoreMock)
          .overrideProvider(TOKEN_VERIFIER)
          .useValue(verifierMock)
          .overrideProvider(EMBEDDING_PROVIDER)
          .useValue({ embed: embedMock })
          .compile();

        semanticApp = moduleRef.createNestApplication();
        await semanticApp.init();
      });

      afterAll(async () => {
        await semanticApp.close();
      });

      it.each(['semantic', 'hybrid'])(
        'delegates the %s query to the store',
        async (mode) => {
          await request(semanticApp.getHttpServer())
            .get('/v1/search')
            .set('Authorization', 'Bearer test-token')
            .query({ q: 'contrato', mode })
            .expect(200);

          expect(queryStoreMock.search).toHaveBeenCalledWith(
            expect.objectContaining({ q: 'contrato', mode }),
            access,
          );
        },
      );
    });

    it('responds 503 when the port rejects with fetch failed', async () => {
      queryStoreMock.search.mockRejectedValueOnce(
        new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:9200'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(503);

      expect(response.body).toEqual({
        error_code: 'SERVICE_UNAVAILABLE',
        message: 'Search service is temporarily unavailable',
      });
      expect(JSON.stringify(response.body)).not.toContain('ECONNREFUSED');
      expect(JSON.stringify(response.body)).not.toContain('fetch failed');
    });

    it('responds 500 without leaking internal details', async () => {
      queryStoreMock.search.mockRejectedValueOnce(
        new Error('unexpected internal detail'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(500);

      expect(response.body).toEqual({
        error_code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(JSON.stringify(response.body)).not.toContain(
        'unexpected internal detail',
      );
    });

    it('responds 500 generically for an HttpException 500', async () => {
      queryStoreMock.search.mockRejectedValueOnce(
        new InternalServerErrorException('internal http detail'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(500);

      expect(response.body).toEqual({
        error_code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      });
      expect(JSON.stringify(response.body)).not.toContain(
        'internal http detail',
      );
    });

    it('responds 503 generically for an HttpException 503', async () => {
      queryStoreMock.search.mockRejectedValueOnce(
        new ServiceUnavailableException('internal unavailable detail'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(503);

      expect(response.body).toEqual({
        error_code: 'SERVICE_UNAVAILABLE',
        message: 'Search service is temporarily unavailable',
      });
      expect(JSON.stringify(response.body)).not.toContain(
        'internal unavailable detail',
      );
    });

    it('propagates the correlation id header', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .set('x-correlation-id', 'corr-123')
        .expect(200);

      expect(response.headers['x-correlation-id']).toBe('corr-123');
    });
  });

  describe('GET /v1/suggest', () => {
    it('responds 200 with the SuggestResponse contract shape', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/suggest')
        .set('Authorization', 'Bearer test-token')
        .query({ prefix: 'Poliza', limit: 3 })
        .expect(200);

      expect(response.body).toEqual(suggestResponse);
      expect(queryStoreMock.suggest).toHaveBeenCalledWith('Poliza', 3, access);
    });

    it('applies the OpenAPI limit default', async () => {
      await request(app.getHttpServer())
        .get('/v1/suggest')
        .set('Authorization', 'Bearer test-token')
        .query({ prefix: 'Po' })
        .expect(200);

      expect(queryStoreMock.suggest).toHaveBeenCalledWith('Po', 5, access);
    });

    it.each([
      [{}, 'INVALID_PREFIX'],
      [{ prefix: 'a' }, 'INVALID_PREFIX'],
      [{ prefix: '  a  ' }, 'INVALID_PREFIX'],
      [{ prefix: 'Poliza', limit: 0 }, 'INVALID_LIMIT'],
      [{ prefix: 'Poliza', limit: 21 }, 'INVALID_LIMIT'],
      [{ prefix: 'Poliza', limit: 'abc' }, 'INVALID_LIMIT'],
      [{ prefix: 'Poliza', engine: 'solr' }, 'INVALID_ENGINE'],
    ])(
      'responds 400 for invalid parameters %#',
      async (query, errorCode) => {
        const response = await request(app.getHttpServer())
          .get('/v1/suggest')
          .set('Authorization', 'Bearer test-token')
          .query(query)
          .expect(400);

        expect(response.body).toEqual({
          error_code: errorCode,
          message: expect.any(String),
        });
        expect(queryStoreMock.suggest).not.toHaveBeenCalled();
      },
    );

    it('responds 503 when the port rejects with a timeout', async () => {
      queryStoreMock.suggest.mockRejectedValueOnce(
        Object.assign(new Error('request timeout'), { name: 'TimeoutError' }),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/suggest')
        .set('Authorization', 'Bearer test-token')
        .query({ prefix: 'Poliza' })
        .expect(503);

      expect(response.body).toEqual({
        error_code: 'SERVICE_UNAVAILABLE',
        message: 'Search service is temporarily unavailable',
      });
      expect(JSON.stringify(response.body)).not.toContain('timeout');
    });
  });

  describe('Authentication (JWT guard)', () => {
    beforeEach(() => {
      verifierMock.verify.mockResolvedValue({
        sub: 'user-1',
        clientId: 'search-api',
        scopes: ['search'],
        groups: [],
        realmRoles: [],
        claims: {},
      });
    });

    it('GET /v1/search without token responds 401 UNAUTHORIZED', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .query({ q: 'contrato' })
        .expect(401);

      expect(response.body).toEqual({
        error_code: 'UNAUTHORIZED',
        message: expect.any(String),
      });
      expect(response.headers['www-authenticate']).toContain('Bearer');
      expect(verifierMock.verify).not.toHaveBeenCalled();
    });

    it('GET /v1/search with non-Bearer scheme responds 401 UNAUTHORIZED', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Basic abc123')
        .query({ q: 'contrato' })
        .expect(401);

      expect(response.body).toEqual({
        error_code: 'UNAUTHORIZED',
        message: expect.any(String),
      });
      expect(response.headers['www-authenticate']).toContain('Bearer');
    });

    it('GET /v1/search with token without search scope responds 401 INSUFFICIENT_SCOPE', async () => {
      verifierMock.verify.mockResolvedValueOnce({
        sub: 'user-2',
        clientId: 'search-api',
        scopes: ['ocr'],
        groups: [],
        realmRoles: [],
        claims: {},
      });

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(401);

      expect(response.body).toEqual({
        error_code: 'INSUFFICIENT_SCOPE',
        message: expect.any(String),
      });
      expect(response.headers['www-authenticate']).toContain('Bearer');
      expect(queryStoreMock.search).not.toHaveBeenCalled();
    });

    it('GET /v1/search with valid token and search scope responds 200', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(200);

      expect(response.body).toEqual(searchResponse);
    });

    it('GET /v1/search when authentication is unavailable responds 503 AUTH_UNAVAILABLE', async () => {
      verifierMock.verify.mockRejectedValueOnce(
        new AuthUnavailableError('Unable to obtain JWT verification keys'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/search')
        .set('Authorization', 'Bearer test-token')
        .query({ q: 'contrato' })
        .expect(503);

      expect(response.body).toEqual({
        error_code: 'AUTH_UNAVAILABLE',
        message: 'Authentication service temporarily unavailable',
      });
      expect(JSON.stringify(response.body)).not.toContain(
        'Unable to obtain JWT verification keys',
      );
    });

    it('GET /v1/health remains public', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/health')
        .expect(200);

      expect(response.body).toEqual({
        status: 'ok',
        service: 'search-service',
      });
    });

    it('GET /v1/health/ready remains public', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/health/ready')
        .expect(200);

      expect(response.body).toEqual({ status: 'ok' });
    });
  });
});
