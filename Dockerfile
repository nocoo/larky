FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS builder
WORKDIR /app

ARG BUN_CONFIG_REGISTRY=""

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
RUN bun run build \
    && bun build --compile --aot --trim \
      --no-compile-autoload-dotenv \
      --no-compile-autoload-bunfig \
      packages/server/src/main.ts \
      --outfile /app/larky \
    && mkdir -p /data \
    && chown 65532:65532 /data

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    LARKY_DB_PATH=/data/larky.db \
    LARKY_STATIC_DIR=/app/web-dist

COPY --from=builder --chown=65532:65532 /data /data
COPY --from=builder --chown=65532:65532 /app/larky /app/larky
COPY --from=builder --chown=65532:65532 /app/packages/web/dist /app/web-dist

USER 65532:65532
EXPOSE 8080

# Distroless has no shell or bun; rely on external HTTP probes targeting /healthz.
ENTRYPOINT ["/app/larky"]
