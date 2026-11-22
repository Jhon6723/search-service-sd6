/**
 * Búsqueda semántica e híbrida con embeddings reales (opt-in, fuera de
 * jest):
 *
 *   npm run build
 *   RUN_SEMANTIC_E2E=1 ELASTICSEARCH_NODE=http://localhost:9200 npm run test:semantic
 *
 * Verifica el criterio de aceptación del ADR-0016: una consulta por
 * significado en español, sin coincidencia léxica exacta, recupera el
 * documento correcto. Corre con node plano (no jest) a propósito: el
 * sandbox vm de jest cruza realms de Float32Array con el addon nativo de
 * onnxruntime y rompe la inferencia ("A float32 tensor's data must be
 * type of Float32Array"); fuera del sandbox funciona igual que en
 * producción.
 *
 * En la primera corrida descarga multilingual-e5-small (~470 MB) a la
 * caché de Transformers.js dentro de node_modules; las siguientes usan la
 * caché. Requiere el dist al día (`npm run build`).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { AppModule } from '../dist/app.module.js';

const require = createRequire(import.meta.url);
const request = require('supertest');

const E5_EMBEDDING_DIMS = 384;
const runE2E = process.env.RUN_SEMANTIC_E2E === '1';
const esNode = process.env.ELASTICSEARCH_NODE;
const ISSUER = 'http://keycloak.e2e/realms/paperless-ocr';
const AUDIENCE = 'search-api';
const KID = 'e2e-semantic-key';
const indexName = `paperless_documents_semantic_${process.pid}_${Date.now()}`;

/**
 * Temas con vocabulario disjunto de la consulta de control: ninguno
 * comparte las palabras "impago"/"alquiler".
 */
const fixtures = [
  {
    documentId: 'doc-sem-inquilino',
    title: 'Requerimiento de pago al inquilino',
    text: 'El inquilino del local comercial dejo de pagar el canon mensual desde hace tres periodos y se le requiere el pago de la suma adeudada.',
    theme: 'alquiler',
  },
  {
    documentId: 'doc-sem-arrendatario',
    title: 'Acta de entrega del apartamento',
    text: 'El arrendatario abandono el apartamento sin liquidar las facturas pendientes de servicios publicos ni el canon del ultimo trimestre.',
    theme: 'alquiler',
  },
  {
    documentId: 'doc-sem-receta',
    title: 'Receta médica',
    text: 'Indicaciones de medicamentos para el tratamiento de la gripe y reposo domiciliario durante siete dias.',
    theme: 'salud',
  },
  {
    documentId: 'doc-sem-contenedor',
    title: 'Manifiesto de carga',
    text: 'Relacion de mercancia del contenedor con destino al puerto y la documentacion aduanera correspondiente al embarque.',
    theme: 'comercio-exterior',
  },
];

