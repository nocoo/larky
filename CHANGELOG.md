# Changelog

## v0.7.8 - 2027-01-02

### Changed
- Standardize Admin Console `<head>` to `system1-pwa` `bookmark` tier: add `apple-mobile-web-app-title` (`Larky`) and switch `favicon.ico`, `favicon-32.png`, and `apple-touch-icon.png` to `https://hexly.ai/api/projects/nocoo/larky/...` (fixing black-corner Apple Touch Icon).

## v0.7.7 - 2027-01-02

### Changed
- Upgrade `@nocoo/basalt` to `^3.10.5`, adopt default responsive `AppShell`, direct `ContentIsland`, CSS-responsive `hidden md:flex` desktop `Sidebar`, persistent `SidebarDrawer`, light/dark `theme-color` metadata, and L0 root `html` styling for mobile Safari (#12).
- Add explicit `grid-cols-1` and `min-w-0` containment across all 13 responsive grids, strip 5 redundant `LayerCard.Header` `flex-wrap` overrides, and make narrow-viewport filters and `SegmentControl`s responsive while preserving `>= 768px` desktop layouts (#12).
- Bump `nocoo/base-ci` to `v2026.29` (#8) and update `@azure/msal-browser`, `@vitejs/plugin-react`, `vite`, `@types/react`, and `@types/bun` dependencies (#9).

## v0.7.6 - 2026-12-20

### Changed
- Upgrade `@nocoo/basalt` from `3.6.5` to `3.7.0`, add `<SidebarToggle mode="dismiss" />` inside `SidebarDrawer`, and adopt structured `SidebarItem` in `SidebarGroup`.
- Use Debian 13 Bun AOT distroless image for container builds (`de70a8b`).

## v0.7.5 - 2026-12-19

### Changed
- Upgrade Docker builder and runtime base images from `oven/bun:1.4-slim` to `oven/bun:1.5.0-slim` pinned by SHA-256 digest.

## v0.7.4 - 2026-12-19

### Changed
- Migrate linting, formatting, and typechecking to Bun 1.5.0 native tooling (`bun lint`, `bun fmt`, `bun check`), removing `@biomejs/biome` and `typescript`, fixing TS 7.0 strictness errors and lint warnings, and adding `.githooks/pre-commit`.
- Repin `nocoo/base-ci` to `v2026.28` and switch `S1`/`S2`/`L1` to `bun-check`, `bun-lint-fmt` (Node-free, no install), and `bun-test` with aggregate LCOV gating.

## v0.7.3 - 2026-12-19

### Changed
- Bump `nocoo/base-ci` from `v2026.26` to `v2026.27` and CI `NODE_VERSION` to `26.15.1` (CVE-2026-143945).

## v0.7.2 - 2026-12-18

### Changed
- Simplify login badge card to minimal Basalt spec.

## v0.7.1 - 2026-12-18

### Fixed
- Enforce route protocol allowlists in gateway (`auth-guard`, `http-proxy`, and server routing).

### Changed
- Adopt `@nocoo/basalt` `LoginBadge` component in web UI.
- Add `system1-quality` CI pipeline (`quality-slots.yml`, `pipeline.yml`, `.gitleaks.toml`) and telemetry unit tests.

## v0.7.0 - 2026-12-15

### Added
- Native SSML (`application/ssml+xml` / XML) model extraction, protocol-level `<voice name="speaker:model">` mapping/rewriting, and `allowedModels` enforcement for Azure AI Foundry **MAI-Voice** TTS models (`MAI-Voice-1`, `MAI-Voice-2`, `MAI-Voice-2-Flash`, `MAI-Voice-2.1`, `MAI-Voice-2.1-Flash`).
- Unified `MAI-Voice-*` canonical display casing alongside `MAI-Transcribe-*` across Overview Model Breakdown, Models & Routes, Live Traffic, and Audit Logs.
- Seed `/mai-voice` route in `scripts/deploy-azure.ts` for fresh deployments.

### Fixed
- Allow read-only metadata endpoints without a model parameter (e.g. `GET /tts/cognitiveservices/voices/list`) to pass through when `allowedModels` is configured on a route.

## v0.6.0 - 2026-12-15

### Added
- Admin-managed protocol-to-model mappings (`route.modelMappings` across `rest`, `sse`, `multipart`, and `websocket`) so product callers select by protocol without hardcoding model versions, while passthrough routes remain explicit for benchmarking.
- Route-level and API key-level `allowedModels` allowlists with case-insensitive `*` wildcard matching enforced before upstream forwarding on HTTP (`403 model_not_allowed`) and WebSocket (`403` / `1008`).
- Unified 24h **Model Breakdown** visualization in Overview, observed 24h model chips and `Protocol Mappings & Policy` display in Models & Routes, and per-key `Routes & Models` visibility in API Keys.

### Fixed
- Canonicalized `MAI-Transcribe-*` model display casing (`MAI-Transcribe-2-Streaming`, `MAI-Transcribe-2.5`, `MAI-Transcribe-2`, etc.) across SQLite 24h aggregations, Live Telemetry, and UI badges while preserving exact upstream wire deployment names.
- Fixed byte-level multipart `definition` sniffing so large audio uploads with large `phraseList` payloads never miss `enhancedMode.model`, and added `transcription_session.update` WebSocket frame support.

## v0.5.1 - 2026-12-15

### Fixed
- Prioritize `CF-Connecting-IP` over `X-Forwarded-For` when `trustProxyHeaders` is enabled so IP allow/deny rules evaluate the verified Cloudflare client IP behind Orange Cloud proxy.
- Preserve existing Azure Container Apps `customDomains` bindings and `LARKY_PUBLIC_ORIGIN` across `scripts/deploy-azure.ts` redeployments.

### Documentation
- Document Cloudflare Orange Cloud + Origin CA custom domain binding workflow in `docs/02-azure-deployment.md`.

## v0.5.0 - 2026-12-14

### Added
- Hexly project identity service (`GET /api/admin/projects/:slug`, backed by `https://hexly.ai/api/projects/<owner>/<repo>` with 1h hit cache, 5m miss cache, and strict HTTPS validation) enriching caller projects (`Rosō`, `Speedo`, `Mico`, etc.) with official icons, titles, descriptions, and GitHub/Website/Hexly links across Live Traffic, API Keys, Overview, and Audit Logs.

### Changed
- Locked the Entra login badge to exact ISO 7810 ID-1 / CR80 bank-card portrait proportions (`w-[17rem] aspect-[54/86]`, `272×433px`).
- Placed the summary badge to the left of the `Connections | Inbound | Outbound` segment control in the Live Traffic timeline header.

### Fixed
- Hardened Microsoft Graph avatar retrieval to match `ai-arsenal` (fallback from `/me/photos/96x96/$value` to `/me/photo/$value`, normalize `application/octet-stream` to `image/jpeg`, 8s timeout) and added `msal.ssoSilent` fallback so existing Entra cookie sessions automatically hydrate their real AAD profile photo without re-login.

## v0.4.0 - 2026-12-14

### Added
- Server-side Microsoft Graph profile photo fetching (`fetchEntraGraphPhoto`) persisted in SQLite `admin_avatars` (synced to Azure Blob) with `GET`/`POST /api/admin/auth/avatar` and `localStorage`-backed MSAL `User.Read` sync so signed-in Entra admins always see their real AAD avatar.
- Zero-buffer request/response model inspector (`model-inspector.ts`) extracting actual `requestedModel` and `responseModel` across REST JSON, SSE, multipart `definition`/`model` uploads (e.g. `MAI-Transcribe-2.5`), and WebSocket `session.update`/`session.created` frames (e.g. `MAI-Transcribe-2-Streaming`), with automatic SQLite `audit_logs` column migration and per-model breakdowns in Live Traffic, Overview, and Audit Logs.
- Per-bucket inbound and outbound byte/frame telemetry (`bytesIn`, `bytesOut`, `framesIn`, `framesOut`) and a `Connections | Inbound | Outbound` mode switcher on the Live Traffic timeline chart.

### Changed
- Restored CR80 portrait proportions (`w-72`) on the Entra login badge while keeping the full-bleed circular-cropped skylark medallion and balanced vertical spacing.

## v0.3.0 - 2026-12-14

### Added
- Real-time gateway telemetry engine (`LiveTelemetryTracker`) with `GET /api/admin/live` snapshot and `GET /api/admin/live/stream` SSE endpoints tracking in-flight HTTP, SSE, multipart, and WebSocket connections, frame/byte counters, 5-minute 10-second rolling time buckets, P50/P95 latency, protocol/status distributions, route workloads, and per-caller RPM utilization.
- New Admin Console **Live Traffic** view (`/admin/live`) with live SSE status controls, KPI summary cards, combined throughput & P95 latency timeline chart with interactive Basalt tooltips, protocol donut ring & response status bar, live `Callers → Larky Core → Upstream Routes` topology flow, route/caller capacity meters, and filterable active connections table.
- Basalt `SidebarFooter` / `SidebarUser` bottom-left user profile avatar across expanded, collapsed icon rail, and mobile drawer states, with Microsoft Graph 96×96 profile photo loading (`User.Read`) and automatic `AvatarInitials` fallback.

### Changed
- Rebalanced the CR80 Entra login badge layout to eliminate excess bottom whitespace and replaced the center mark with a full-bleed circular-cropped skylark medallion (`/admin/login-mark.png`).

### Fixed
- Omitted empty `headers` in `Bun.serve` WebSocket `srv.upgrade()` when clients connect without `Sec-WebSocket-Protocol`, preventing `ERR_INVALID_ARG_TYPE` upgrade failures.

## v0.2.1 - 2026-12-13

### Added
- Official Larky brand identity assets (`logo.png`, `assets/brand/icon.png`, `assets/brand/icon-rounded.png`) and bilingual documentation (`README.md` and `docs/README.en.md`).
- Web-optimized brand logo and favicon assets (`/admin/logo.png`, `/admin/favicon.png`, `/admin/apple-touch-icon.png`) across the Admin Console sidebar, loading screen, and CR80 Entra login badge.

### Changed
- Aligned local development ports (`7071` Vite Admin UI, `37071` gateway API) and `larky.dev.hexly.ai` host configuration with Caddy reverse-proxy conventions.

## v0.2.0 - 2026-12-13

### Added
- Universal Azure AI identity-translating reverse proxy (`Bun.serve` + `bun:sqlite`) supporting JSON REST, SSE streaming, multipart/form-data audio uploads, and bidirectional WebSocket bridging.
- Managed Identity outbound token cache (`@azure/identity`) with deduplicated inflight token refreshes and env-backed `upstream_key` route support.
- Constant-time SHA-256 proxy API key authentication, sliding-window per-key RPM rate limiting, IPv4/IPv6 CIDR allow/deny rules, anti-SSRF host/prefix validation, and metadata-only audit logging.
- Entra-only Azure Blob SQLite persistence (`VACUUM INTO` atomic snapshot sync via Managed Identity, zero shared keys).
- Microsoft Entra ID SPA PKCE + server-side JWKS verification and OID/email principal allowlist for Admin Console authentication.
- `@nocoo/basalt` Admin Console with Overview, Models & Routes, API Keys, IP Rules, Audit & Settings views, CR80 visitor-badge Entra login screen, lazy route chunks, skeleton loading, and route-enter transitions.
- Azure Container Apps manual provisioning, OCI build, and secret-preserving deployment script (`scripts/deploy-azure.ts`).
