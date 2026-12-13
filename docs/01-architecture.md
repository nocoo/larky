# 01 · Larky — Universal Azure AI Identity-Translating Gateway

> **Larky** is a lightweight, transparent reverse proxy and identity-translating AI gateway deployed on **Azure Container Apps (ACA)**. It allows trusted clients (local workbenches such as Speedo, CI runners, or internal services like Roso) to authenticate with **IP Allowlist (CIDR) + scoped Proxy API Keys**, while Larky internally acquires **Microsoft Entra ID** tokens via **Managed Identity** (or injects **Key Vault** upstream secrets for non-Entra MaaS endpoints) and forwards requests with zero-buffering pass-through across **JSON REST, SSE, Multipart, and WebSocket**.

---

## 1. Goals & Architectural Principles

Organizations frequently enforce `disableLocalAuth: true` on Azure AI Foundry and Azure OpenAI resources, blocking static API keys and requiring Microsoft Entra ID (`az login`, Service Principals, or Managed Identity). Requiring every local tool, headless CI job, or non-Azure SDK to manage Entra ID credentials creates operational friction.

Larky solves this without weakening enterprise security posture by enforcing five principles:

1. **Identity Translation, Not Protocol Translation**: Larky translates **inbound credentials** (`Proxy API Key` + `Source IP`) into **outbound credentials** (`Managed Identity` Entra ID Bearer Token or Key Vault secret). It does **not** rewrite or normalize model-specific JSON dialects (e.g., MAI Realtime `session.update` vs. OpenAI Chat Completions); clients/adapters own their protocol dialect.
2. **Zero-Buffering Pass-Through Across All 4 AI Protocols**: Supports standard JSON REST, Server-Sent Events (`text/event-stream`), large `multipart/form-data` audio uploads, and bidirectional **WebSocket** streams (`wss://`) without buffering bodies or inflating streaming latency (`TTFT` / `WFC` / `Stable Latency`).
3. **Declarative Route Table (Anti-SSRF)**: Upstreams are strictly defined in a static route table. Larky never accepts arbitrary target hosts via query parameters or headers, and sets `redirect: "manual"` on HTTP fetches.
4. **Defense-in-Depth Access Control**: Static Proxy API Keys are never exposed unprotected on the open internet. Every request must pass **L4/Ingress IP CIDR filtering**, **constant-time SHA-256 key verification**, and **per-key route/IP policy checks**.
5. **Same-Region Co-Location**: Larky must be deployed in the **exact same Azure Region** as the target Azure AI Foundry / OpenAI resources so internal hops stay within Azure's regional backbone (~2–5 ms overhead).

---

## 2. System Topology & Request Lifecycle

```mermaid
flowchart LR
    Client["Client SDK / Speedo / Roso"] -->|"HTTPS / WSS\n+ Proxy API Key"| Ingress["ACA External Ingress\nCIDR IP Allowlist"]
    Ingress -->|"Allowed IP"| Auth["Key Policy Guard\ntimingSafeEqual + Strip Key"]
    Auth --> Router{"Declarative Route Table\nMatch Path Prefix"}

    Router -->|"/mai/*"| MAI["Foundry MAI (Batch & Realtime WS)\n*.services.ai.azure.com"]
    Router -->|"/openai/*"| AOAI["Azure OpenAI / Realtime\n*.openai.azure.com"]
    Router -->|"/models/*"| Models["Foundry Models (LLM / Embed)\n*.services.ai.azure.com"]
    Router -->|"/speech/*"| Speech["Azure Speech (Classic)\n*.cognitiveservices.azure.com"]
    Router -->|"/maas/*"| MaaS["Serverless MaaS / External\n(e.g., DeepSeek, Gemini)"]

    MAI & Models -->|"scope: ai.azure.com/.default"| MI["Managed Identity\nToken Cache (clientId, scope)"]
    AOAI & Speech -->|"scope: cognitiveservices.azure.com/.default"| MI
    MaaS -->|"Inject Upstream Key"| KV["Azure Key Vault\nSecret References"]
```

### Request Execution Sequence

```mermaid
sequenceDiagram
    participant C as Client (Speedo / SDK)
    participant I as ACA Ingress
    participant G as Larky Gateway
    participant M as Azure IMDS (Managed Identity)
    participant U as Azure AI Foundry Upstream

    C->>I: HTTPS / WSS Request + api-key (or Bearer)
    I->>I: Check Source IP against CIDR Allowlist (403 if denied)
    I->>G: Forward allowed request
    G->>G: Hash key & verify via timingSafeEqual + check allowedPrefixes/CIDRs
    G->>G: Strip inbound api-key / Authorization / Host headers
    G->>M: Acquire token for route's (clientId, scope) [cached, refresh -120s]
    M-->>G: Entra ID Bearer Token
    G->>U: Forward stream/WS with Authorization: Bearer <EntraToken>
    U-->>C: Zero-buffer stream (JSON / SSE / Multipart / WS frames)
```

---

## 3. Declarative Routing & Multi-Auth Design