async function main() {
  if (!runE2E || !esNode) {
    console.log('SKIP: requiere RUN_SEMANTIC_E2E=1 y ELASTICSEARCH_NODE');
    return;
  }

  const pair = await generateKeyPair('RS256', { modulusLength: 2048 });
  const jwksJson = JSON.stringify({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }],
  });

  process.env.ELASTICSEARCH_NODE = esNode;
  process.env.SEARCH_INDEX_NAME = indexName;
  process.env.JWT_ISSUER = ISSUER;
  process.env.JWT_AUDIENCE = AUDIENCE;
  process.env.JWT_JWKS_JSON = jwksJson;
  process.env.SEARCH_SEMANTIC_ENABLED = 'true';

  async function bearer(scope, extraClaims = {}) {
    const token = await new SignJWT({ scope, ...extraClaims })
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .setSubject('e2e-semantic')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('30m')
      .sign(pair.privateKey);

    return `Bearer ${token}`;
  }

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();

  const cleanup = async () => {
    await app.close().catch(() => undefined);
    await fetch(`${esNode}/${indexName}`, { method: 'DELETE' }).catch(() => undefined);
    await fetch(`${esNode}/${indexName}_processed_events`, { method: 'DELETE' }).catch(
      () => undefined,
    );
  };

  try {
    console.log('1/4 Indexando documentos con embeddings reales (e5-small, CPU)...');
    for (const fixture of fixtures) {
      const res = await request(app.getHttpServer())
        .post('/v1/events/ocr-completed')
        .set('Authorization', await bearer('search:admin'))
        .send({
          event_id: `evt-sem-${fixture.documentId}`,
          occurred_at: '2026-11-20T10:00:00.000Z',
          job_id: `job-sem-${fixture.documentId}`,
          external_reference: fixture.documentId,
          correlation_id: `corr-sem-${fixture.documentId}`,
          text: fixture.text,
          language: 'spa',
          page_count: 1,
          result_ref: `outputs/${fixture.documentId}/archive.pdf`,
          metadata: {
            title: fixture.title,
            document_type: 'informe',
            permissions: { owner_user_id: 7, viewer_user_ids: [7] },
          },
        });
      assert.equal(res.status, 202, `siembra de ${fixture.documentId}: ${JSON.stringify(res.body)}`);
    }

    const docRes = await fetch(
      `${esNode}/${indexName}/_doc/${encodeURIComponent('doc-sem-inquilino')}`,
    );
    const docBody = await docRes.json();
    assert.equal(docBody._source.embedding.length, E5_EMBEDDING_DIMS, 'vector 384 dims');
    const norm = Math.sqrt(docBody._source.embedding.reduce((acc, v) => acc + v * v, 0));
    assert.ok(Math.abs(norm - 1) < 0.001, `vector normalizado (norma=${norm})`);
    console.log('   OK: vector 384 dims normalizado calculado por el modelo local');

    async function search(mode, q) {
      const res = await request(app.getHttpServer())
        .get('/v1/search')
        .query({ q, mode })
        .set('Authorization', await bearer('search', { user_id: 7 }));
      assert.equal(res.status, 200, `GET /v1/search mode=${mode}: ${JSON.stringify(res.body)}`);
      return res.body;
    }

    console.log('2/4 Control fulltext: consulta sin coincidencia léxica...');
    const control = await search('fulltext', 'impago del alquiler');
    assert.equal(control.total, 0, 'fulltext no recupera nada sin coincidencia léxica');
    console.log('   OK: total=0 (sin coincidencia léxica exacta)');

    console.log('3/4 Semantic: consulta por significado en español...');
    const semantic = await search('semantic', 'persona que no pagó el alquiler de su vivienda');
    const semanticIds = semantic.items.map((item) => item.document_id);
    const semanticThemes = semantic.items.map(
      (item) => fixtures.find((fixture) => fixture.documentId === item.document_id)?.theme,
    );
    assert.ok(semantic.total >= 2, `semantic recupera al menos 2 (total=${semantic.total})`);
    assert.equal(semanticThemes[0], 'alquiler', `el primer resultado es del tema (themes=${semanticThemes})`);
    assert.ok(
      semanticIds.includes('doc-sem-inquilino'),
      `semantic incluye doc-sem-inquilino (ids=${semanticIds})`,
    );
    assert.ok(
      semanticIds.indexOf('doc-sem-receta') > semanticIds.indexOf('doc-sem-inquilino'),
      `los distractores rankean por debajo (ids=${semanticIds})`,
    );
    console.log(`   OK: ranking por similitud real -> ${semanticIds.join(', ')}`);

    console.log('4/4 Hybrid: combinación léxica + vectorial...');
    const hybrid = await search('hybrid', 'canon del arrendamiento');
    const hybridIds = hybrid.items.map((item) => item.document_id);
    assert.ok(hybrid.total >= 2, `hybrid recupera al menos 2 (total=${hybrid.total})`);
    assert.match(hybridIds[0], /doc-sem-inquilino|doc-sem-arrendatario/);
    console.log(`   OK: hybrid -> ${hybridIds.join(', ')}`);

    console.log('\nSEMANTIC E2E: PASS');
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  console.error('SEMANTIC E2E: FAIL');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
