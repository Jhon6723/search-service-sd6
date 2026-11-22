# ==========================================
# Etapa 1: Build (instalacion y compilacion)
# ==========================================
FROM node:20.19.5-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src

RUN npm run build

# ==========================================
# Etapa 2: Produccion (imagen minima, usuario no root)
# ==========================================
FROM node:20.19.5-bookworm-slim AS production

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node docker/healthcheck-api.cjs ./

# Cache del modelo de embeddings (ADR-0016): con propiedad node para que
# el volumen hf-cache del compose herede los permisos al montarse.
RUN mkdir -p /home/node/.cache/huggingface && chown -R node:node /home/node/.cache

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "healthcheck-api.cjs"]

CMD ["node", "dist/main.js"]
