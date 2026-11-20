import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';

const adapterMock = {
  ensureIndex: jest.fn().mockResolvedValue(undefined),
  ping: jest.fn().mockResolvedValue(undefined),
  upsert: jest.fn().mockResolvedValue(undefined),
};

describe('GET /v1/health', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Config fail-closed: el modulo la valida al instanciarse aunque el
    // adaptador de Elasticsearch este sobreescrito con un mock.
    process.env.ELASTICSEARCH_NODE = 'http://es.test:9200';
    process.env.JWT_ISSUER = 'http://keycloak.test/realms/paperless-ocr';
    process.env.JWT_AUDIENCE = 'search-api';
    process.env.JWKS_URI = 'http://keycloak.test/certs';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ElasticsearchSearchAdapter)
      .useValue(adapterMock)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    adapterMock.ping.mockClear();
    adapterMock.ping.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await app.close();
  });

  it('responds 200 with ok status', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/health')
      .expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      service: 'search-service',
    });
  });

  describe('readiness', () => {
    it('responds 200 when Elasticsearch is reachable', async () => {
      const response = await request(app.getHttpServer())
        .get('/v1/health/ready')
        .expect(200);

      expect(response.body).toEqual({ status: 'ok' });
      expect(adapterMock.ping).toHaveBeenCalledTimes(1);
    });

    it('responds 503 when Elasticsearch is down', async () => {
      adapterMock.ping.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED'),
      );

      const response = await request(app.getHttpServer())
        .get('/v1/health/ready')
        .expect(503);

      expect(response.body).toMatchObject({
        status: 'error',
        dependency: 'elasticsearch',
      });
    });
  });
});
