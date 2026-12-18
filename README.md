# search-service

Microservicio de Búsqueda del capstone (Fase 2, ADR-0010): extrae el subsistema de búsqueda del monolito Paperless-ngx hacia un servicio propio sobre Elasticsearch, alimentado por eventos OcrCompleted publicados en RabbitMQ por el Worker OCR.

## Arquitectura

Arquitectura limpia de cuatro capas, homóloga a ocr-service (precedente ADR-0007: codebase propio, sin imports hacia otros servicios):

- domain: tipos del contrato (OcrCompletedEvent con bloque metadata/permissions del ADR-0015, SearchDocumentRecord, DTOs de consulta), puertos (SearchIndexStore, EmbeddingProvider) y mappers.
- application: casos de uso de consulta (SearchDocumentsUseCase, SuggestDocumentsUseCase) y de indexación (ProcessOcrCompletedUseCase).
- infrastructure: adaptador Elasticsearch detrás de los puertos SearchIndexStore y SearchQueryStore (upsert por document_id, ensureIndex, búsqueda, sugerencias, ping de readiness), verificador JWT con jose (JoseTokenVerifier), proveedor de embeddings locales sobre ONNX y Transformers.js con multilingual-e5-small (TransformersEmbeddingProvider, ADR-0016), adaptador sintético para pruebas unitarias y métricas/trazas OpenTelemetry y Prometheus.
- presentation: controlador HTTP GET /v1/search y GET /v1/suggest, SearchJwtGuard, filtro de excepciones con cuerpo de error uniforme y validación de parámetros.
- shared: configuración por entorno con validación fail-closed, health y logging JSON con correlation_id.

Tres entrypoints:

- API de consulta: src/main.ts levanta el HTTP de NestJS con la API de búsqueda protegida por JWT.
- Indexador: src/indexer/main.ts levanta un application context con el consumidor AMQP de la cola search.indexing.
- Administración: src/admin/main.ts ejecuta comandos operativos one-off (list-dlq/redrive-dlq) vía `npm run admin --`, homólogo a ocr-service.

## Contrato OcrCompleted

El indexador consume `OcrCompleted` desde el exchange `ocr.events` (routing key `ocr.completed.v1`, `type=OcrCompleted`, header `x-schema-version=1`) con el cuerpo plano enriquecido que define el ADR-0015:

| Campo | Obligatorio | Validación |
| --- | --- | --- |
| `job_id` | sí | string no vacío |
| `external_reference` | sí | string no vacío |
| `correlation_id` | sí | string no vacío |
| `language` | sí | string no vacío |
| `page_count` | sí | entero >= 0 |
| `result_ref` | sí | string no vacío |
| `text` | sí | string (puede ser vacío) |
| `created_at` | no | string no vacío |
| `metadata` | no | validación best-effort de title, correspondent, document_type, tags y permissions |
| `artifact_ref` | no | aceptado por compatibilidad, se ignora |
| `options` | no | aceptado por compatibilidad, se ignora |

El consumidor adapta ese cuerpo a la representación interna `OcrCompletedEvent`: `event_id` se deriva de la propiedad AMQP `messageId` (obligatoria) y `occurred_at` de la propiedad AMQP `timestamp` (segundos desde epoch, según AMQP 0-9-1) convertida a ISO 8601; si el timestamp falta, se usa la hora de recepción. `event_type` se fija a `OcrCompleted` y `payload` agrupa los campos indexables. Un cuerpo que no cumpla el contrato (por ejemplo, el plano anterior de solo cinco campos) se rechaza como poison y termina en `search.indexing.dlq` sin reintentos.

## Variables de entorno (12FA, fail-closed)

