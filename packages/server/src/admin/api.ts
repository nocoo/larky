import {
	type AdminOverviewResponse,
	type AdminSessionUser,
	evaluateIpAccess,
	type GatewayRoute,
	type GatewayRouteInput,
	type GatewaySettings,
	type IpRuleInput,
	type ProxyKeyCreateInput,
	type ProxyKeyUpdateInput,
} from '@larky/shared'

import type { SqliteStore } from '../db/store.ts'
import { type AdminRequestContext, LARKY_VERSION } from '../server.ts'

function enrichUserAvatar(
	store: SqliteStore,
	user: AdminSessionUser | null,
): AdminSessionUser | null {
	if (!user) return null
	const avatar = user.oid ? store.getAdminAvatar(user.oid) : null
	return {
		...user,
		avatarUrl: avatar ? `/api/admin/auth/avatar?v=${encodeURIComponent(avatar.updatedAt)}` : null,
	}
}

function errorResponse(status: number, code: string, message: string): Response {
	return Response.json({ error: { code, message } }, { status })
}

async function parseJsonBody<T>(
	req: Request,
): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	try {
		const data = (await req.json()) as T
		if (data === null || typeof data !== 'object') {
			return { ok: false, res: errorResponse(400, 'invalid_json', 'JSON object body expected') }
		}
		return { ok: true, data }
	} catch {
		return { ok: false, res: errorResponse(400, 'invalid_json', 'Malformed JSON body') }
	}
}

function isUniqueConstraintError(err: unknown): boolean {
	if (!(err instanceof Error)) return false
	return /UNIQUE constraint failed/i.test(err.message)
}

function mapMutationError(err: unknown): Response {
	if (isUniqueConstraintError(err)) {
		return errorResponse(409, 'conflict', 'A record with the same unique key already exists')
	}
	const message = err instanceof Error ? err.message : 'Invalid request payload'
	return errorResponse(400, 'validation_error', message)
}

function computeEnvSecretStatus(
	routes: readonly GatewayRoute[],
	env: Record<string, string | undefined>,
): Record<string, boolean> {
	const status: Record<string, boolean> = {}
	for (const route of routes) {
		if (route.auth.kind === 'upstream_key') {
			status[route.auth.secretEnv] = Boolean(env[route.auth.secretEnv]?.trim())
		}
	}
	return status
}

function isSecureRequest(req: Request, url: URL): boolean {
	return url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'
}

