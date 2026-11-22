import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  processedEventsIndexName,
} from '../src/search/infrastructure/elasticsearch/elasticsearch-processed-event.store';

/**
 * Backfill / reconstruccion desde cero (opt-in): siembra documentos por el
 * espejo HTTP POST /v1/events/ocr-completed, borra los indices de
 * documentos y de eventos procesados, re-emite los mismos eventos y
 * verifica el conteo identico. Requiere ELASTICSEARCH_NODE apuntando a un
 * cluster vivo (docker compose up -d elasticsearch); usa indice propio
 * por ejecucion, tokens firmados con RSA en memoria y el scope
 * search:admin.
 *
 * Replica operativamente el script reemit-search-events de ocr-service:
 * reutiliza el event_id original del outbox, de modo que el segundo
 * ciclo de re-emision previo al borrado del indice de eventos procesados
 * responde DUPLICATE, y tras borrar ambos indices responde INDEXED.
 */
const esNode = process.env.ELASTICSEARCH_NODE;
const describeIfEs = esNode ? describe : describe.skip;

const ISSUER = 'http://keycloak.e2e/realms/paperless-ocr';
const AUDIENCE = 'search-api';
const KID = 'e2e-backfill-key';
const indexName = `paperless_documents_backfill_${process.pid}_${Date.now()}`;
const processedIndexName = processedEventsIndexName(indexName);

const DOCUMENT_COUNT = 6;

interface SeedEvent {
  event_id: string;
  body: Record<string, unknown>;
}

function seedEvents(): SeedEvent[] {
  return Array.from({ length: DOCUMENT_COUNT }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');

    return {
      event_id: `evt-backfill-${n}`,
      body: {
        event_id: `evt-backfill-${n}`,
        occurred_at: '2026-11-20T10:00:00.000Z',
        job_id: `job-backfill-${n}`,
        external_reference: `doc-backfill-${n}`,
        correlation_id: `corr-backfill-${n}`,
        text: `contenido OCR del documento de backfill numero ${n}`,
        language: 'spa',
        page_count: 1,
        result_ref: `outputs/job-backfill-${n}/archive.pdf`,
        metadata: {
          title: `Documento backfill ${n}`,
          document_type: 'informe',
          tags: ['backfill'],
          permissions: { owner_user_id: 7, viewer_user_ids: [7] },
        },
      },
    };
  });
}

async function countDocuments(index: string): Promise<number> {
  const res = await fetch(`${esNode}/${index}/_count`);

  if (!res.ok) {
    return 0;
  }

  return ((await res.json()) as { count: number }).count;
}

async function waitForCount(
  index: string,
  expected: number,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countDocuments(index)) === expected) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out waiting for ${expected} documents in ${index} (got ${await countDocuments(index)})`,
  );
}

describeIfEs('Backfill: reconstruccion del indice desde los eventos (opt-in)', () => {
  jest.setTimeout(90_000);

  let privateKey: KeyLike;
  let jwksJson: string;
  let app: INestApplication;
  const events = seedEvents();

  async function bearer(
    scope = 'search:admin',
    extraClaims: Record<string, unknown> = {},
  ): Promise<string> {
    const token = await new SignJWT({ scope, ...extraClaims })
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .setSubject('service-account-search-admin')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);

    return `Bearer ${token}`;
  }

  async function postEvent(body: Record<string, unknown>): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/v1/events/ocr-completed')
      .set('Authorization', await bearer())
      .send(body)
      .expect(202);

    return (response.body as { status: string }).status;
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { modulusLength: 2048 });

    privateKey = pair.privateKey;
    jwksJson = JSON.stringify({
      keys: [
        {
          ...(await exportJWK(pair.publicKey)),
          kid: KID,
          alg: 'RS256',
          use: 'sig',
        },
      ],
    });

    process.env.ELASTICSEARCH_NODE = esNode;
    process.env.SEARCH_INDEX_NAME = indexName;
    process.env.JWT_ISSUER = ISSUER;
    process.env.JWT_AUDIENCE = AUDIENCE;
    process.env.JWT_JWKS_JSON = jwksJson;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' });
    await fetch(`${esNode}/${processedIndexName}`, { method: 'DELETE' });
  });

  it('reconstruye el indice desde cero con conteo identico', async () => {
    // 1. Siembra inicial por el espejo HTTP (equivale al flujo normal +
    //    una primera pasada de backfill).
    for (const event of events) {
      await expect(postEvent(event.body)).resolves.toBe('INDEXED');
    }
    await waitForCount(indexName, DOCUMENT_COUNT);

    // Re-entrega del mismo event_id sin borrado: idempotente, no duplica.
    for (const event of events) {
      await expect(postEvent(event.body)).resolves.toBe('DUPLICATE');
    }
    await waitForCount(indexName, DOCUMENT_COUNT);

    // 2. Reconciliacion por ventana: reporta los ids indexados.
    const listed = await request(app.getHttpServer())
      .get('/v1/admin/indexed-documents')
      .query({
        date_from: '2026-11-19T00:00:00.000Z',
        date_to: '2026-11-21T00:00:00.000Z',
      })
      .set('Authorization', await bearer())
      .expect(200);

    expect(listed.body.total).toBe(DOCUMENT_COUNT);
    expect(listed.body.document_ids).toHaveLength(DOCUMENT_COUNT);
    expect(listed.body.truncated).toBe(false);

    // 3. Catastrofe controlada: se pierden ambos indices.
    for (const index of [indexName, processedIndexName]) {
      const res = await fetch(`${esNode}/${index}`, { method: 'DELETE' });
      expect(res.ok).toBe(true);
    }
    expect(await countDocuments(indexName)).toBe(0);

    // El readiness re-provisiona el indice de documentos (ensureIndex).
    await request(app.getHttpServer()).get('/v1/health/ready').expect(200);

    // 4. Backfill: re-emision de los mismos eventos (event_id original
    //    del outbox). Los claims murieron con su indice: todo INDEXED.
    for (const event of events) {
      await expect(postEvent(event.body)).resolves.toBe('INDEXED');
    }

    // 5. Convergencia: conteo identico al de la siembra.
    await waitForCount(indexName, DOCUMENT_COUNT);

    const search = await request(app.getHttpServer())
      .get('/v1/search')
      .query({ q: 'backfill' })
      // user_id 7: duenio de los documentos sembrados (visibilidad
      // restricted por defecto); scope search: endpoint de consulta.
      .set('Authorization', await bearer('search', { user_id: 7 }))
      .expect(200);

    expect((search.body as { total: number }).total).toBe(DOCUMENT_COUNT);
  });
});