Ver .env.example. Si falta una variable requerida el proceso no arranca.

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| ELASTICSEARCH_NODE | sí | URL del nodo de Elasticsearch |
| JWT_ISSUER | sí | issuer esperado del realm paperless-ocr |
| JWT_AUDIENCE | sí | audience esperada (search-api) |
| JWKS_URI | sí, salvo que se defina JWT_JWKS_JSON | endpoint certs del realm |
| JWT_JWKS_JSON | no | JWKS inline para CI/local; tiene prioridad sobre JWKS_URI |
| JWKS_COOLDOWN_MS | no | cooldown entre refetch del JWKS remoto (30000) |
| JWKS_CACHE_MAX_AGE_MS | no | vigencia del caché del JWKS (600000) |
| SEARCH_DEFAULT_VISIBILITY | no | restricted (defecto) u open; ver Permisos |
| SEARCH_SEMANTIC_ENABLED | no | false (defecto): activa embeddings reales y mode=semantic/hybrid (ADR-0016) |
| SEARCH_EMBEDDING_MODEL | no | intfloat/multilingual-e5-small (defecto); cambiarlo exige reindex |
| SEARCH_EMBEDDING_CACHE_DIR | no | directorio de caché del modelo; en el compose apunta al volumen hf-cache |
| SEARCH_INDEX_NAME | no | índice de documentos (paperless_documents_v2) |
| PORT | no | puerto HTTP (3000) |
| SERVICE_NAME | no | nombre en los logs |
| RABBITMQ_URL | solo indexador | conexión al broker |
| SEARCH_INDEXING_MAX_ATTEMPTS | no | intentos por OcrCompleted (4) |

## API de consulta

GET /v1/search: búsqueda full-text BM25 con analizador español y fuzziness AUTO. Parámetros: q, mode (fulltext, semantic o hybrid; los dos últimos exigen SEARCH_SEMANTIC_ENABLED=true, ver más abajo), document_type, correspondent, tag, date_from, date_to (ISO 8601), page y page_size (máximo 50). Responde total, page, page_size, took_ms e items con score y highlights con marcas mark.

GET /v1/suggest: autocompletado por prefijo (mínimo 2 caracteres, limit máximo 20) sobre el campo completion title_suggest.

### API administrativa (scope search:admin)

Los endpoints operativos exigen el scope `search:admin`, distinto del scope `search` de consulta: se habilitan con un client de servicio en el realm de Keycloak (12FA, sin modo que lo omita) y nunca con un token de usuario final.

- `POST /v1/events/ocr-completed`: espejo HTTP del contrato (openapi-search-v1.yaml). Ejecuta la misma proyección idempotente que el consumidor AMQP sobre el cuerpo plano ADR-0015. `event_id` es obligatorio y actúa como clave de idempotencia (equivalente al messageId AMQP): una re-entrega con el mismo `event_id` responde 202 `DUPLICATE` sin reindexar. `occurred_at` es opcional (defecto: hora de recepción). Responde 202 `{status: INDEXED|DUPLICATE, document_id, event_id}`.
- `GET /v1/admin/indexed-documents?date_from&date_to`: IDs indexados en un rango de `created_at` (tope operativo de 10 000 por respuesta; `truncated: true` indica que hay que acotar la ventana). Sin filtro de permisos: es estado operativo del índice, no contenido documental.

### Búsqueda semántica e híbrida (ADR-0016)

Con `SEARCH_SEMANTIC_ENABLED=true` el servicio instancia el `EmbeddingProvider` real (`TransformersEmbeddingProvider`): Transformers.js (runtime ONNX en Node.js) carga `multilingual-e5-small` (384 dimensiones) en CPU del proceso, sin servicios adicionales. El modelo se descarga una vez (~470 MB con fp32); `SEARCH_EMBEDDING_CACHE_DIR` fija dónde se cachea (en el compose, el volumen `hf-cache`; la imagen crea el directorio con propiedad `node` para que el volumen herede los permisos). Sin la variable, Transformers.js v4 cachea dentro de `node_modules`, que no sobrevive a un `npm ci`. La carga es perezosa: el primer embed paga el arranque del runtime.

- **Indexación:** el indexador (y el espejo HTTP) enriquecen cada documento con el embedding de su texto combinado (título + contenido OCR + metadatos) antes del upsert; el vector vive en el campo `embedding` del mapping (dense_vector, 384 dims, cosine).
- **Consulta:** `mode=semantic` ejecuta knn sobre el vector de la query; `mode=hybrid` combina en la misma petición el query BM25 (multi_match con fuzziness) y el knn con boost 0.6, como validó la PoC. El embedding de la query se calcula con el mismo modelo.
- **Prefijos E5:** la familia E5 es asimétrica, así que el proveedor prefija los textos con `query: ` (consultas) o `passage: ` (documentos) según el model card de Hugging Face.
- **Dimensionalidad congelada:** el mapping fija 384 dims al crear el índice; cambiar de modelo exige índice nuevo y reindex vía backfill (ver la sección de reconciliación).
- **Sin activar:** el comportamiento es el histórico — los documentos se indexan sin vector y `mode=semantic/hybrid` responden 501 `NOT_IMPLEMENTED`.