export async function handleAdminRequest(ctx: AdminRequestContext): Promise<Response> {
	const {
		req,
		url,
		store,
		auth,
		clientIp,
		env,
		startedAtMs,
		telemetry,
		rateLimiter,
		tokenCache,
		graphPhotoFetcher,
		projectIdentityCache,
		registerStreamCloser,
	} = ctx
	const method = req.method.toUpperCase()
	const subPath = url.pathname.replace(/^\/api\/admin\/?/, '')
	const segments = subPath ? subPath.split('/').filter(Boolean) : []

	// ---- Public Admin Auth Endpoints ----
	if (segments[0] === 'auth' && segments[1] === 'status' && method === 'GET') {
		const forwardedProto = req.headers.get('x-forwarded-proto')?.trim()
		const forwardedHost =
			req.headers.get('x-forwarded-host')?.trim() ?? req.headers.get('host')?.trim()
		const inferredOrigin =
			forwardedHost && (forwardedProto === 'https' || forwardedProto === 'http')
				? `${forwardedProto}://${forwardedHost}`
				: url.origin
		return Response.json({
			authRequired: auth.isAuthRequired(),
			authenticated: auth.isAuthenticated(req),
			mode: auth.getMode(),
			entra: auth.getPublicEntraConfig(inferredOrigin),
			user: enrichUserAvatar(store, auth.getSessionUser(req)),
		})
	}

	if (
		segments[0] === 'auth' &&
		segments[1] === 'entra' &&
		segments[2] === 'session' &&
		method === 'POST'
	) {
		const body = await parseJsonBody<{ id_token?: string; access_token?: string }>(req)
		if (!body.ok) return body.res
		const idToken = body.data.id_token?.trim() ?? ''
		if (!idToken) {
			return errorResponse(400, 'missing_id_token', 'Missing Microsoft Entra ID token')
		}

		const result = await auth.verifyEntraLogin(idToken, req.headers.get('origin'))
		if (!result.ok) {
			return errorResponse(result.status, result.code, result.message)
		}

		const accessToken = body.data.access_token?.trim() ?? ''
		if (accessToken && result.user.oid) {
			const photo = await graphPhotoFetcher(accessToken)
			if (photo) {
				store.saveAdminAvatar(result.user.oid, photo.contentType, photo.data)
			}
		}

		const headers = new Headers()
		headers.set('set-cookie', auth.createSessionCookie(isSecureRequest(req, url), result.user))
		return Response.json(
			{ ok: true, user: enrichUserAvatar(store, result.user) },
			{ status: 200, headers },
		)
	}

	if (segments[0] === 'auth' && segments[1] === 'login' && method === 'POST') {
		const body = await parseJsonBody<{ token?: string }>(req)
		if (!body.ok) return body.res

		if (!auth.verifyToken(body.data.token ?? '')) {
			return errorResponse(401, 'invalid_admin_token', 'Invalid admin access token')
		}

		const headers = new Headers()
		if (auth.isAuthRequired()) {
			headers.set('set-cookie', auth.createSessionCookie(isSecureRequest(req, url)))
		}
		return Response.json({ ok: true }, { status: 200, headers })
	}

	if (segments[0] === 'auth' && segments[1] === 'logout' && method === 'POST') {
		const headers = new Headers()
		headers.set('set-cookie', auth.clearSessionCookie(isSecureRequest(req, url)))
		return Response.json({ ok: true }, { status: 200, headers })
	}

	// ---- Require Admin Authentication Beyond This Point ----
	if (!auth.isAuthenticated(req)) {
		return errorResponse(401, 'admin_unauthorized', 'Admin authentication required')
	}

	// ---- Authenticated Admin Avatar (Entra Graph Photo) ----
	if (segments[0] === 'auth' && segments[1] === 'avatar' && segments.length === 2) {
		const sessionUser = auth.getSessionUser(req)
		if (!sessionUser?.oid) {
			return errorResponse(404, 'avatar_not_found', 'No user avatar available')
		}
		if (method === 'GET') {
			const avatar = store.getAdminAvatar(sessionUser.oid)
			if (!avatar) {
				return errorResponse(404, 'avatar_not_found', 'User avatar not stored')
			}
			return new Response(new Uint8Array(avatar.data), {
				status: 200,
				headers: {
					'content-type': avatar.contentType,
					'cache-control': 'private, max-age=3600',
				},
			})
		}
		if (method === 'POST') {
			const body = await parseJsonBody<{ access_token?: string }>(req)
			if (!body.ok) return body.res
			const accessToken = body.data.access_token?.trim() ?? ''
			if (!accessToken) {
				return errorResponse(400, 'missing_access_token', 'Missing Microsoft Graph access token')
			}
			const photo = await graphPhotoFetcher(accessToken)
			if (!photo) {
				return Response.json({ ok: false, avatarUrl: null })
			}
			const saved = store.saveAdminAvatar(sessionUser.oid, photo.contentType, photo.data)
			return Response.json({
				ok: true,
				avatarUrl: `/api/admin/auth/avatar?v=${encodeURIComponent(saved.updatedAt)}`,
			})
		}
	}

	// ---- Overview ----
	if (segments[0] === 'overview' && segments.length === 1 && method === 'GET') {
		const routes = store.listRoutes()
		const keys = store.listKeys()
		const ipRules = store.listIpRules()
		const stats = store.get24hStats()
		const payload: AdminOverviewResponse = {
			version: LARKY_VERSION,
			uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
			clientIp,
			settings: store.getSettings(),
			counts: {
				routesTotal: routes.length,
				routesEnabled: routes.filter((r) => r.enabled).length,
				keysTotal: keys.length,
				keysEnabled: keys.filter((k) => k.enabled).length,
				ipRulesTotal: ipRules.length,
				ipAllowEnabled: ipRules.filter((r) => r.enabled && r.mode === 'allow').length,
				ipDenyEnabled: ipRules.filter((r) => r.enabled && r.mode === 'deny').length,
				requests24h: stats.requests24h,
				errors24h: stats.errors24h,
				wsSessions24h: stats.wsSessions24h,
				avgLatencyMs: stats.avgLatencyMs,
			},
			envSecretStatus: computeEnvSecretStatus(routes, env),
			observedModels: store.get24hObservedModels(),
			recentLogs: store.listAuditLogs({ limit: 20 }),
		}
		return Response.json(payload)
	}

	// ---- Real-Time Connections & Live Telemetry ----
	if (segments[0] === 'live' && method === 'GET') {
		const buildSnapshot = () =>
			telemetry.getSnapshot({
				routes: store.listRoutes(),
				keys: store.listKeys(),
				rateLimiter,
				tokenCache,
				startedAtMs,
			})

		if (segments.length === 1) {
			return Response.json(buildSnapshot())
		}

		if (segments.length === 2 && segments[1] === 'stream') {
			const encoder = new TextEncoder()
			let cleanup: (() => void) | null = null

			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					let closed = false
					const sendSnapshot = () => {
						if (closed) return
						try {
							const data = JSON.stringify(buildSnapshot())
							controller.enqueue(encoder.encode(`event: snapshot\ndata: ${data}\n\n`))
						} catch {
							closeStream()
						}
					}

					const closeStream = () => {
						if (closed) return
						closed = true
						clearInterval(heartbeat)
						unsubscribe()
						unregisterCloser()
						req.signal.removeEventListener('abort', closeStream)
						try {
							controller.close()
						} catch {
							// Stream already closed
						}
					}

					const unsubscribe = telemetry.subscribe(sendSnapshot)
					const unregisterCloser = registerStreamCloser(closeStream)
					const heartbeat = setInterval(sendSnapshot, 2000)
					req.signal.addEventListener('abort', closeStream)
					cleanup = closeStream

					sendSnapshot()
				},
				cancel() {
					cleanup?.()
				},
			})

			return new Response(stream, {
				headers: {
					'content-type': 'text/event-stream; charset=utf-8',
					'cache-control': 'no-cache, no-transform',
					connection: 'keep-alive',
					'x-accel-buffering': 'no',
				},
			})
		}
	}

	// ---- Models / Routes CRUD ----
	if (segments[0] === 'routes') {
		if (segments.length === 1 && method === 'GET') {
			const routes = store.listRoutes()
			return Response.json({
				routes,
				envSecretStatus: computeEnvSecretStatus(routes, env),
				observedModels: store.get24hObservedModels(),
			})
		}

		if (segments.length === 1 && method === 'POST') {
			const body = await parseJsonBody<GatewayRouteInput>(req)
			if (!body.ok) return body.res
			try {
				const route = store.createRoute(body.data)
				return Response.json({ route }, { status: 201 })
			} catch (err) {
				return mapMutationError(err)
			}
		}

		if (segments.length === 2 && segments[1]) {
			const routeId = decodeURIComponent(segments[1])
			if (method === 'PATCH') {
				const body = await parseJsonBody<Partial<GatewayRouteInput>>(req)
				if (!body.ok) return body.res
				try {
					const route = store.updateRoute(routeId, body.data)
					if (!route) return errorResponse(404, 'not_found', 'Route not found')
					return Response.json({ route })
				} catch (err) {
					return mapMutationError(err)
				}
			}

			if (method === 'DELETE') {
				const deleted = store.deleteRoute(routeId)
				if (!deleted) return errorResponse(404, 'not_found', 'Route not found')
				return Response.json({ deleted: true })
			}
		}
	}

	// ---- Proxy API Keys CRUD + Rotate ----
	if (segments[0] === 'keys') {
		if (segments.length === 1 && method === 'GET') {
			return Response.json({ keys: store.listKeys() })
		}

		if (segments.length === 1 && method === 'POST') {
			const body = await parseJsonBody<ProxyKeyCreateInput>(req)
			if (!body.ok) return body.res
			try {
				const result = store.createKey(body.data)
				return Response.json(result, { status: 201 })
			} catch (err) {
				return mapMutationError(err)
			}
		}

		if (segments.length === 2 && segments[1]) {
			const keyId = decodeURIComponent(segments[1])
			if (method === 'PATCH') {
				const body = await parseJsonBody<ProxyKeyUpdateInput>(req)
				if (!body.ok) return body.res
				try {
					const key = store.updateKey(keyId, body.data)
					if (!key) return errorResponse(404, 'not_found', 'API key not found')
					return Response.json({ key })
				} catch (err) {
					return mapMutationError(err)
				}
			}

			if (method === 'DELETE') {
				const deleted = store.deleteKey(keyId)
				if (!deleted) return errorResponse(404, 'not_found', 'API key not found')
				return Response.json({ deleted: true })
			}
		}

		if (segments.length === 3 && segments[1] && segments[2] === 'rotate' && method === 'POST') {
			const keyId = decodeURIComponent(segments[1])
			const rotated = store.rotateKey(keyId)
			if (!rotated) return errorResponse(404, 'not_found', 'API key not found')
			return Response.json(rotated)
		}
	}

	// ---- IP Rules CRUD + Check ----
	if (segments[0] === 'ip-rules') {
		if (segments.length === 1 && method === 'GET') {
			return Response.json({
				rules: store.listIpRules(),
				settings: store.getSettings(),
				clientIp,
			})
		}

		if (segments.length === 1 && method === 'POST') {
			const body = await parseJsonBody<IpRuleInput>(req)
			if (!body.ok) return body.res
			try {
				const rule = store.createIpRule(body.data)
				return Response.json({ rule }, { status: 201 })
			} catch (err) {
				return mapMutationError(err)
			}
		}

		if (segments.length === 2 && segments[1] === 'check' && method === 'POST') {
			const body = await parseJsonBody<{ ip?: string }>(req)
			if (!body.ok) return body.res
			const targetIp = (body.data.ip ?? '').trim()
			const result = evaluateIpAccess(
				targetIp,
				store.listIpRules(),
				store.getSettings().enforceIpAllowlist,
			)
			return Response.json(result)
		}

		if (segments.length === 2 && segments[1]) {
			const ruleId = decodeURIComponent(segments[1])
			if (method === 'PATCH') {
				const body = await parseJsonBody<Partial<IpRuleInput>>(req)
				if (!body.ok) return body.res
				try {
					const rule = store.updateIpRule(ruleId, body.data)
					if (!rule) return errorResponse(404, 'not_found', 'IP rule not found')
					return Response.json({ rule })
				} catch (err) {
					return mapMutationError(err)
				}
			}

			if (method === 'DELETE') {
				const deleted = store.deleteIpRule(ruleId)
				if (!deleted) return errorResponse(404, 'not_found', 'IP rule not found')
				return Response.json({ deleted: true })
			}
		}
	}

	// ---- Settings ----
	if (segments[0] === 'settings' && segments.length === 1) {
		if (method === 'GET') {
			return Response.json({ settings: store.getSettings() })
		}
		if (method === 'PATCH') {
			const body = await parseJsonBody<Partial<GatewaySettings>>(req)
			if (!body.ok) return body.res
			try {
				const settings = store.updateSettings(body.data)
				return Response.json({ settings })
			} catch (err) {
				return mapMutationError(err)
			}
		}
	}

	// ---- Audit Logs ----
	if (segments[0] === 'audit-logs' && segments.length === 1 && method === 'GET') {
		const owner = url.searchParams.get('owner') || undefined
		const routeId = url.searchParams.get('routeId') || undefined
		const wsParam = url.searchParams.get('isWebSocket')
		const isWebSocket = wsParam === 'true' ? true : wsParam === 'false' ? false : undefined
		const statusMinRaw = url.searchParams.get('statusMin')
		const statusMin = statusMinRaw ? Number(statusMinRaw) : undefined
		const limitRaw = url.searchParams.get('limit')
		const limit = limitRaw ? Number(limitRaw) : undefined

		const logs = store.listAuditLogs({
			owner,
			routeId,
			isWebSocket,
			statusMin: Number.isFinite(statusMin) ? statusMin : undefined,
			limit: Number.isFinite(limit) ? limit : undefined,
		})
		return Response.json({ logs })
	}

	// ---- Hexly Caller Project Identity Lookup ----
	if (
		segments[0] === 'projects' &&
		method === 'GET' &&
		(segments.length === 2 || segments.length === 3)
	) {
		const caller =
			segments.length === 3
				? `${decodeURIComponent(segments[1] ?? '')}/${decodeURIComponent(segments[2] ?? '')}`
				: decodeURIComponent(segments[1] ?? '')
		const project = await projectIdentityCache.lookup(caller)
		return Response.json({ project })
	}

	return errorResponse(404, 'not_found', 'Admin API endpoint not found')
}
