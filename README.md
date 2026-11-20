# search-service

Microservicio de Búsqueda del capstone (Fase 2, ADR-0010): extrae el subsistema de búsqueda del monolito Paperless-ngx hacia un servicio propio sobre Elasticsearch, alimentado por eventos OcrCompleted publicados en RabbitMQ por el Worker OCR.

## Arquitectura

Arquitectura limpia de cuatro capas, homóloga a ocr-service (precedente ADR-0007: codebase propio, sin imports hacia otros servicios):

- domain: tipos del contrato (OcrCompletedEvent con bloque metadata/permissions del ADR-0015, SearchDocumentRecord, DTOs de consulta), puertos (SearchIndexStore, EmbeddingProvider) y mappers.
- application: casos de uso (pendiente en issues posteriores).
- infrastructure: adaptador Elasticsearch detrás del puerto SearchIndexStore (upsert por document_id, ensureIndex, ping de readiness) y proveedor de embeddings sintético temporal solo para tests.
- presentation: controladores HTTP (pendiente en la issue de la API de búsqueda).
- shared: configuración por entorno con validación fail-closed, health y logging JSON con correlation_id.

Dos entrypoints:

- API de consulta: src/main.ts levanta el HTTP de NestJS.
- Indexador: src/indexer/main.ts levanta un application context que consumirá la cola search.indexing (el consumidor AMQP llega en search-service#3).

## Variables de entorno (12FA, fail-closed)

Ver .env.example. Requeridas: ELASTICSEARCH_NODE, JWT_ISSUER, JWT_AUDIENCE, JWKS_URI; además RABBITMQ_URL para el indexador. Opcionales: PORT (3000), SEARCH_INDEX_NAME (paperless_documents_v1), SERVICE_NAME.

## Comandos

```
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run start:api       # API en PORT (GET /v1/health, GET /v1/health/ready)
npm run start:indexer   # indexador (contexto Nest, consumer en #3)
```

## Entorno local con Docker Compose

```
docker compose up -d elasticsearch   # Elasticsearch 8.15.0 single-node
docker compose up -d                 # motor + API
```

Al arrancar, cualquier entrypoint intenta ensureIndex (OnModuleInit de SearchModule) y crea el índice paperless_documents_v1 de forma idempotente con los mappings de la PoC: analizador español, completion, dense_vector de 384 dims (ADR-0016) y el bloque permissions del ADR-0015. Si Elasticsearch aún no responde en el boot, el proceso sigue vivo y la sonda GET /v1/health/ready reintenta el provisionamiento en cada llamada: reporta 503 mientras el clúster esté caído o en rojo y crea el índice en cuanto llega.

Las pruebas de integración contra Elasticsearch real son opt-in: con el contenedor arriba, ELASTICSEARCH_NODE=http://localhost:9200 npm test las habilita; sin la variable se omiten.

## Imagen y CI

Dockerfile multi-stage (node:20.19.5-alpine, usuario no root, healthcheck propio). El pipeline .gitlab-ci.yml replica el patrón de ocr-service/acl-service: build_image -> verify_code (typecheck, build, lint, tests con cobertura) -> smoke_image (entrypoints y liveness de /v1/health sin red) -> publish_image (promoción por digest inmutable al Container Registry).

## Referencias

- Contrato preliminar: ocr-service/docs/openapi-search-v1.yaml
- Evaluación CAP y mappings: ocr-service/docs/poc-busqueda-cap-evaluacion.md
- Semilla PoC: ocr-service/pocs/search-poc/
- ADR-0010 (Elasticsearch), ADR-0015 (metadatos y permisos en OcrCompleted), ADR-0016 (embeddings locales), ADR-0017 (mini UI) en ocr-service/docs/adr/