Errores con cuerpo uniforme de error_code y message, sin trazas internas:

| Estado | error_code | Cuándo |
| --- | --- | --- |
| 400 | INVALID_* / BAD_REQUEST | parámetros inválidos |
| 400 | INVALID_EVENT | cuerpo del evento OcrCompleted inválido en el espejo HTTP |
| 401 | UNAUTHORIZED | sin header Authorization o esquema distinto de Bearer |
| 401 | INVALID_TOKEN | firma, expiración, issuer, audience o algoritmo inválidos |
| 401 | INSUFFICIENT_SCOPE | token válido sin el scope requerido (search o search:admin) |
| 409 | EVENT_IN_PROGRESS | el event_id del espejo HTTP tiene un claim de procesamiento vigente |
| 501 | NOT_IMPLEMENTED | modo semantic/hybrid sin SEARCH_SEMANTIC_ENABLED, u engine distinto de elasticsearch |
| 503 | SERVICE_UNAVAILABLE | Elasticsearch no responde |
| 503 | AUTH_UNAVAILABLE | no se pudo obtener el JWKS (fail-closed) |

Todos los 401 incluyen el header WWW-Authenticate: Bearer. Las rutas /v1/health y /v1/health/ready son públicas.

## Autenticación

SearchJwtGuard valida el token Bearer con jose: algoritmo RS256 únicamente, firma contra el JWKS, issuer, audience, expiración (tolerancia de reloj de 30 segundos) y el scope search. No existe ningún modo que omita la verificación.

- Producción: JWKS_URI apunta al endpoint certs del realm paperless-ocr. jose cachea las claves y refresca ante un kid desconocido, respetando el cooldown.
- CI y desarrollo local: JWT_JWKS_JSON con un JWKS inline. Solo para CI/local; la firma y los claims se validan igual. Las pruebas generan un par RSA en memoria, no hay claves privadas en el repositorio.
- Un JWKS inalcanzable o roto produce 503 AUTH_UNAVAILABLE, nunca un acceso permitido.

## Permisos (ADR-0015)

Cada documento indexado lleva el bloque permissions con owner_user_id, viewer_user_ids y viewer_group_ids. Search y suggest restringen los resultados a lo que la identidad del token puede leer:

- owner_user_id y viewer_user_ids se comparan con el claim numérico del usuario (user_id, paperless_user_id o userId). El sub de Keycloak es un UUID y no se usa para permisos.
- viewer_group_ids se compara con los valores del claim groups que sean estrictamente numéricos. Los demás (nombres o paths) se ignoran.
- Los roles del realm no otorgan acceso a documentos (sin bypass de administrador).
- Sin claim de usuario ni grupos numéricos solo pueden verse, si la política es open, los documentos sin permisos.

Política para documentos sin permisos declarados (bloque ausente, vacío o sin campos útiles), configurable con SEARCH_DEFAULT_VISIBILITY:

- restricted (defecto): nadie los ve. Es fail-closed porque el bloque es best-effort en el contrato y su ausencia puede deberse a un fallo del plugin.
- open: los ve cualquier identidad autenticada con scope search. Expone todo documento sin permisos; usarlo solo en entornos de demostración.

La política se resuelve al consultar, no al indexar, por lo que cambiarla no exige reindexar.

Para el autocompletado, el completion suggester no admite filtros, por lo que title_suggest usa un único contexto de categoría llamado access con valores user:id, group:id y unscoped, que se escriben en el upsert y se consultan según la identidad.

Requisito para el realm: los tokens de usuario deben incluir el id numérico del usuario de Paperless-ngx y los ids numéricos de sus grupos en el claim groups, mediante protocol mappers. Un token de servicio por client credentials no trae identidad de usuario, por lo que con la política restricted no ve ningún documento. Este mapeo queda acoplado a la decisión de validación en el borde (Kong) descrita en el ADR-0015.

