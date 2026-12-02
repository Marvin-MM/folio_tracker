# syntax=docker/dockerfile:1.7

FROM oven/bun:1.4.5-slim AS deps
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY apps/agent-api/package.json ./apps/agent-api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN bun install --frozen-lockfile --ignore-scripts

FROM deps AS builder
WORKDIR /app

COPY packages ./packages
COPY apps/agent-api ./apps/agent-api

RUN bun run --cwd apps/agent-api build

FROM oven/bun:1.4.5-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV AGENT_API_PORT=4000
ENV EMBEDDING_CACHE_DIR=/var/cache/folio-embeddings

# Install only externalized runtime dependencies required by the compiled bundle
COPY --from=builder /app/apps/agent-api/package.json ./package.json
RUN bun add --no-save @libsql/client@0.18.0 @huggingface/transformers@4.3.2

COPY --from=builder /app/apps/agent-api/dist/index.js ./dist/index.js

RUN groupadd --system --gid 1001 folio \
  && useradd --system --uid 1001 --gid folio --home-dir /app --shell /usr/sbin/nologin folio \
  && mkdir -p /var/cache/folio-embeddings \
  && chown -R folio:folio /app /var/cache/folio-embeddings

USER folio

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD bun -e 'const r = await fetch("http://127.0.0.1:4000/health"); if (!r.ok) process.exit(1);'

CMD ["bun", "dist/index.js"]
