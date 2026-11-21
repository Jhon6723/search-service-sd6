import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  SearchDocumentRecord,
  SearchResponseDto,
  SuggestResponseDto,
} from '../src/search/domain/types/search.types';
import { ElasticsearchSearchAdapter } from '../src/search/infrastructure/elasticsearch/elasticsearch-search.adapter';

/**
 * e2e HTTP de GET /v1/search y GET /v1/suggest contra un Elasticsearch real
 * (opt-in): solo corre si ELASTICSEARCH_NODE apunta a un cluster vivo, por
 * ejemplo con docker compose up -d elasticsearch. Usa un indice de pruebas
 * propio por ejecucion, documentos sinteticos y tokens firmados con un par
 * RSA generado en memoria (se entrega como JWT_JWKS_JSON); no requiere
 * Keycloak. Para la validacion contra Keycloak real ver
 * search-keycloak.integration.spec.ts.
 */
const esNode = process.env.ELASTICSEARCH_NODE;
const describeIfEs = esNode ? describe : describe.skip;

const ISSUER = 'http://keycloak.e2e/realms/paperless-ocr';
const AUDIENCE = 'search-api';
const KID = 'e2e-key';
const indexName = `paperless_documents_e2e_${process.pid}_${Date.now()}`;

function makeDocument(
  id: string,
  overrides: Partial<SearchDocumentRecord>,
): SearchDocumentRecord {
  return {
    document_id: id,
    job_id: `job-${id}`,
    last_event_id: `evt-${id}`,
    title: id,
    content: 'contenido sintetico',
    correspondent: 'Corresponsal Generico',
    document_type: 'otro',
    tags: [],
    language: 'es',
    page_count: 1,
    result_ref: `outputs/${id}/archive.pdf`,
    created_at: '2026-01-15T00:00:00Z',
    indexed_at: '2026-11-20T00:00:00Z',
    ...overrides,
  };
}

