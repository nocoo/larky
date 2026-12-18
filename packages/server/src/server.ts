import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'

import { isModelAllowed } from '@larky/shared'
import type { Server } from 'bun'

import rootPkg from '../../../package.json'
import { handleAdminRequest } from './admin/api.ts'
import { AdminAuthManager } from './admin/auth.ts'
import {
	type EntraJwks,
	fetchEntraGraphPhoto,
	type GraphPhotoFetcher,
	loadEntraConfig,
} from './admin/entra.ts'
import { HexlyProjectIdentityCache, resolveHexlyApiBase } from './admin/project-identity.ts'
import { AuditLogger } from './audit.ts'
import type { AzureBlobSqliteSync } from './db/blob-sync.ts'
import { SqliteStore } from './db/store.ts'
import {
	authorizeGatewayRequest,
	classifyRequestProtocolFromMeta,
	type GatewayAuthResult,
	isJsonStreamPayload,
	isProtocolAllowed,
	SlidingWindowRateLimiter,
} from './gateway/auth-guard.ts'
import { MissingUpstreamSecretError, resolveUpstreamCredential } from './gateway/credentials.ts'
import { extractClientIp, extractInboundApiKey } from './gateway/headers.ts'
import {
	MAX_JSON_INSPECT_BYTES,
	ModelPolicyError,
	PayloadInspectionLimitError,
	proxyHttpRequest,
	readRequestBodyWithLimit,
} from './gateway/http-proxy.ts'
import { extractModelFromRequestMeta, rewriteQueryModel } from './gateway/model-inspector.ts'
import { buildUpstreamUrl } from './gateway/router.ts'
import { ManagedIdentityTokenCache, type TokenFetcher } from './gateway/token-cache.ts'
import { createWebSocketProxyHandler, type WsSessionData } from './gateway/ws-proxy.ts'
import {
	classifyResponseHttpKind,
	LiveTelemetryTracker,
	wrapResponseStreamForTelemetry,
} from './telemetry.ts'

export const LARKY_VERSION = rootPkg.version

export interface AdminRequestContext {
	req: Request
	url: URL
	store: SqliteStore
	auth: AdminAuthManager
	clientIp: string
	env: Record<string, string | undefined>
	startedAtMs: number
	telemetry: LiveTelemetryTracker
	rateLimiter: SlidingWindowRateLimiter
	tokenCache: ManagedIdentityTokenCache
	graphPhotoFetcher: GraphPhotoFetcher
	projectIdentityCache: HexlyProjectIdentityCache
	registerStreamCloser: (closer: () => void) => () => void
}

export type AdminRequestHandler = (ctx: AdminRequestContext) => Promise<Response>

export interface LarkyServerOptions {
	host?: string
	port?: number
	dbPath?: string
	adminToken?: string
	staticDir?: string
	allowLoopbackUpstream?: boolean
	env?: Record<string, string | undefined>
	tokenCache?: ManagedIdentityTokenCache
	tokenFetcher?: TokenFetcher
	jwksFetcher?: (url: string) => Promise<EntraJwks>
	graphPhotoFetcher?: GraphPhotoFetcher
	blobSync?: AzureBlobSqliteSync
	auditWriteLine?: (line: string) => void
	adminHandler?: AdminRequestHandler
}

export interface LarkyServerHandle {
	server: Server<WsSessionData>
	store: SqliteStore
	tokenCache: ManagedIdentityTokenCache
	telemetry: LiveTelemetryTracker
	baseUrl: string
	stop: () => void
}

function jsonError(
	status: number,
	errorCode: string,
	message: string,
	extraHeaders?: HeadersInit,
): Response {
	return Response.json(
		{
			error: {
				code: errorCode,
				message,
			},
		},
		{ status, headers: extraHeaders },
	)
}

