<p align="center">
  <img src="../assets/brand/icon-rounded.png" alt="Larky" width="128" height="128" />
</p>
<h1 align="center">Larky</h1>
<p align="center">Universal Azure AI identity-translating reverse proxy gateway with zero-buffering pass-through and Managed Identity auth.</p>
<p align="center"><a href="../README.md">简体中文</a></p>

## What it does

Larky is a lightweight, transparent reverse proxy and identity-translating AI gateway designed for **Azure Container Apps (ACA)**. When enterprise Azure AI Foundry or Azure OpenAI resources enforce `disableLocalAuth: true`, Larky lets trusted local workbenches (such as `speedo` and `roso`), CI runners, or standard SDKs authenticate via **IPv4/IPv6 CIDR allowlists + scoped Proxy API Keys (`lky_...`)**, while Larky internally acquires **Microsoft Entra ID** tokens via **Managed Identity** (or injects Key Vault secrets for non-Entra MaaS endpoints) and streams requests upstream without buffering.

## Features

- **Identity translation, not protocol translation**: Verifies proxy keys with constant-time SHA-256 checks and CIDR rules, strips inbound auth headers, and injects Entra ID Bearer tokens or Key Vault secrets per route while preserving native model dialects untouched.
- **Zero-buffering pass-through across all 4 AI protocols**: Streams **JSON REST, Server-Sent Events (`text/event-stream`), `multipart/form-data` audio uploads, and bidirectional WebSockets (`wss://`)** directly on `Bun.serve` without inflating streaming latency.
- **Declarative routing & defense in depth**: Longest-prefix-first static route table with anti-SSRF host/prefix validation, `redirect: "manual"`, per-key sliding-window RPM rate limits, and metadata-only audit logging (never storing plaintext keys, tokens, prompts, or audio bytes).
- **Entra-only persistence & Basalt Admin Console**: Syncs local WAL SQLite atomically to private Azure Blob Storage via Managed Identity (`VACUUM INTO`, zero shared keys) and ships a React 19 + `@nocoo/basalt` MVVM Admin Console with Entra ID SPA PKCE + JWKS authentication.

## Quick Start

```bash
bun install
bun run dev
```

In development, the Vite Admin UI runs at `http://127.0.0.1:7071/admin/` and proxies `/api` and `/healthz` to the gateway server on `http://127.0.0.1:37071`.

Common verification and build commands:

```bash
bun run check
bun run test:unit
bun run test:integration
bun run build
```

For Azure Container Apps deployment, see [Azure Container Apps Deployment Guide](02-azure-deployment.md) (`bun run azure:plan` / `azure:provision` / `azure:build` / `azure:deploy`).

## Stack

- **Gateway & Storage**: Bun (`Bun.serve`) + TypeScript + `bun:sqlite` (WAL) + `@azure/identity`
- **Admin Console**: React 19 + Vite 8 + Tailwind CSS v4 + `@nocoo/basalt` (strict MVVM)
- **Deployment**: Single-process OCI container on Azure Container Apps with User-Assigned Managed Identity and Entra-only Blob SQLite sync

## Documentation

- [Architecture, Declarative Routing & Security Posture](01-architecture.md)
- [Azure Container Apps Manual Deployment](02-azure-deployment.md)
- [Changelog](../CHANGELOG.md)
- [Project Engineering Handbook (AGENTS.md)](../AGENTS.md)