Instead of hardcoding a single `AZURE_MAI_HOST`, Larky routes traffic using a declarative configuration (`routes.json` or environment-injected JSON).

### 3.1 Core Configuration Contracts

```typescript
export type UpstreamAuthProfile =
  | {
      kind: 'entra_mi';
      /** Entra ID resource scope, e.g. "https://ai.azure.com/.default" */
      scope: string;
      /** Optional User-Assigned Managed Identity client ID (defaults to ACA identity) */
      clientId?: string;
    }
  | {
      kind: 'upstream_key';
      /** Environment variable name holding a Key Vault secret reference */
      secretEnv: string;
      /** Header to inject upstream: "api-key" | "authorization_bearer" | "x-goog-api-key" */
      headerMode: 'api-key' | 'authorization_bearer' | 'x-goog-api-key';
    };

export interface GatewayRoute {
  /** Unique route identifier for audit logs */
  id: string;
  /** Path prefix matched by longest-prefix-first, e.g. "/mai", "/openai", "/models" */
  prefix: string;
  /** Target HTTPS/WSS hostname (no scheme, no path), e.g. "my-foundry.services.ai.azure.com" */
  upstreamHost: string;
  /** Whether to strip `prefix` before forwarding to upstream */
  stripPrefix: boolean;
  /** Authentication strategy for this upstream */
  auth: UpstreamAuthProfile;
  /** Optional allowlist of sub-paths under this route to prevent unintended API surface exposure */
  allowedPathPrefixes?: string[];
}

export interface ProxyKeyPolicy {
  /** SHA-256 hex digest of the issued proxy key (plaintext keys are never stored) */
  keyHash: string;
  /** Logical caller identity for audit and cost attribution, e.g. "speedo-dev", "roso-prod" */
  owner: string;
  /** Least-privilege route IDs or prefixes this key may invoke */
  allowedRoutes: string[];
  /** Optional per-key CIDR restriction narrower than the global ACA Ingress allowlist */
  allowedCidrs?: string[];
  /** Optional rate limit (requests per minute) */
  rpmLimit?: number;
}
```

### 3.2 Recommended Route Matrix

| Route Prefix | Upstream Resource | Protocols | `stripPrefix` | Upstream Auth Profile |
| :--- | :--- | :--- | :--- | :--- |
| `/mai/*` | `*.services.ai.azure.com` | Multipart Batch + Realtime WebSocket | `true` | `entra_mi` (`https://ai.azure.com/.default`) |
| `/openai/*` | `*.openai.azure.com` | REST + SSE + Realtime WebSocket | `false` / `true` | `entra_mi` (`https://cognitiveservices.azure.com/.default`) |
| `/models/*` | `*.services.ai.azure.com` | REST + SSE (`text/event-stream`) | `true` | `entra_mi` (`https://ai.azure.com/.default`) |
| `/speech/*` | `*.cognitiveservices.azure.com` | REST + WebSocket | `true` | `entra_mi` (`https://cognitiveservices.azure.com/.default`) |
| `/maas/*` | Serverless MaaS / External | REST + SSE | `true` | `upstream_key` (Key Vault Secret) |

### 3.3 Token Cache & Concurrency Deduplication

- Token acquisition uses `@azure/identity` (`ManagedIdentityCredential`).
- Tokens are cached in memory keyed by `${clientId || 'system'}::${scope}`.
- Concurrent requests hitting an expired or missing cache entry share a single `inflight` Promise to prevent redundant IMDS calls.
- Tokens are proactively refreshed **120 seconds** before `expiresOnTimestamp`.

---

## 4. Protocol Pass-Through Specifications

Larky uses **Bun** (`Bun.serve`) for native, low-overhead HTTP streaming and WebSocket proxying:

1. **Standard JSON REST** (`/models/chat/completions`, `/openai/deployments/...`):
   - Stream `req.body` directly to `fetch(upstreamUrl, { method, headers, body: req.body, redirect: 'manual' })`.
   - Forward status code and response headers (filtering hop-by-hop headers such as `transfer-encoding`, `connection`, `keep-alive`).
2. **Server-Sent Events (`text/event-stream`)**:
   - Return `new Response(upstreamRes.body, { status, headers })` directly without buffering.
   - Ensure `Cache-Control: no-cache` and `X-Accel-Buffering: no` are preserved so chunks flush immediately.
3. **Multipart Audio Uploads** (`/mai/speechtotext/transcriptions:transcribe`):
   - Preserve the exact `Content-Type` header (including `multipart/form-data; boundary=...`) and `Content-Length` if present.
   - Pipe `req.body` as a `ReadableStream` to avoid loading multi-megabyte WAV/audio buffers into gateway memory.
4. **Bidirectional WebSocket** (`/mai/mai/v1/realtime?intent=transcription`, `/openai/realtime`):
   - Detect `Upgrade: websocket`, validate `ProxyKeyPolicy` and `GatewayRoute` **before** calling `server.upgrade(req, ...)`.
   - Forward `Sec-WebSocket-Protocol` if supplied by the client.
   - Open the upstream `new WebSocket(wssUrl, { headers: { Authorization: 'Bearer ' + token } })` and bridge `message` (both `string` and `Uint8Array` binary frames), `close` (status code & reason), and `error` events bidirectionally.
   - Buffer early client frames in a per-socket array until the upstream WebSocket reaches `OPEN` state, then flush in order.