async function serveAdminStatic(url: URL, staticDir: string): Promise<Response> {
	const root = resolve(staticDir)
	const indexFile = resolve(root, 'index.html')
	if (url.pathname === '/auth/callback') {
		if (existsSync(indexFile)) {
			return new Response(Bun.file(indexFile), {
				headers: { 'content-type': 'text/html; charset=utf-8' },
			})
		}
		return new Response('Admin UI build not found. Run `bun run build` first.', { status: 404 })
	}

	let rawRel = url.pathname.replace(/^\/admin\/?/, '')
	try {
		rawRel = decodeURIComponent(rawRel)
	} catch {
		return new Response('Bad Request', { status: 400 })
	}
	if (rawRel.includes('..') || rawRel.includes('\0')) {
		return new Response('Forbidden', { status: 403 })
	}
	const relPath = rawRel || 'index.html'

	const candidate = resolve(root, relPath)
	if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
		return new Response('Forbidden', { status: 403 })
	}

	if (existsSync(candidate) && !relPath.endsWith('/')) {
		const file = Bun.file(candidate)
		if ((await file.exists()) && file.size >= 0) {
			return new Response(file)
		}
	}

	if (existsSync(indexFile)) {
		return new Response(Bun.file(indexFile), {
			headers: { 'content-type': 'text/html; charset=utf-8' },
		})
	}

	return new Response('Admin UI build not found. Run `bun run build` first.', { status: 404 })
}

