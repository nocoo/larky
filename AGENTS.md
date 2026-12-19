# Larky · AGENTS.md

Universal Azure AI identity-translating reverse proxy (`Bun.serve` + `bun:sqlite`) with a `@nocoo/basalt` Admin Console.

## Workspace Layout

- `packages/shared` (`@larky/shared`): domain types, IPv4/IPv6 CIDR parser & evaluator, anti-SSRF host/route/key/IP validators.
- `packages/server` (`@larky/server`): SQLite repository (`bun:sqlite`), `ManagedIdentityTokenCache` (`@azure/identity`), constant-time SHA-256 auth guard + sliding-window RPM limiter, zero-buffer HTTP/SSE/Multipart proxy, bidirectional WebSocket bridge, `/api/admin/*` REST API, and static SPA hosting at `/admin/`.
- `packages/web` (`@larky/web`): React 19 + Vite 8 + Tailwind v4 + `@nocoo/basalt@3.6.3` Admin Console following strict MVVM (`services/`, `viewmodels/`, `views/`, `components/`).
- `docs/01-architecture.md`: authoritative system topology, security posture, and protocol pass-through spec.

## URL Namespace & Ports

- Dev URL & ports (`system0-machine-caddy`): `https://larky.dev.hexly.ai/admin/` (Caddy → Vite Admin UI `127.0.0.1:7071`, proxies `/api` and `/healthz` to server `127.0.0.1:37071`; E2E `17071`, BDD `27071`); production single-binary container (`bun build --compile --aot --trim` on `gcr.io/distroless/cc-debian13:nonroot`, UID `65532`, `LARKY_STATIC_DIR=/app/web-dist`) listens on `0.0.0.0:8080` with external HTTP probes on `/healthz` (no shell, `bun`, or in-container `HEALTHCHECK`).
- Reserved control-plane prefixes (blocked from gateway routes to prevent collisions): `/admin`, `/api/admin`, `/api/live`, `/healthz`.
- Gateway routes (`/mai`, `/openai`, `/models`, `/speech`, `/maas`, etc.) match longest-prefix-first with strict path-segment boundaries.

## Security Invariants

- Plaintext proxy API keys (`lky_...`) are returned **once** on create/rotate and never persisted; SQLite stores only `keyHash` (SHA-256 hex) + `keyPrefix`.
- All proxy key and admin token checks use `crypto.timingSafeEqual`.
- Outbound proxy requests always strip `api-key`, `x-api-key`, `authorization`, `host`, and hop-by-hop headers, and enforce `redirect: 'manual'`.
- Upstream hosts reject schemes, paths, userinfo, and cloud metadata IPs (`169.254.0.0/16`); loopback upstreams require explicit `LARKY_ALLOW_LOOPBACK_UPSTREAM=true` (dev/test only).
- Audit logs record metadata only (query strings stripped; never log raw keys, Entra tokens, prompts, or audio bytes).
- Admin API (`/api/admin/*`) requires `LARKY_ADMIN_TOKEN` (signed HttpOnly cookie or Bearer) when set; unset = open local dev mode.

## Quality Commands & Slots

| Slot | Command | Notes |
| --- | --- | --- |
| S1 Types | `bun run typecheck` | `bun check --no-script` (Bun 1.5 native TS 7.0) across all workspaces |
| S2 Lint / Format | `bun run lint` / `bun run format` | `bun lint --no-script --max-warnings=0` and `bun fmt --check --no-script` |
| B1 Build | `bun run build` | `vite build` -> `packages/web/dist` |
| L1 Unit | `bun run test:unit` | `bun test` with `bunfig.toml` thresholds (`lines >= 90%`, `functions >= 85%`) and LCOV aggregate gate (`>= 90%` lines & functions) |
| L3 Integration | `bun run test:integration` | Real `Bun.serve` HTTP/SSE/Multipart/WS proxy + Admin API + SQLite hot-reload |
| Combined Check | `bun run check` | S2 (lint + format) + S1 |