const reports: SearchDocumentRecord[] = Array.from({ length: 12 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');

  return makeDocument(`doc-informe-${n}`, {
    title: `Informe mensual ${n}`,
    content: `informe mensual de gastos numero ${n}`,
    document_type: 'informe',
    created_at: `2026-02-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    permissions: { owner_user_id: 7, viewer_user_ids: [7] },
  });
});

const fixtures: SearchDocumentRecord[] = [
  makeDocument('doc-arriendo', {
    title: 'Contrato de arrendamiento de oficina',
    content:
      'El contrato de arrendamiento establece el canon mensual y la duracion del alquiler',
    correspondent: 'Inmobiliaria Andina',
    document_type: 'contrato',
    tags: ['legal'],
    created_at: '2026-03-01T00:00:00Z',
    permissions: { owner_user_id: 7, viewer_user_ids: [7], viewer_group_ids: [] },
  }),
  makeDocument('doc-servicios', {
    title: 'Contrato de servicios de mantenimiento',
    content: 'Este contrato regula los servicios de mantenimiento preventivo',
    correspondent: 'Mantenimientos del Sur',
    document_type: 'contrato',
    tags: ['legal', 'mantenimiento'],
    created_at: '2026-06-01T00:00:00Z',
    permissions: {
      owner_user_id: 12,
      viewer_user_ids: [12],
      viewer_group_ids: [3],
    },
  }),
  makeDocument('doc-marco', {
    title: 'Contrato marco sin permisos',
    content: 'Contrato marco cuyo bloque de permisos no fue declarado',
    correspondent: 'Proveedor Global',
    document_type: 'contrato',
    created_at: '2026-04-10T00:00:00Z',
  }),
  makeDocument('doc-poliza', {
    title: 'Poliza de seguro medico',
    content: 'Poliza colectiva de seguro medico para empleados',
    correspondent: 'Seguros Sur',
    document_type: 'poliza',
    created_at: '2026-05-05T00:00:00Z',
    permissions: { owner_user_id: 12, viewer_user_ids: [12] },
  }),
  ...reports,
];

interface TestIdentity {
  sub: string;
  userId?: number;
  groups?: string[];
  scope?: string;
}

// userId 7 + grupo 3: duenio de arriendo e informes, miembro del grupo de servicios.
const ALICE: TestIdentity = { sub: 'alice', userId: 7, groups: ['3'] };
// userId 12: duenio de servicios y poliza.
const BOB: TestIdentity = { sub: 'bob', userId: 12, groups: [] };
// userId 99 + grupo 5: sin permisos sobre ningun documento.
const CAROL: TestIdentity = { sub: 'carol', userId: 99, groups: ['5'] };
// Token de servicio (client credentials): sin userId ni grupos numericos.
const SERVICE: TestIdentity = { sub: 'service-account-search' };

describeIfEs('Search API e2e con Elasticsearch real (opt-in)', () => {
  jest.setTimeout(60_000);

  let privateKey: KeyLike;
  let jwksJson: string;
  let restricted: INestApplication;
  let open: INestApplication;

  async function sign(identity: TestIdentity): Promise<string> {
    const claims: Record<string, unknown> = {
      scope: identity.scope ?? 'search',
    };

    if (identity.userId !== undefined) claims.user_id = identity.userId;
    if (identity.groups !== undefined) claims.groups = identity.groups;

    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .setSubject(identity.sub)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  async function bearer(identity: TestIdentity): Promise<string> {
    return `Bearer ${await sign(identity)}`;
  }

  async function buildApp(
    visibility: 'restricted' | 'open',
  ): Promise<INestApplication> {
    process.env.ELASTICSEARCH_NODE = esNode;
    process.env.SEARCH_INDEX_NAME = indexName;
    process.env.JWT_ISSUER = ISSUER;
    process.env.JWT_AUDIENCE = AUDIENCE;
    process.env.JWT_JWKS_JSON = jwksJson;
    process.env.SEARCH_DEFAULT_VISIBILITY = visibility;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication();

    await app.init();

    return app;
  }

  async function search(
    app: INestApplication,
    identity: TestIdentity,
    query: Record<string, string | number>,
  ): Promise<SearchResponseDto> {
    const res = await request(app.getHttpServer())
      .get('/v1/search')
      .set('Authorization', await bearer(identity))
      .query(query)
      .expect(200);

    return res.body as SearchResponseDto;
  }

  async function suggest(
    app: INestApplication,
    identity: TestIdentity,
    prefix: string,
  ): Promise<SuggestResponseDto> {
    const res = await request(app.getHttpServer())
      .get('/v1/suggest')
      .set('Authorization', await bearer(identity))
      .query({ prefix, limit: 20 })
      .expect(200);

    return res.body as SuggestResponseDto;
  }

  const ids = (body: SearchResponseDto): string[] =>
    body.items.map((item) => item.document_id).sort();

  const suggestedIds = (body: SuggestResponseDto): string[] =>
    [...new Set(body.suggestions.map((item) => item.document_id))].sort();

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { modulusLength: 2048 });

    privateKey = pair.privateKey;
    jwksJson = JSON.stringify({
      keys: [
        { ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' },
      ],
    });

    const seeder = new ElasticsearchSearchAdapter(esNode as string, indexName);

    await seeder.ensureIndex();
    for (const document of fixtures) {
      await seeder.upsert(document, true);
    }

    restricted = await buildApp('restricted');
    open = await buildApp('open');
  });

  afterAll(async () => {
    await restricted?.close();
    await open?.close();
    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' });
  });

  describe('GET /v1/search', () => {
    it('devuelve el contrato completo con highlights en espanol', async () => {
      // "contratos" (plural) debe empatar con "contrato" por el analizador espanol.
      const body = await search(restricted, ALICE, { q: 'contratos' });

      expect(body.engine).toBe('elasticsearch');
      expect(body.mode).toBe('fulltext');
      expect(body.page).toBe(1);
      expect(body.page_size).toBe(10);
      expect(typeof body.took_ms).toBe('number');
      expect(body.total).toBeGreaterThan(0);
      expect(body.items[0]).toEqual(
        expect.objectContaining({
          document_id: expect.any(String),
          title: expect.any(String),
          score: expect.any(Number),
          highlights: expect.any(Array),
        }),
      );
      expect(
        body.items.some((item) =>
          item.highlights.some((fragment) => fragment.includes('<mark>')),
        ),
      ).toBe(true);
    });

    it('pagina sin repetir documentos entre paginas', async () => {
      const page1 = await search(restricted, ALICE, {
        q: 'informe',
        page: 1,
        page_size: 5,
      });
      const page2 = await search(restricted, ALICE, {
        q: 'informe',
        page: 2,
        page_size: 5,
      });
      const page3 = await search(restricted, ALICE, {
        q: 'informe',
        page: 3,
        page_size: 5,
      });

      expect(page1.total).toBe(12);
      expect(page1.items).toHaveLength(5);
      expect(page2.items).toHaveLength(5);
      expect(page3.items).toHaveLength(2);

      const all = [...page1.items, ...page2.items, ...page3.items].map(
        (item) => item.document_id,
      );

      expect(new Set(all).size).toBe(12);
    });

    it('aplica filtros facetados', async () => {
      const byTag = await search(restricted, ALICE, {
        q: 'contrato',
        document_type: 'contrato',
        tag: 'mantenimiento',
      });
      const byCorrespondent = await search(restricted, ALICE, {
        q: 'contrato',
        correspondent: 'Inmobiliaria Andina',
      });
      const byDate = await search(restricted, ALICE, {
        q: 'contrato',
        date_from: '2026-05-01T00:00:00Z',
      });
      const byRange = await search(restricted, ALICE, {
        q: 'contrato',
        date_from: '2026-02-01T00:00:00Z',
        date_to: '2026-03-31T23:59:59Z',
      });

      expect(ids(byTag)).toEqual(['doc-servicios']);
      expect(ids(byCorrespondent)).toEqual(['doc-arriendo']);
      expect(ids(byDate)).toEqual(['doc-servicios']);
      expect(ids(byRange)).toEqual(['doc-arriendo']);
    });

    it('responde 400 ante parametros invalidos y 501 en modo semantico', async () => {
      const auth = await bearer(ALICE);

      await request(restricted.getHttpServer())
        .get('/v1/search')
        .set('Authorization', auth)
        .query({ q: 'contrato', page_size: 51 })
        .expect(400);
      await request(restricted.getHttpServer())
        .get('/v1/search')
        .set('Authorization', auth)
        .query({ q: 'contrato', mode: 'semantic' })
        .expect(501);
    });
  });

  describe('permisos: dos usuarios, mismo indice, resultados distintos', () => {
    it('search restringe por usuario y grupo (politica restricted)', async () => {
      const alice = await search(restricted, ALICE, { q: 'contrato' });
      const bob = await search(restricted, BOB, { q: 'contrato' });
      const carol = await search(restricted, CAROL, { q: 'contrato' });

      // Alice: duenia de arriendo y miembro del grupo 3 de servicios.
      expect(ids(alice)).toEqual(['doc-arriendo', 'doc-servicios']);
      // Bob: solo su propio contrato de servicios.
      expect(ids(bob)).toEqual(['doc-servicios']);
      // Carol: sin acceso, y el documento sin permisos NO se filtra.
      expect(ids(carol)).toEqual([]);
      expect(carol.total).toBe(0);
      expect(ids(alice)).not.toEqual(ids(bob));
    });

    it('un token de servicio sin userId ni grupos no ve nada en restricted', async () => {
      const body = await search(restricted, SERVICE, { q: 'contrato' });

      expect(body.total).toBe(0);
      expect(body.items).toEqual([]);
    });

    it('suggest respeta los mismos permisos', async () => {
      const alice = await suggest(restricted, ALICE, 'contr');
      const bob = await suggest(restricted, BOB, 'contr');
      const carol = await suggest(restricted, CAROL, 'contr');
      const aliceHealth = await suggest(restricted, ALICE, 'poli');
      const bobHealth = await suggest(restricted, BOB, 'poli');
      const service = await suggest(restricted, SERVICE, 'contr');

      expect(suggestedIds(alice)).toEqual(['doc-arriendo', 'doc-servicios']);
      expect(suggestedIds(bob)).toEqual(['doc-servicios']);
      expect(suggestedIds(carol)).toEqual([]);
      expect(suggestedIds(aliceHealth)).toEqual([]);
      expect(suggestedIds(bobHealth)).toEqual(['doc-poliza']);
      expect(service.suggestions).toEqual([]);
    });

    it('con la politica open los documentos sin permisos son visibles', async () => {
      const alice = await search(open, ALICE, { q: 'contrato' });
      const bob = await search(open, BOB, { q: 'contrato' });
      const carol = await search(open, CAROL, { q: 'contrato' });
      const carolSuggest = await suggest(open, CAROL, 'contr');

      expect(ids(alice)).toEqual([
        'doc-arriendo',
        'doc-marco',
        'doc-servicios',
      ]);
      expect(ids(bob)).toEqual(['doc-marco', 'doc-servicios']);
      expect(ids(carol)).toEqual(['doc-marco']);
      expect(suggestedIds(carolSuggest)).toEqual(['doc-marco']);
    });
  });

  describe('autenticacion', () => {
    it('responde 401 sin token', async () => {
      const res = await request(restricted.getHttpServer())
        .get('/v1/search')
        .query({ q: 'contrato' })
        .expect(401);

      expect(res.body).toEqual({
        error_code: 'UNAUTHORIZED',
        message: expect.any(String),
      });
      expect(res.headers['www-authenticate']).toBe('Bearer');
    });

    it('responde 401 INSUFFICIENT_SCOPE con scope distinto de search', async () => {
      const token = await sign({ ...ALICE, scope: 'ocr' });
      const res = await request(restricted.getHttpServer())
        .get('/v1/suggest')
        .set('Authorization', `Bearer ${token}`)
        .query({ prefix: 'contr' })
        .expect(401);

      expect((res.body as { error_code: string }).error_code).toBe(
        'INSUFFICIENT_SCOPE',
      );
    });

    it('responde 401 INVALID_TOKEN con un token firmado por otra clave', async () => {
      const other = await generateKeyPair('RS256', { modulusLength: 2048 });
      const forged = await new SignJWT({ scope: 'search', user_id: 7 })
        .setProtectedHeader({ alg: 'RS256', kid: KID })
        .setSubject('mallory')
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setExpirationTime('10m')
        .sign(other.privateKey);
      const res = await request(restricted.getHttpServer())
        .get('/v1/search')
        .set('Authorization', `Bearer ${forged}`)
        .query({ q: 'contrato' })
        .expect(401);

      expect((res.body as { error_code: string }).error_code).toBe(
        'INVALID_TOKEN',
      );
    });

    it('mantiene publico /v1/health', async () => {
      await request(restricted.getHttpServer()).get('/v1/health').expect(200);
    });
  });
});
