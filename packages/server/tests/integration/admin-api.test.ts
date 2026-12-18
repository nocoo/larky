import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type {
	AdminAuthStatus,
	AdminLiveTelemetryResponse,
	AdminOverviewResponse,
	AuditLogEntry,
	GatewayRoute,
	IpCheckResult,
	IpRule,
	ProxyKeyCreateResult,
	ProxyKeyRecord,
} from '@larky/shared'

import { createLarkyServer, type LarkyServerHandle } from '../../src/server.ts'

describe('Admin REST API & Live Gateway Hot-Reload integration', () => {
	let upstream: ReturnType<typeof Bun.serve>
	let gateway: LarkyServerHandle
	let staticDir: string
	let sessionCookie = ''
	const ADMIN_TOKEN = 'test-admin-secret-999'

	beforeAll(() => {
		staticDir = mkdtempSync(join(tmpdir(), 'larky-web-'))
		writeFileSync(join(staticDir, 'index.html'), '<!doctype html><div id="root">larky-spa</div>')

		upstream = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch(req) {
				return Response.json({
					ok: true,
					auth: req.headers.get('authorization'),
					path: new URL(req.url).pathname,
				})
			},
		})

		gateway = createLarkyServer({
			host: '127.0.0.1',
			port: 0,
			dbPath: ':memory:',
			staticDir,
			adminToken: ADMIN_TOKEN,
			allowLoopbackUpstream: true,
			env: {
				DEMO_MAAS_KEY: 'top-secret-maas-value',
			},
			tokenFetcher: async (scope) => ({
				token: `mi-tok-${scope}`,
				expiresOnTimestamp: Date.now() + 600_000,
			}),
			auditWriteLine: () => {},
		})
	})

	afterAll(() => {
		gateway.stop()
		upstream.stop(true)
		rmSync(staticDir, { recursive: true, force: true })
	})

	test('redirects / to /admin/, serves SPA routes, and blocks path traversal', async () => {
		const rootRes = await fetch(`${gateway.baseUrl}/`, { redirect: 'manual' })
		expect(rootRes.status).toBe(302)
		expect(rootRes.headers.get('location')).toContain('/admin/')

		const spaRes = await fetch(`${gateway.baseUrl}/admin/models`)
		expect(spaRes.status).toBe(200)
		expect(await spaRes.text()).toContain('larky-spa')

		const callbackRes = await fetch(`${gateway.baseUrl}/auth/callback`)
		expect(callbackRes.status).toBe(200)
		expect(await callbackRes.text()).toContain('larky-spa')

		const traversalRes = await fetch(`${gateway.baseUrl}/admin/assets/..%2f..%2fpackage.json`)
		expect(traversalRes.status).toBe(403)
	})

	test('enforces admin authentication when LARKY_ADMIN_TOKEN is set and supports cookie login', async () => {
		const statusRes = await fetch(`${gateway.baseUrl}/api/admin/auth/status`)
		expect(statusRes.status).toBe(200)
		expect((await statusRes.json()) as AdminAuthStatus).toEqual({
			authRequired: true,
			authenticated: false,
			mode: 'token',
			entra: null,
			user: null,
		})

		const unauthOverview = await fetch(`${gateway.baseUrl}/api/admin/overview`)
		expect(unauthOverview.status).toBe(401)

		const badLogin = await fetch(`${gateway.baseUrl}/api/admin/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ token: 'wrong-token' }),
		})
		expect(badLogin.status).toBe(401)

		const goodLogin = await fetch(`${gateway.baseUrl}/api/admin/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ token: ADMIN_TOKEN }),
		})
		expect(goodLogin.status).toBe(200)
		const rawCookie = goodLogin.headers.get('set-cookie') ?? ''
		expect(rawCookie).toContain('larky_admin_session=')
		sessionCookie = rawCookie.split(';')[0] ?? ''

		const authedStatus = await fetch(`${gateway.baseUrl}/api/admin/auth/status`, {
			headers: { cookie: sessionCookie },
		})
		expect((await authedStatus.json()) as AdminAuthStatus).toEqual({
			authRequired: true,
			authenticated: true,
			mode: 'token',
			entra: null,
			user: null,
		})
	})

	test('manages models/routes, API keys (create + rotate), and IP rules with instant gateway effect', async () => {
		const headers = {
			cookie: sessionCookie,
			'content-type': 'application/json',
		}

		// 1. Create a model route via Admin API
		const createRouteRes = await fetch(`${gateway.baseUrl}/api/admin/routes`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				id: 'gpt4o',
				name: 'Azure OpenAI GPT-4o',
				modelName: 'gpt-4o',
				prefix: '/openai',
				upstreamHost: `127.0.0.1:${upstream.port}`,
				stripPrefix: true,
				auth: { kind: 'entra_mi', scope: 'https://cognitiveservices.azure.com/.default' },
				protocols: ['rest', 'sse'],
			}),
		})
		expect(createRouteRes.status).toBe(201)
		const { route } = (await createRouteRes.json()) as { route: GatewayRoute }
		expect(route.id).toBe('gpt4o')

		// Duplicate prefix rejected with 409
		const dupRouteRes = await fetch(`${gateway.baseUrl}/api/admin/routes`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				name: 'Duplicate',
				prefix: '/openai',
				upstreamHost: `127.0.0.1:${upstream.port}`,
				auth: { kind: 'upstream_key', secretEnv: 'DEMO_MAAS_KEY', headerMode: 'api-key' },
			}),
		})
		expect(dupRouteRes.status).toBe(409)

		// Add a second route referencing env secret to verify envSecretStatus never leaks value
		const maasRouteRes = await fetch(`${gateway.baseUrl}/api/admin/routes`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				id: 'maas-demo',
				name: 'Demo MaaS',
				prefix: '/maas',
				upstreamHost: `127.0.0.1:${upstream.port}`,
				auth: { kind: 'upstream_key', secretEnv: 'DEMO_MAAS_KEY', headerMode: 'api-key' },
			}),
		})
		expect(maasRouteRes.status).toBe(201)

		// 2. Create a Proxy API Key via Admin API
		const createKeyRes = await fetch(`${gateway.baseUrl}/api/admin/keys`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				name: 'Speedo Workbench',
				owner: 'speedo-dev',
				allowedRoutes: ['gpt4o'],
				rpmLimit: 60,
			}),
		})
		expect(createKeyRes.status).toBe(201)
		const createdKey = (await createKeyRes.json()) as ProxyKeyCreateResult
		expect(createdKey.plaintextKey.startsWith('lky_')).toBe(true)

		// List keys must NEVER return plaintextKey
		const listKeysRes = await fetch(`${gateway.baseUrl}/api/admin/keys`, { headers })
		const listKeysBody = (await listKeysRes.json()) as { keys: ProxyKeyRecord[] }
		expect(listKeysBody.keys).toHaveLength(1)
		expect(JSON.stringify(listKeysBody)).not.toContain(createdKey.plaintextKey)

		// 3. Immediately call the live gateway using the newly created route + key
		const liveCall1 = await fetch(`${gateway.baseUrl}/openai/v1/chat/completions`, {
			headers: { 'api-key': createdKey.plaintextKey },
		})
		expect(liveCall1.status).toBe(200)

		// 4. Rotate key -> old key rejected immediately, new key accepted
		const rotateRes = await fetch(`${gateway.baseUrl}/api/admin/keys/${createdKey.key.id}/rotate`, {
			method: 'POST',
			headers,
		})
		expect(rotateRes.status).toBe(200)
		const rotated = (await rotateRes.json()) as ProxyKeyCreateResult
		expect(rotated.plaintextKey).not.toBe(createdKey.plaintextKey)

		const oldKeyCall = await fetch(`${gateway.baseUrl}/openai/v1/chat/completions`, {
			headers: { 'api-key': createdKey.plaintextKey },
		})
		expect(oldKeyCall.status).toBe(401)

		const newKeyCall = await fetch(`${gateway.baseUrl}/openai/v1/chat/completions`, {
			headers: { 'api-key': rotated.plaintextKey },
		})
		expect(newKeyCall.status).toBe(200)

		// 5. Create IP deny rule & verify live check + live gateway enforcement
		const createIpRes = await fetch(`${gateway.baseUrl}/api/admin/ip-rules`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				cidr: '203.0.113.88',
				label: 'Blocked Runner',
				mode: 'deny',
			}),
		})
		expect(createIpRes.status).toBe(201)
		const { rule } = (await createIpRes.json()) as { rule: IpRule }
		expect(rule.cidr).toBe('203.0.113.88/32')

		const checkIpRes = await fetch(`${gateway.baseUrl}/api/admin/ip-rules/check`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ ip: '203.0.113.88' }),
		})
		expect(checkIpRes.status).toBe(200)
		const ipCheck = (await checkIpRes.json()) as IpCheckResult
		expect(ipCheck.allowed).toBe(false)
		expect(ipCheck.reason).toBe('denied_by_rule')

		const deniedGatewayCall = await fetch(`${gateway.baseUrl}/openai/v1/chat/completions`, {
			headers: {
				'api-key': rotated.plaintextKey,
				'x-forwarded-for': '203.0.113.88',
			},
		})
		expect(deniedGatewayCall.status).toBe(403)

		// 6. Overview & Audit logs reflect live activity without leaking secrets
		const overviewRes = await fetch(`${gateway.baseUrl}/api/admin/overview`, { headers })
		expect(overviewRes.status).toBe(200)
		const overview = (await overviewRes.json()) as AdminOverviewResponse
		expect(overview.counts.routesTotal).toBe(2)
		expect(overview.counts.keysTotal).toBe(1)
		expect(overview.counts.ipRulesTotal).toBe(1)
		expect(overview.counts.requests24h).toBeGreaterThanOrEqual(4)
		expect(overview.envSecretStatus).toEqual({ DEMO_MAAS_KEY: true })
		expect(JSON.stringify(overview)).not.toContain('top-secret-maas-value')

		const logsRes = await fetch(`${gateway.baseUrl}/api/admin/audit-logs?owner=speedo-dev`, {
			headers,
		})
		const logsBody = (await logsRes.json()) as { logs: AuditLogEntry[] }
		expect(logsBody.logs.length).toBeGreaterThanOrEqual(2)

		// 7. Update settings and delete resources cleanly
		const settingsRes = await fetch(`${gateway.baseUrl}/api/admin/settings`, {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ enforceIpAllowlist: true, auditLogRetention: 500 }),
		})
		expect(settingsRes.status).toBe(200)

		expect(
			(
				await fetch(`${gateway.baseUrl}/api/admin/ip-rules/${rule.id}`, {
					method: 'DELETE',
					headers,
				})
			).status,
		).toBe(200)
		expect(
			(
				await fetch(`${gateway.baseUrl}/api/admin/keys/${createdKey.key.id}`, {
					method: 'DELETE',
					headers,
				})
			).status,
		).toBe(200)
		expect(
			(await fetch(`${gateway.baseUrl}/api/admin/routes/gpt4o`, { method: 'DELETE', headers }))
				.status,
		).toBe(200)
	})

	test('verifies Entra SPA ID tokens via JWKS and restricts access to allowed admin principals', async () => {
		const CLIENT_ID = '11111111-1111-4111-8111-111111111111'
		const TENANT_ID = '22222222-2222-4222-8222-222222222222'
		const ALLOWED_OID = '33333333-3333-4333-8333-333333333333'
		const pair = await crypto.subtle.generateKey(
			{
				name: 'RSASSA-PKCS1-v1_5',
				modulusLength: 2048,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: 'SHA-256',
			},
			true,
			['sign', 'verify'],
		)
		const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Record<string, unknown>
		jwk.kid = 'entra-int-kid'

		const sign = async (payload: Record<string, unknown>) => {
			const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'entra-int-kid' })).toString(
				'base64url',
			)
			const b = Buffer.from(JSON.stringify(payload)).toString('base64url')
			const sig = new Uint8Array(
				await crypto.subtle.sign(
					'RSASSA-PKCS1-v1_5',
					pair.privateKey,
					new TextEncoder().encode(`${h}.${b}`),
				),
			)
			return `${h}.${b}.${Buffer.from(sig).toString('base64url')}`
		}

		const fakeJpeg = new Uint8Array(64).fill(0xff)
		const entraServer = createLarkyServer({
			host: '127.0.0.1',
			port: 0,
			dbPath: ':memory:',
			env: {
				AUTH_MICROSOFT_ENTRA_ID_ID: CLIENT_ID,
				AUTH_MICROSOFT_ENTRA_ID_TENANT_ID: TENANT_ID,
				LARKY_ADMIN_ALLOWED_OIDS: ALLOWED_OID,
				LARKY_AUTH_SECRET: 'entra-int-secret',
			},
			jwksFetcher: async () => ({ keys: [jwk] }),
			graphPhotoFetcher: async (token) =>
				token === 'graph-user-read-token' ? { contentType: 'image/jpeg', data: fakeJpeg } : null,
			auditWriteLine: () => {},
		})

		try {
			const status = (await (
				await fetch(`${entraServer.baseUrl}/api/admin/auth/status`)
			).json()) as AdminAuthStatus
			expect(status.mode).toBe('entra')
			expect(status.entra?.clientId).toBe(CLIENT_ID)
			expect(status.entra?.redirectUri).toBe(`${entraServer.baseUrl}/auth/callback`)

			const nowSec = Math.floor(Date.now() / 1000)
			const unauthorizedJwt = await sign({
				iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
				aud: CLIENT_ID,
				tid: TENANT_ID,
				oid: '99999999-9999-9999-9999-999999999999',
				preferred_username: 'intruder@example.com',
				exp: nowSec + 3600,
			})
			const deniedRes = await fetch(`${entraServer.baseUrl}/api/admin/auth/entra/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id_token: unauthorizedJwt }),
			})
			expect(deniedRes.status).toBe(403)

			const validJwt = await sign({
				iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
				aud: CLIENT_ID,
				tid: TENANT_ID,
				oid: ALLOWED_OID,
				preferred_username: 'admin@example.com',
				name: 'Example Admin',
				exp: nowSec + 3600,
			})
			const okRes = await fetch(`${entraServer.baseUrl}/api/admin/auth/entra/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id_token: validJwt, access_token: 'graph-user-read-token' }),
			})
			expect(okRes.status).toBe(200)
			const cookie = (okRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''

			const authedStatus = (await (
				await fetch(`${entraServer.baseUrl}/api/admin/auth/status`, {
					headers: { cookie },
				})
			).json()) as AdminAuthStatus
			expect(authedStatus.authenticated).toBe(true)
			expect(authedStatus.user?.email).toBe('admin@example.com')
			expect(authedStatus.user?.avatarUrl).toContain('/api/admin/auth/avatar?v=')

			const avatarRes = await fetch(`${entraServer.baseUrl}/api/admin/auth/avatar`, {
				headers: { cookie },
			})
			expect(avatarRes.status).toBe(200)
			expect(avatarRes.headers.get('content-type')).toBe('image/jpeg')
			expect((await avatarRes.arrayBuffer()).byteLength).toBe(64)

			const overviewRes = await fetch(`${entraServer.baseUrl}/api/admin/overview`, {
				headers: { cookie },
			})
			expect(overviewRes.status).toBe(200)
		} finally {
			entraServer.stop()
		}
	})

	test('serves live telemetry snapshot and SSE stream with real active connections', async () => {
		const unauthLive = await fetch(`${gateway.baseUrl}/api/admin/live`)
		expect(unauthLive.status).toBe(401)

		const liveRes = await fetch(`${gateway.baseUrl}/api/admin/live`, {
			headers: { cookie: sessionCookie },
		})
		expect(liveRes.status).toBe(200)
		const snapshot = (await liveRes.json()) as AdminLiveTelemetryResponse
		expect(snapshot.series.length).toBe(30)
		expect(snapshot.summary.requestsWindow).toBeGreaterThanOrEqual(1)
		expect(snapshot.protocols).toHaveLength(4)
		expect(snapshot.statuses).toHaveLength(4)

		const abort = new AbortController()
		const streamRes = await fetch(`${gateway.baseUrl}/api/admin/live/stream`, {
			headers: { cookie: sessionCookie },
			signal: abort.signal,
		})
		expect(streamRes.status).toBe(200)
		expect(streamRes.headers.get('content-type')).toContain('text/event-stream')
		const reader = streamRes.body?.getReader()
		expect(reader).toBeTruthy()
		if (!reader) throw new Error('Expected SSE reader')
		const first = await reader.read()
		const chunkText = new TextDecoder().decode(first.value)
		expect(chunkText).toContain('event: snapshot')
		expect(chunkText).toContain('"activeConnections"')
		abort.abort()
		await reader.cancel().catch(() => {})
	})
})
