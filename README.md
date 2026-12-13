<p align="center">
  <img src="assets/brand/icon-rounded.png" alt="Larky" width="128" height="128" />
</p>
<h1 align="center">Larky</h1>
<p align="center">通用 Azure AI 身份转换反向代理网关（Bun + SQLite + Basalt），支持零缓冲直通与托管身份签发。</p>
<p align="center"><a href="docs/README.en.md">English</a></p>

## 这是什么

Larky 是一款部署在 **Azure Container Apps (ACA)** 上的轻量级透明反向代理与身份转换 AI 网关。它在企业强制关闭本地静态密钥（`disableLocalAuth: true`）的 Azure AI Foundry / Azure OpenAI 环境中，让受信任的本地工作台（如 `speedo`、`roso`）、CI Runner 或标准 SDK 使用 **CIDR IP 白名单 + 最小权限代理 API Key（`lky_...`）** 访问模型，由 Larky 内部通过 **Managed Identity** 获取 Microsoft Entra ID 令牌（或从 Key Vault 注入非 Entra MaaS 上游密钥）并零缓冲直通转发。

## 功能

- **身份转换而非协议改写**：入站校验恒定时间 SHA-256 代理密钥与 IPv4/IPv6 CIDR 规则，出站剥离入站密钥头并按路由自动注入 Entra ID Bearer Token 或 Key Vault 密钥；完整保留上游模型原生协议方言。
- **全协议零缓冲直通**：原生基于 `Bun.serve` 无缓冲透传 **JSON REST、SSE 流（`text/event-stream`）、Multipart 音频上传与双向 WebSocket（`wss://`）**，不增加流式首字延迟。
- **声明式路由与纵深防御**：最长前缀匹配路由表内置防 SSRF 主机/路径校验、禁用自动重定向、每密钥滑动窗口 RPM 限流，以及仅记录元数据的结构化审计日志（绝不落盘明文密钥、令牌或音视频内容）。
- **Entra-Only 持久化与 Basalt 管理台**：本地 WAL SQLite 通过 Managed Identity 原子快照同步至私有 Azure Blob（零共享密钥）；内置 React 19 + `@nocoo/basalt` 管理后台（支持 Entra ID SPA PKCE + JWKS 登录、路由/密钥/IP 规则与审计管理）。

## 快速开始

```bash
bun install
bun run dev
```

开发态 Vite 管理台运行于 `http://127.0.0.1:7071/admin/`（本机 Caddy 域名 `https://larky.dev.hexly.ai/admin/`），代理转发至本地网关服务 `http://127.0.0.1:37071`。

常用校验与构建命令：

```bash
bun run check
bun run test:unit
bun run test:integration
bun run build
```

部署至 Azure Container Apps 参见 [Azure 部署指南](docs/02-azure-deployment.md)（`bun run azure:plan` / `azure:provision` / `azure:build` / `azure:deploy`）。

## 技术栈

- **网关与存储**：Bun（`Bun.serve`）+ TypeScript + `bun:sqlite`（WAL）+ `@azure/identity`
- **管理控制台**：React 19 + Vite 8 + Tailwind CSS v4 + `@nocoo/basalt`（严格 MVVM）
- **部署形态**：单进程 OCI 容器（Azure Container Apps + User-Assigned Managed Identity + Entra-Only Blob Sync）

## 文档

- [系统架构、声明式路由与安全契约](docs/01-architecture.md)
- [Azure Container Apps 手动部署指南](docs/02-azure-deployment.md)
- [变更记录（CHANGELOG.md）](CHANGELOG.md)
- [项目工程契约（AGENTS.md）](AGENTS.md)
