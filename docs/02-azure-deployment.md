# 02 · Azure Container Apps Manual Deployment

## Topology

- **Resource Group**: `<LARKY_AZ_RESOURCE_GROUP>` (co-located with Azure AI Foundry, e.g. `centralus`)
- **Container Registry**: `<LARKY_AZ_ACR>` (Basic, `--admin-enabled false`, pushed via Apple `container` + `crane` or Docker)
- **Managed Identity**: `<LARKY_AZ_UAMI>`
  - `AcrPull` on `<LARKY_AZ_ACR>`
  - `Storage Blob Data Contributor` on `<LARKY_AZ_STORAGE_ACCOUNT>` (Entra-only, `allowSharedKeyAccess: false`)
  - `Cognitive Services User` on `<LARKY_FOUNDRY_RESOURCE_ID>`
- **Runtime Image**: Compiled single binary (`bun build --compile --aot --trim`) on `gcr.io/distroless/cc-debian13:nonroot` (UID `65532`, Debian 13 / GLIBC 2.41 matching `oven/bun:1.5.0-slim`). Static Admin Console assets are served from `/app/web-dist` (`LARKY_STATIC_DIR=/app/web-dist`). Distroless omits `sh`, `bun`, and in-container `HEALTHCHECK`; rely on external HTTP probes on `/healthz` (`Startup`/`Liveness`/`Readiness`). On local Apple `container`, `container volume create` initializes ext4 volumes as `root:root`, so `chown -R 65532:65532 /data` before running with nonroot UID `65532`.
- **SQLite Persistence**: Local WAL SQLite (`/data/larky.db`) synced atomically via `VACUUM INTO` to a private Azure Blob (`https://<storage>.blob.core.windows.net/<container>/larky.db`) using Managed Identity (`https://storage.azure.com/.default`). Complies with Entra-only storage policies (zero shared keys) and avoids SMB locking.
- **Dashboard Auth**: Microsoft Entra ID SPA (`AUTH_MICROSOFT_ENTRA_ID_ID` + `AUTH_MICROSOFT_ENTRA_ID_TENANT_ID`), browser MSAL.js PKCE + server JWKS verification + OID/email allowlist.

## Local Configuration (`.env.production`)

Copy `.env.example` into a gitignored `.env.production` file (`chmod 600 .env.production`) and populate your Azure subscription, registry, storage account, AI Foundry resource, Entra SPA IDs, and admin allowlist. `scripts/deploy-azure.ts` automatically loads `.env.production` without overriding explicit shell variables, and preserves existing `auth-secret` / `admin-token` Container App secrets across redeployments.

## Manual Deployment Commands

```bash
# 1. Provision RG, ACR, UAMI + RBAC, Entra-only Storage/Blob, and ACA Environment
bun run azure:provision

# 2. Build linux/amd64 OCI image (Apple container CLI + crane or Docker) and push to ACR
bun run azure:build

# 3. Deploy digest-pinned revision to ACA
bun run azure:deploy
```

## Custom Domain (Cloudflare Orange Cloud + Origin CA)

To expose the Container App behind Cloudflare Full (Strict) TLS (mirroring `ai-arsenal`):

1. Ensure the target Cloudflare zone SSL/TLS mode is `strict`.
2. Generate an RSA 2048 private key + CSR locally in a `0700` temp directory, then issue a 15-year Origin CA certificate with `cf ssl origin-ca-certificates create --body '{"csr":...,"hostnames":["<custom-host>"],"request_type":"origin-rsa","requested_validity":5475}'`.
3. Create DNS records via `cf dns records create`:
   - `TXT asuid.<custom-host>` = `"<customDomainVerificationId>"` (`proxied: false`)
   - `CNAME <custom-host>` -> `<larky-app-fqdn>` (`proxied: false` temporarily while ACA validates ownership)
4. Upload the combined PEM (`origin.key` + `origin.crt`) to the ACA environment with `az containerapp env certificate upload -g <rg> -n <cae> --certificate-name <custom-host> --certificate-file bundle.pem`, then delete the local temp directory containing the private key.
5. Add and bind the hostname on ACA: `az containerapp hostname add` + `az containerapp hostname bind --certificate <custom-host> --environment <cae>`.
6. Enable Cloudflare proxy (`proxied: true`) on the `CNAME` record via `cf dns records edit`.
7. Set `LARKY_PUBLIC_ORIGIN=https://<custom-host>` on the Container App (and in local `.env.production`). `scripts/deploy-azure.ts` automatically preserves existing `customDomains` and `LARKY_PUBLIC_ORIGIN` across subsequent redeployments.

## Entra App Redirect URI

Add `https://<public-host>/auth/callback` under **Microsoft Entra ID → App registrations → `<AUTH_MICROSOFT_ENTRA_ID_ID>` → Authentication → Single-page application → Redirect URIs**.