export function createLarkyServer(options: LarkyServerOptions = {}): LarkyServerHandle {
	const env = options.env ?? (process.env as Record<string, string | undefined>)
	const dbPath = options.dbPath ?? env.LARKY_DB_PATH ?? './data/larky.db'
	const host = options.host ?? env.HOST ?? '127.0.0.1'
	const port = options.port ?? Number(env.PORT ?? 37071)
	const allowLoopbackUpstream =
		options.allowLoopbackUpstream ?? env.LARKY_ALLOW_LOOPBACK_UPSTREAM === 'true'
	const staticDir = options.staticDir
	const startedAtMs = Date.now()

	const journalMode =
		env.LARKY_SQLITE_JOURNAL_MODE?.trim().toUpperCase() === 'DELETE' ? 'DELETE' : 'WAL'
	const store = new SqliteStore(dbPath, { allowLoopbackUpstream, journalMode })
	store.seedFromEnv(env)

	const tokenCache =
		options.tokenCache ??
		new ManagedIdentityTokenCache({
			fetcher: options.tokenFetcher,
			defaultClientId: env.AZURE_CLIENT_ID,
		})
	const rateLimiter = new SlidingWindowRateLimiter()
	const telemetry = new LiveTelemetryTracker()
	telemetry.hydrateFromAuditLogs(store.listAuditLogs({ limit: 500 }))
	const streamClosers = new Set<() => void>()
	const registerStreamCloser = (closer: () => void) => {
		streamClosers.add(closer)
		return () => {
			streamClosers.delete(closer)
		}
	}
	const audit = new AuditLogger(
		store,
		options.auditWriteLine ? { writeLine: options.auditWriteLine } : undefined,
	)
	const adminAuth = new AdminAuthManager(options.adminToken ?? env.LARKY_ADMIN_TOKEN, {
		entra: loadEntraConfig(env),
		sessionSecret: env.LARKY_AUTH_SECRET ?? env.AUTH_SECRET,
		jwksFetcher: options.jwksFetcher,
	})
	const projectIdentityCache = new HexlyProjectIdentityCache({
		apiBase: resolveHexlyApiBase(env, allowLoopbackUpstream),
		defaultOwner: env.LARKY_HEXLY_DEFAULT_OWNER,
	})

	const server = Bun.serve<WsSessionData>({
		hostname: host,
		port,
		websocket: createWebSocketProxyHandler(audit, telemetry),
		async fetch(req, srv) {
			const url = new URL(req.url)
			const reqStart = performance.now()
			const requestId = randomUUID()

			// 1. Health / Liveness endpoints
			if ((url.pathname === '/healthz' || url.pathname === '/api/live') && req.method === 'GET') {
				const dbOk = store.ping()
				return Response.json(
					{
						ok: dbOk,
						status: dbOk ? 'ok' : 'degraded',
						version: LARKY_VERSION,
						uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
						db: dbOk ? 'ok' : 'error',
					},
					{ status: dbOk ? 200 : 503 },
				)
			}

			const settings = store.getSettings()
			const socketIp = srv.requestIP(req)?.address
			const sourceIp = extractClientIp(req, socketIp, settings.trustProxyHeaders)

			// 2. Admin API
			if (url.pathname === '/api/admin' || url.pathname.startsWith('/api/admin/')) {
				const adminHandler = options.adminHandler ?? handleAdminRequest
				const res = await adminHandler({
					req,
					url,
					store,
					auth: adminAuth,
					clientIp: sourceIp,
					env,
					startedAtMs,
					telemetry,
					rateLimiter,
					tokenCache,
					graphPhotoFetcher: options.graphPhotoFetcher ?? fetchEntraGraphPhoto,
					projectIdentityCache,
					registerStreamCloser,
				})
				const isConfigMutation =
					res.ok &&
					(req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE') &&
					url.pathname !== '/api/admin/auth/login' &&
					url.pathname !== '/api/admin/auth/logout' &&
					url.pathname !== '/api/admin/ip-rules/check'
				if (isConfigMutation && options.blobSync) {
					options.blobSync.scheduleSync(store)
				}
				return res
			}

			// 3. Root redirect & Admin UI static assets (including /auth/callback for Entra SPA)
			if (url.pathname === '/' && req.method === 'GET') {
				return Response.redirect(new URL('/admin/', url.origin).toString(), 302)
			}
			if (
				(url.pathname === '/admin' ||
					url.pathname.startsWith('/admin/') ||
					url.pathname === '/auth/callback') &&
				(req.method === 'GET' || req.method === 'HEAD')
			) {
				if (staticDir) {
					return serveAdminStatic(url, staticDir)
				}
				return new Response('Admin UI static directory is not configured', { status: 404 })
			}

			// 4. Gateway Proxy Pipeline (HTTP / SSE / Multipart / WebSocket)
			const metaProtocol = classifyRequestProtocolFromMeta(req.headers, url.searchParams)
			let requestedModel = extractModelFromRequestMeta(url, req.headers)
			const inboundKey = extractInboundApiKey(req.headers)
			let preReadBodyBytes: Uint8Array | undefined
			let inspectedOwner: string | null = null
			let inspectedRouteId: string | null = null

			let authz: GatewayAuthResult
			try {
				authz = await authorizeGatewayRequest({
					pathname: url.pathname,
					sourceIp,
					inboundKey,
					protocol: async (route, key) => {
						inspectedOwner = key.owner
						inspectedRouteId = route.id
						if (metaProtocol !== 'rest') return metaProtocol
						const method = req.method.toUpperCase()
						const hasBody = method !== 'GET' && method !== 'HEAD'
						if (!hasBody || !req.body) return 'rest'

						const hasRest = isProtocolAllowed('rest', route.protocols)
						const hasSse = isProtocolAllowed('sse', route.protocols)
						if (hasRest && hasSse) return 'rest'

						const lowerCt = (req.headers.get('content-type') ?? '').trim().toLowerCase()
						const couldBeJson =
							lowerCt === '' ||
							lowerCt.includes('application/json') ||
							lowerCt.includes('+json') ||
							lowerCt.startsWith('text/plain')
						if (!couldBeJson) return 'rest'

						try {
							const rawBytes = await readRequestBodyWithLimit(req, MAX_JSON_INSPECT_BYTES)
							preReadBodyBytes = rawBytes
							return isJsonStreamPayload(rawBytes) ? 'sse' : 'rest'
						} catch (err) {
							if (err instanceof PayloadInspectionLimitError && !hasRest && !hasSse) {
								return 'rest'
							}
							throw err
						}
					},
					routes: store.listRoutes(),
					keys: store.listKeys(),
					ipRules: store.listIpRules(),
					enforceIpAllowlist: settings.enforceIpAllowlist,
					rateLimiter,
				})
			} catch (err) {
				if (err instanceof PayloadInspectionLimitError) {
					const totalMs = Math.round(performance.now() - reqStart)
					audit.log({
						requestId,
						owner: inspectedOwner,
						routeId: inspectedRouteId,
						requestedModel,
						method: req.method,
						path: url.pathname,
						sourceIp,
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
						isWebSocket: false,
						errorCode: err.errorCode,
					})
					telemetry.recordImmediateEvent({
						kind: metaProtocol,
						owner: inspectedOwner,
						routeId: inspectedRouteId,
						requestedModel,
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
					})
					return jsonError(err.status, err.errorCode, err.message)
				}
				throw err
			}

			if (!authz.ok) {
				const deniedProtocol = authz.protocol ?? metaProtocol
				const totalMs = Math.round(performance.now() - reqStart)
				audit.log({
					requestId,
					owner: authz.owner,
					routeId: authz.routeId,
					requestedModel,
					method: req.method,
					path: url.pathname,
					sourceIp,
					statusCode: authz.status,
					upstreamLatencyMs: 0,
					totalMs,
					isWebSocket: deniedProtocol === 'websocket',
					errorCode: authz.errorCode,
				})
				telemetry.recordImmediateEvent({
					kind: deniedProtocol,
					owner: authz.owner,
					routeId: authz.routeId,
					requestedModel,
					statusCode: authz.status,
					upstreamLatencyMs: 0,
					totalMs,
				})
				const extraHeaders = authz.retryAfterSeconds
					? { 'retry-after': String(authz.retryAfterSeconds) }
					: undefined
				return jsonError(authz.status, authz.errorCode, authz.message, extraHeaders)
			}

			const wsRequested = authz.protocol === 'websocket'
			store.touchKeyLastUsed(authz.key.id)
			requestedModel = extractModelFromRequestMeta(url, req.headers, authz.forwardedPath)

			let credential: Awaited<ReturnType<typeof resolveUpstreamCredential>>
			try {
				credential = await resolveUpstreamCredential(authz.route.auth, tokenCache, env)
			} catch (err) {
				const totalMs = Math.round(performance.now() - reqStart)
				const errorCode =
					err instanceof MissingUpstreamSecretError
						? 'missing_upstream_secret'
						: 'token_acquisition_failed'
				audit.log({
					requestId,
					owner: authz.key.owner,
					routeId: authz.route.id,
					requestedModel,
					method: req.method,
					path: url.pathname,
					sourceIp,
					statusCode: 502,
					upstreamLatencyMs: 0,
					totalMs,
					isWebSocket: wsRequested,
					errorCode,
				})
				telemetry.recordImmediateEvent({
					kind: authz.protocol,
					owner: authz.key.owner,
					routeId: authz.route.id,
					requestedModel,
					statusCode: 502,
					upstreamLatencyMs: 0,
					totalMs,
				})
				return jsonError(502, errorCode, 'Failed to acquire upstream authentication credential')
			}

			// 4a. Bidirectional WebSocket upgrade
			if (wsRequested) {
				const mappedWsModel = authz.route.modelMappings.websocket ?? null
				const routeAllowedModels = authz.route.allowedModels ?? []
				const keyAllowedModels = authz.key.allowedModels ?? []
				const queryRewrite = rewriteQueryModel(url.search, mappedWsModel)
				if (queryRewrite.originalModel && !requestedModel) {
					requestedModel = queryRewrite.originalModel
				}

				const knownEffectiveModel = mappedWsModel ?? requestedModel
				if (
					knownEffectiveModel &&
					(!isModelAllowed(knownEffectiveModel, routeAllowedModels) ||
						!isModelAllowed(knownEffectiveModel, keyAllowedModels))
				) {
					const totalMs = Math.round(performance.now() - reqStart)
					audit.log({
						requestId,
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel,
						responseModel: mappedWsModel,
						method: req.method,
						path: url.pathname,
						sourceIp,
						statusCode: 403,
						upstreamLatencyMs: 0,
						totalMs,
						isWebSocket: true,
						errorCode: 'model_not_allowed',
					})
					telemetry.recordImmediateEvent({
						kind: 'websocket',
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel,
						responseModel: mappedWsModel,
						statusCode: 403,
						upstreamLatencyMs: 0,
						totalMs,
					})
					return jsonError(
						403,
						'model_not_allowed',
						`Model "${knownEffectiveModel}" is not allowed for this route or API key`,
					)
				}

				const upstreamUrl = buildUpstreamUrl(
					authz.route,
					authz.forwardedPath,
					queryRewrite.search,
					{
						isWebSocket: true,
						allowInsecureLoopback: allowLoopbackUpstream,
					},
				)
				const rawProtocols = req.headers.get('sec-websocket-protocol')
				const protocols = rawProtocols
					? rawProtocols
							.split(',')
							.map((p) => p.trim())
							.filter(Boolean)
					: []

				const upgradeHeaders = protocols[0] ? { 'sec-websocket-protocol': protocols[0] } : undefined

				const upgraded = srv.upgrade(req, {
					...(upgradeHeaders ? { headers: upgradeHeaders } : {}),
					data: {
						requestId,
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel,
						responseModel: mappedWsModel,
						mappedModel: mappedWsModel,
						routeAllowedModels,
						keyAllowedModels,
						inTextFramesSniffed: 0,
						outTextFramesSniffed: 0,
						sourceIp,
						path: url.pathname,
						upstreamUrl,
						upstreamHeaders: { [credential.headerName]: credential.headerValue },
						protocols,
						startedAt: reqStart,
						upstreamLatencyMs: 0,
						upstreamSocket: null,
						pendingFrames: [],
						logged: false,
					},
				})

				if (upgraded) return undefined
				return jsonError(400, 'ws_upgrade_failed', 'Failed to upgrade WebSocket connection')
			}

			// 4b. Zero-buffering HTTP / SSE / Multipart pass-through (with optional protocol model mapping & allowlist)
			const initialKind = authz.protocol
			const rawContentLength = Number(req.headers.get('content-length') ?? 0)
			const inboundBytes =
				Number.isFinite(rawContentLength) && rawContentLength > 0 ? rawContentLength : 0
			telemetry.openConnection({
				id: requestId,
				kind: initialKind,
				state: 'connecting',
				owner: authz.key.owner,
				routeId: authz.route.id,
				requestedModel,
				method: req.method,
				path: url.pathname,
				sourceIp,
				bytesIn: inboundBytes,
			})

			try {
				const {
					response,
					upstreamLatencyMs,
					requestedModel: resolvedRequestedModel,
					responseModel: headerModel,
				} = await proxyHttpRequest(req, {
					route: authz.route,
					forwardedPath: authz.forwardedPath,
					search: url.search,
					credential,
					requestedModel,
					keyAllowedModels: authz.key.allowedModels,
					allowInsecureLoopback: allowLoopbackUpstream,
					preReadBodyBytes,
					onRequestedModel(model) {
						if (!requestedModel) {
							requestedModel = model
							telemetry.updateConnection(requestId, { requestedModel: model })
							store.updateAuditLogModels(requestId, { requestedModel: model })
						}
					},
				})

				if (resolvedRequestedModel && !requestedModel) {
					requestedModel = resolvedRequestedModel
				}
				let responseModel = headerModel
				const finalKind = classifyResponseHttpKind(initialKind, response.headers)
				if (!isProtocolAllowed(finalKind, authz.route.protocols)) {
					await response.body?.cancel().catch(() => {})
					const totalMs = Math.round(performance.now() - reqStart)
					telemetry.updateConnection(requestId, { kind: finalKind })
					telemetry.closeConnection(requestId, {
						statusCode: 403,
						upstreamLatencyMs,
						totalMs,
						requestedModel,
						responseModel,
					})
					audit.log({
						requestId,
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel,
						responseModel,
						method: req.method,
						path: url.pathname,
						sourceIp,
						statusCode: 403,
						upstreamLatencyMs,
						totalMs,
						isWebSocket: false,
						errorCode: 'protocol_not_allowed',
					})
					return jsonError(
						403,
						'protocol_not_allowed',
						`Protocol "${finalKind}" is not allowed on this route`,
					)
				}
				telemetry.updateConnection(requestId, {
					kind: finalKind,
					state: 'streaming',
					upstreamLatencyMs,
					requestedModel,
					responseModel,
				})

				audit.log({
					requestId,
					owner: authz.key.owner,
					routeId: authz.route.id,
					requestedModel,
					responseModel,
					method: req.method,
					path: url.pathname,
					sourceIp,
					statusCode: response.status,
					upstreamLatencyMs,
					totalMs: Math.round(performance.now() - reqStart),
					isWebSocket: false,
					errorCode: response.status >= 400 ? 'upstream_http_error' : null,
				})

				return wrapResponseStreamForTelemetry(response, {
					onResponseModel(model) {
						if (!responseModel || responseModel !== model) {
							responseModel = model
							telemetry.updateConnection(requestId, { responseModel: model })
							store.updateAuditLogModels(requestId, { requestedModel, responseModel: model })
						}
					},
					onChunk(byteLength) {
						telemetry.recordTraffic(requestId, { framesOut: 1, bytesOut: byteLength })
					},
					onComplete() {
						telemetry.closeConnection(requestId, {
							statusCode: response.status,
							upstreamLatencyMs,
							totalMs: Math.round(performance.now() - reqStart),
							requestedModel,
							responseModel,
						})
					},
				})
			} catch (err) {
				const totalMs = Math.round(performance.now() - reqStart)
				if (err instanceof ModelPolicyError) {
					const deniedRequested = err.requestedModel ?? requestedModel
					telemetry.closeConnection(requestId, {
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
						requestedModel: deniedRequested,
						responseModel: err.effectiveModel,
					})
					audit.log({
						requestId,
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel: deniedRequested,
						responseModel: err.effectiveModel,
						method: req.method,
						path: url.pathname,
						sourceIp,
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
						isWebSocket: false,
						errorCode: err.errorCode,
					})
					return jsonError(err.status, err.errorCode, err.message)
				}
				if (err instanceof PayloadInspectionLimitError) {
					telemetry.closeConnection(requestId, {
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
						requestedModel,
					})
					audit.log({
						requestId,
						owner: authz.key.owner,
						routeId: authz.route.id,
						requestedModel,
						method: req.method,
						path: url.pathname,
						sourceIp,
						statusCode: err.status,
						upstreamLatencyMs: 0,
						totalMs,
						isWebSocket: false,
						errorCode: err.errorCode,
					})
					return jsonError(err.status, err.errorCode, err.message)
				}
				telemetry.closeConnection(requestId, {
					statusCode: 502,
					upstreamLatencyMs: 0,
					totalMs,
					requestedModel,
				})
				audit.log({
					requestId,
					owner: authz.key.owner,
					routeId: authz.route.id,
					requestedModel,
					method: req.method,
					path: url.pathname,
					sourceIp,
					statusCode: 502,
					upstreamLatencyMs: 0,
					totalMs,
					isWebSocket: false,
					errorCode: 'upstream_unreachable',
				})
				return jsonError(502, 'upstream_unreachable', 'Upstream service unreachable')
			}
		},
	})

	const baseUrl = `http://${host}:${server.port}`

	return {
		server,
		store,
		tokenCache,
		telemetry,
		baseUrl,
		stop() {
			for (const close of Array.from(streamClosers)) {
				close()
			}
			streamClosers.clear()
			telemetry.closeAllSubscribers()
			server.stop(true)
			store.close()
		},
	}
}