---

## 5. Inbound Authentication & SDK Compatibility

To work seamlessly with existing tools (OpenAI SDK, Azure SDK, Anthropic SDK, `curl`, Speedo):

1. **Inbound Key Extraction**: Accept the Proxy API Key from any of:
   - `api-key: <key>`
   - `x-api-key: <key>`
   - `Authorization: Bearer <key>`
2. **Verification**: Compute `sha256(inboundKey)` and compare against `ProxyKeyPolicy.keyHash` using `crypto.timingSafeEqual` (constant-time comparison).
3. **Credential Stripping**: Always delete `api-key`, `x-api-key`, `authorization`, and `host` from the outbound headers before injecting the upstream credential.
4. **Optional OpenAI `/v1/*` Compatibility**: Clients using the standard OpenAI SDK can point `baseURL` to `https://<larky-host>/openai/v1` (or `/models/v1`) without modifying SDK auth code.

---

## 6. Azure Infrastructure, Security & Observability

### 6.1 Why Azure Container Apps (ACA)

| Option | WebSocket | Native CIDR Allowlist | Managed Identity | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Azure Container Apps (ACA)** | Native bidirectional | Ingress IP Restrictions (blocks at edge before container) | System/User-Assigned + Key Vault refs | **Recommended**: lowest friction, scales cleanly, full HTTP/WS control |
| **Azure API Management (APIM)** | Supported | `ip-filter` policy | `authentication-managed-identity` policy | Viable no-code option, but Multipart + WS policies are rigid and costlier |
| **Azure Functions** | Not natively suited for persistent bidirectional WS | Access Restrictions | Supported | **Not recommended** for MAI Realtime streaming |

### 6.2 Security Hardening Checklist

1. **ACA Ingress IP Restrictions**: Configure `Allow` rules for known egress CIDRs (office VPN, home static IP, CI runners) with default `Deny` for all other traffic (blocks unauthorized IPs with HTTP `403` at the Envoy ingress layer, including WebSocket handshakes).
2. **Key Vault Secret Storage**: Store `PROXY_KEYS_JSON` and any `upstream_key` MaaS secrets in **Azure Key Vault** and reference them as ACA Secrets (never bake keys into container images or `.env` files).
3. **Least-Privilege RBAC**: Grant Larky's User-Assigned Managed Identity only `Cognitive Services User` (or `Azure AI User`) scoped to the specific target Foundry/OpenAI resources—never subscription-wide `Contributor`.
4. **Key Rotation**: `ProxyKeyPolicy` supports multiple active `keyHash` entries per `owner` to enable zero-downtime key rotation.

### 6.3 Structured Audit Logging

Emit one JSON log line per completed HTTP request or WebSocket session to stdout (ingested by Azure Log Analytics):

- **Include**: `timestamp`, `requestId`, `owner`, `routeId`, `method`, `path`, `sourceIp`, `statusCode`, `upstreamLatencyMs`, `totalMs`, `isWebSocket`.
- **Exclude**: Raw API keys, Entra ID tokens, audio bytes, and prompt/transcript payloads.

---

## 7. Client Integration (Speedo & Standard SDKs)

1. **Speedo (`packages/core`)**:
   - Add an optional `proxyApiKey` field to `azureMai` settings (`app-settings.ts`).
   - When `proxyApiKey` is set:
     - Bypass `AzCliTokenProvider` (`az account get-access-token`).
     - Send `api-key: <proxyApiKey>` on Batch HTTPS and Streaming WebSocket handshakes.
     - Explicitly permit the configured proxy host (e.g., `*.azurecontainerapps.io` or custom domain) instead of enforcing `*.services.ai.azure.com`—while preserving the invariant that **Entra ID tokens are never sent to non-Microsoft hosts**.
2. **Standard OpenAI / LangChain / AI SDKs**:
   - Set `baseURL = "https://<larky-host>/models"` (or `/openai/v1`) and `apiKey = "<proxy-api-key>"`.

---

## 8. Implementation Milestones

1. **Phase 1 — Core Proxy (`src/`)**: Config loader (`routes` + `keyPolicies`), `ManagedIdentityTokenCache`, `timingSafeEqual` auth guard, HTTP/SSE/Multipart pass-through, WebSocket bidirectional bridge, `/healthz` endpoint.
2. **Phase 2 — Tests & Local Dev**: Unit tests for route matching, header stripping, key hashing, token cache deduplication, and mock upstream WS/HTTP integration tests.
3. **Phase 3 — Container & Azure IaC (`infra/`)**: `Dockerfile` (distroless/Bun slim), Bicep/Terraform template for ACA + User-Assigned Managed Identity + Key Vault + RBAC role assignment + Ingress CIDR restrictions.