## Migración a paperless_documents_v2

El cambio del mapping de title_suggest (contexto access) no se puede aplicar sobre un índice existente, por lo que el servicio usa un índice nuevo, paperless_documents_v2, que se crea solo al arrancar.

- El índice v2 empieza vacío. Los documentos se reindexan reprocesando los eventos OcrCompleted (reproducción desde el broker o reprocesamiento de los documentos).
- Una copia directa con la API _reindex no sirve tal cual, porque el campo title_suggest de v1 no trae el contexto access.
- Una vez verificado v2, el índice v1 y su índice de eventos procesados se pueden eliminar manualmente.
- Todos los entrypoints deben apuntar al mismo SEARCH_INDEX_NAME.

## Reconciliación y reindexación (plan 6.3)

El índice es una vista materializada (soft state, BASE): cualquier divergencia frente a los trabajos SUCCEEDED registrados en `outbox_message` de ocr-service (fuente de verdad) se corrige reproduciendo eventos, nunca escribiendo el índice a mano. Vía decidida y documentada: **espejo HTTP + script de re-emisión en ocr-service** (la alternativa de consumidor dedicado se descarta: duplicaría infraestructura AMQP, mientras el espejo ya está en el contrato, reutiliza la validación y el pipeline del consumidor y es verificable de punta a punta).

Los tres mecanismos del plan (poc-busqueda-cap-evaluacion.md 6.3):

1. **Reentrega automática ante caídas transitorias**: los eventos quedan persistidos en la quorum queue `search.indexing`; al recuperarse, el consumidor procesa la cola acumulada. No requiere acción operativa.
2. **Reproceso de la DLQ**: `list-dlq` / `redrive-dlq` (abajo).
3. **Backfill y reconciliación por ventana temporal**: `reemit-search-events` / `reconcile-search` en ocr-service (documentados en el README de ocr-service).

### Backfill / reconstrucción desde cero

1. Borrar **ambos** índices (si el índice de eventos procesados sobrevive, el backfill se omite como `DUPLICATE` y el índice queda vacío):

   ```
   curl -X DELETE $ELASTICSEARCH_NODE/$SEARCH_INDEX_NAME
   curl -X DELETE $ELASTICSEARCH_NODE/${SEARCH_INDEX_NAME}_processed_events
   ```

   El índice se recrea solo en el siguiente `ensureIndex` (boot o readiness).

2. Reemitir desde ocr-service (reconstruye el cuerpo ADR-0015 desde `ocr_job` y reutiliza el `event_id` del outbox):

   ```
   npm run admin -- reemit-search-events            # completo
   npm run admin -- reemit-search-events --date-from 2026-11-01T00:00:00.000Z --date-to 2026-11-21T00:00:00.000Z
   ```

3. Verificar convergencia: el resumen del script (`scanned`, `indexed`, `duplicates`, `failed`, `skipped`) y el conteo del índice (`GET /v1/admin/indexed-documents` o `_count`) deben coincidir con los SUCCEEDED de la ventana.

### Reconciliación por ventana temporal

```
npm run admin -- reconcile-search --date-from <ISO> --date-to <ISO>   # re-emite los faltantes
npm run admin -- reconcile-search --date-from <ISO> --dry-run         # solo reporta
```

Compara los `external_reference` SUCCEEDED de la ventana contra `GET /v1/admin/indexed-documents` y re-emite solo los faltantes por el espejo HTTP. Es idempotente y apto para programarse como job periódico (por ejemplo cada hora sobre las últimas 24 h). El script aborta si la ventana indexada llega truncada al tope operativo.

### Reproceso de la DLQ de indexación

Homólogo a los comandos admin de ocr-service (12FA Factor XII, proceso one-off):

```
npm run admin -- list-dlq [--limit N]     # inspecciona search.indexing.dlq sin consumirla
# ... corregir la causa raíz (logs del indexador; los mensajes conservan job_id) ...
npm run admin -- redrive-dlq [--limit N]  # reencola hacia search.indexing.retry.queue
```

