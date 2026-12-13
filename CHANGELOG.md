# Changelog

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
