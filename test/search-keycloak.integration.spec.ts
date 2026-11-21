import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { SearchResponseDto } from '../src/search/domain/types/search.types';

/**
 * Integracion opt-in contra Keycloak real y Elasticsearch real. Se omite
 * salvo que se definan TODAS estas variables:
 *
 *   RUN_SEARCH_KEYCLOAK_IT=1
 *   ELASTICSEARCH_NODE        (por ejemplo http://localhost:9200)
 *   KEYCLOAK_TOKEN_URL        (.../realms/paperless-ocr/protocol/openid-connect/token)
 *   KEYCLOAK_CLIENT_ID        (cliente con el scope search)
 *   KEYCLOAK_CLIENT_SECRET    (nunca va en el repositorio)
 *   JWT_ISSUER                (issuer del realm paperless-ocr)
 *   JWKS_URI                  (endpoint certs del realm)
 *
 * JWT_AUDIENCE es opcional (por defecto search-api).
 *
 * El token se obtiene por client credentials: es un token de servicio y no
 * trae identidad de usuario, por lo que con la politica restricted la
 * busqueda responde 200 con cero resultados. Aqui se valida la cadena de
 * autenticacion real (firma contra JWKS, issuer, audience, scope), no el
 * contenido de los resultados (cubierto por search-api.es.spec.ts).
 */
const env = process.env;
const enabled =
  env.RUN_SEARCH_KEYCLOAK_IT === '1' &&
  Boolean(
    env.ELASTICSEARCH_NODE &&
      env.KEYCLOAK_TOKEN_URL &&
      env.KEYCLOAK_CLIENT_ID &&
      env.KEYCLOAK_CLIENT_SECRET &&
      env.JWT_ISSUER &&
      env.JWKS_URI,
  );
const describeIfKeycloak = enabled ? describe : describe.skip;

const indexName = `paperless_documents_kc_${process.pid}_${Date.now()}`;

async function fetchClientCredentialsToken(): Promise<string> {
  const res = await fetch(env.KEYCLOAK_TOKEN_URL as string, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.KEYCLOAK_CLIENT_ID as string,
      client_secret: env.KEYCLOAK_CLIENT_SECRET as string,
      scope: 'search',
    }),
  });

  if (!res.ok) {
    throw new Error(`Keycloak token endpoint responded HTTP ${res.status}`);
  }

  const body = (await res.json()) as { access_token?: string };

  if (typeof body.access_token !== 'string') {
    throw new Error('Keycloak response has no access_token');
  }

  return body.access_token;
}

describeIfKeycloak('Search API con Keycloak y Elasticsearch reales (opt-in)', () => {
  jest.setTimeout(60_000);

  let app: INestApplication;
  let token: string;

  beforeAll(async () => {
    process.env.SEARCH_INDEX_NAME = indexName;
    process.env.JWT_AUDIENCE = env.JWT_AUDIENCE ?? 'search-api';
    delete process.env.JWT_JWKS_JSON;

    token = await fetchClientCredentialsToken();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await fetch(`${env.ELASTICSEARCH_NODE}/${indexName}`, { method: 'DELETE' });
  });

  it('acepta un token real de Keycloak con scope search', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/search')
      .set('Authorization', `Bearer ${token}`)
      .query({ q: 'contrato' })
      .expect(200);
    const body = res.body as SearchResponseDto;

    expect(body.engine).toBe('elasticsearch');
    expect(Array.isArray(body.items)).toBe(true);
  });

  it('acepta el token real tambien en /v1/suggest', async () => {
    await request(app.getHttpServer())
      .get('/v1/suggest')
      .set('Authorization', `Bearer ${token}`)
      .query({ prefix: 'co' })
      .expect(200);
  });

  it('responde 401 sin token', async () => {
    await request(app.getHttpServer())
      .get('/v1/search')
      .query({ q: 'contrato' })
      .expect(401);
  });

  it('responde 401 con un token manipulado', async () => {
    const tampered = `${token.slice(0, -4)}AAAA`;

    await request(app.getHttpServer())
      .get('/v1/search')
      .set('Authorization', `Bearer ${tampered}`)
      .query({ q: 'contrato' })
      .expect(401);
  });
});