`redrive-dlq` publica en la cola de retry inicial con `x-attempt: 1`: tras el TTL de 5 s el mensaje reingresa a `search.indexing` con el presupuesto completo de reintentos. Si el fallo era permanente y la causa no se corrigió, el mensaje regresa a la DLQ sin pérdida.

## Comandos

```
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run start:api       # API en PORT (GET /v1/health, GET /v1/health/ready)
npm run start:indexer   # indexador AMQP (cola search.indexing)
npm run admin -- <cmd>  # comandos operativos (list-dlq, redrive-dlq)
```

## Entorno local con Docker Compose

```
docker compose up -d elasticsearch   # Elasticsearch 8.15.0 single-node
docker compose up -d                 # motor + API
```

Al arrancar, cualquier entrypoint intenta ensureIndex (OnModuleInit de SearchModule) y crea el índice paperless_documents_v2 de forma idempotente con los mappings de la PoC: analizador español, completion, dense_vector de 384 dims (ADR-0016) y el bloque permissions del ADR-0015. Si Elasticsearch aún no responde en el boot, el proceso sigue vivo y la sonda GET /v1/health/ready reintenta el provisionamiento en cada llamada: reporta 503 mientras el clúster esté caído o en rojo y crea el índice en cuanto llega.

## Pruebas

Las pruebas unitarias y de API con dependencias simuladas corren sin servicios externos:

```
npm test
```

Las suites contra servicios reales son opt-in y se omiten si faltan las variables.

Búsqueda semántica e híbrida con embeddings reales (ADR-0016). Verifica que una consulta por significado en español, sin coincidencia léxica exacta, recupere el documento correcto. Corre con node plano —fuera del sandbox de jest, que cruza realms de `Float32Array` con el runtime ONNX— contra el `dist` compilado y descarga el modelo en la primera corrida:

```
npm run build
docker compose up -d elasticsearch
RUN_SEMANTIC_E2E=1 ELASTICSEARCH_NODE=http://localhost:9200 npm run test:semantic
```

Elasticsearch real (índice, e2e HTTP con permisos, filtros, paginación, highlights y suggest). Usan un índice propio por ejecución, documentos sintéticos y un JWKS generado en memoria; no requieren Keycloak:

```
docker compose up -d elasticsearch
ELASTICSEARCH_NODE=http://localhost:9200 npm test
```

Keycloak y Elasticsearch reales (token por client credentials del cliente con scope search, validado contra el JWKS del realm paperless-ocr). El secreto nunca se guarda en el repositorio:

```
RUN_SEARCH_KEYCLOAK_IT=1 \
ELASTICSEARCH_NODE=http://localhost:9200 \
KEYCLOAK_TOKEN_URL=http://localhost:8081/realms/paperless-ocr/protocol/openid-connect/token \
KEYCLOAK_CLIENT_ID=<cliente con scope search> \
KEYCLOAK_CLIENT_SECRET=<secreto> \
JWT_ISSUER=http://localhost:8081/realms/paperless-ocr \
JWKS_URI=http://localhost:8081/realms/paperless-ocr/protocol/openid-connect/certs \
npx jest test/search-keycloak.integration.spec.ts
```

El token de servicio no trae identidad de usuario, así que esta suite valida la cadena de autenticación y no el contenido de los resultados.

## Imagen y CI

Dockerfile multi-stage (node:20.19.5-alpine, usuario no root, healthcheck propio). El pipeline .gitlab-ci.yml replica el patrón de ocr-service/acl-service: build_image -> verify_code (typecheck, build, lint, tests con cobertura) -> smoke_image (entrypoints y liveness de /v1/health sin red) -> publish_image (promoción por digest inmutable al Container Registry).

## Referencias

- Contrato OpenAPI: `ocr-service/docs/openapi-search-v1.yaml`
- Evaluación CAP y mappings: ocr-service/docs/poc-busqueda-cap-evaluacion.md
- Semilla PoC: ocr-service/pocs/search-poc/
- ADR-0010 (Elasticsearch), ADR-0015 (metadatos y permisos en OcrCompleted), ADR-0016 (embeddings locales), ADR-0017 (mini UI) en ocr-service/docs/adr/
