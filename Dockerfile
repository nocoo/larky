FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS builder
WORKDIR /app

ARG BUN_CONFIG_REGISTRY=""
ENV BUN_CONFIG_REGISTRY=${BUN_CONFIG_REGISTRY}

COPY package.json bun.lock tsconfig.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/
COPY packages/web/package.json ./packages/web/

RUN if [ -n "$BUN_CONFIG_REGISTRY" ]; then \
      bun install --frozen-lockfile --registry="$BUN_CONFIG_REGISTRY"; \
    else \
      bun install --frozen-lockfile; \
    fi

COPY packages ./packages
RUN bun run build

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS runtime
WORKDIR /app

ARG BUN_CONFIG_REGISTRY=""

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    LARKY_DB_PATH=/data/larky.db \
    LARKY_STATIC_DIR=/app/packages/web/dist

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/server/package.json ./packages/server/
COPY packages/web/package.json ./packages/web/

RUN if [ -n "$BUN_CONFIG_REGISTRY" ]; then \
      bun install --frozen-lockfile --production --registry="$BUN_CONFIG_REGISTRY"; \
    else \
      bun install --frozen-lockfile --production; \
    fi \
    && mkdir -p /data && chown -R bun:bun /app /data

COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/packages/server ./packages/server
COPY --from=builder /app/packages/web/dist ./packages/web/dist

USER bun
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "packages/server/src/main.ts"]
