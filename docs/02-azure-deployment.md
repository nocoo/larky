# 02 · Azure Container Apps Manual Deployment

## Topology

- **Resource Group**: `<LARKY_AZ_RESOURCE_GROUP>` (co-located with Azure AI Foundry, e.g. `centralus`)
- **Container Registry**: `<LARKY_AZ_ACR>` (Basic, `--admin-enabled false`, pushed via Apple `container` + `crane` or Docker)
- **Managed Identity**: `<LARKY_AZ_UAMI>`
  - `AcrPull` on `<LARKY_AZ_ACR>`
  - `Storage Blob Data Contributor` on `<LARKY_AZ_STORAGE_ACCOUNT>` (Entra-only, `allowSharedKeyAccess: false`)
  - `Cognitive Services User` on `<LARKY_FOUNDRY_RESOURCE_ID>`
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

## Entra App Redirect URI

Add `https://<larky-app-fqdn>/auth/callback` under **Microsoft Entra ID → App registrations → `<AUTH_MICROSOFT_ENTRA_ID_ID>` → Authentication → Single-page application → Redirect URIs**.
