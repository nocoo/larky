import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openUpstreamWebSocket } from '../../src/gateway/ws-proxy.ts'
import { createLarkyServer, type LarkyServerHandle } from '../../src/server.ts'

describe('Gateway route protocol allowlist enforcement (LARKY-001)', () => {
	let tmpDir: string
	let dbPath: string
	let upstream: ReturnType<typeof Bun.serve>
	let gateway: LarkyServerHandle
	let proxyKey: string
	let tokenFetchCalls: string[] = []
	let upstreamHttpHits = 0
	let upstreamWsUpgrades = 0

	beforeAll(() => {
		tmpDir = mkdtempSync(join(tmpdir(), 'larky-proto-test-'))
		dbPath = join(tmpDir, 'larky.db')

		upstream = Bun.serve<{ id: number }>({
			port: 0,
			hostname: '127.0.0.1',
			async fetch(req, server) {
				const url = new URL(req.url)
				if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
					upstreamWsUpgrades++
					const upgraded = server.upgrade(req, { data: { id: upstreamWsUpgrades } })
					return upgraded ? undefined : new Response('upgrade failed', { status: 426 })
				}

				upstreamHttpHits++

				if (url.pathname === '/v1/stream-always') {
					return new Response('data: hi\n\ndata: [DONE]\n\n', {
						status: 200,
						headers: { 'content-type': 'text/event-stream' },
					})
				}

				if (url.pathname === '/v1/chat/completions') {
					const body = await req.json()
					if (
						body &&
						typeof body === 'object' &&
						(body as Record<string, unknown>).stream === true
					) {
						return new Response(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`, {
							status: 200,
							headers: { 'content-type': 'text/event-stream' },
						})
					}
					return Response.json({ ok: true, receivedBody: body })
				}

				if (url.pathname === '/v1/upload') {
					const form = await req.formData()
					return Response.json({ ok: true, model: form.get('model') })
				}

				return Response.json({ ok: true, path: url.pathname })
			},
			websocket: {
				message(ws, msg) {
					ws.send(`ws-echo:${String(msg)}`)
				},
			},
		})

		const upstreamHost = `127.0.0.1:${upstream.port}`
		gateway = createLarkyServer({
			host: '127.0.0.1',
			port: 0,
			dbPath,
			allowLoopbackUpstream: true,
			env: {},
			tokenFetcher: async (scope) => {
				tokenFetchCalls.push(scope)
				return {
					token: `mi-token-${scope}`,
					expiresOnTimestamp: Date.now() + 600_000,
				}
			},
			auditWriteLine: () => {},
		})

		gateway.store.createRoute({
			id: 'rest-only',
			name: 'REST Only',
			prefix: '/rest-only',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://rest-only.test/.default' },
			protocols: ['rest'],
		})

		gateway.store.createRoute({
			id: 'sse-only',
			name: 'SSE Only',
			prefix: '/sse-only',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://sse-only.test/.default' },
			protocols: ['sse'],
		})

		gateway.store.createRoute({
			id: 'multipart-only',
			name: 'Multipart Only',
			prefix: '/multipart-only',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://multipart-only.test/.default' },
			protocols: ['multipart'],
		})

		gateway.store.createRoute({
			id: 'ws-only',
			name: 'WebSocket Only',
			prefix: '/ws-only',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ws-only.test/.default' },
			protocols: ['websocket'],
		})

		gateway.store.createRoute({
			id: 'missing-secret-rest',
			name: 'Missing Secret REST',
			prefix: '/missing-secret-rest',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'upstream_key', secretEnv: 'UNSET_SECRET_FOR_TEST', headerMode: 'api-key' },
			protocols: ['rest'],
		})

		gateway.store.createRoute({
			id: 'empty-protocols',
			name: 'Empty Protocols',
			prefix: '/empty-protocols',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://empty-protocols.test/.default' },
			protocols: ['rest'],
		})
		const rawDb = new Database(dbPath)
		rawDb.query("UPDATE routes SET protocols_json = '[]' WHERE id = ?").run('empty-protocols')
		rawDb.close()

		proxyKey = gateway.store.createKey({
			name: 'Protocol Matrix Key',
			owner: 'sec-test',
			allowedRoutes: ['*'],
		}).plaintextKey
	})

	beforeEach(() => {
		tokenFetchCalls = []
		upstreamHttpHits = 0
		upstreamWsUpgrades = 0
	})

	afterAll(() => {
		gateway.stop()
		upstream.stop(true)
		rmSync(tmpDir, { recursive: true, force: true })
	})

	async function expectProtocolDenied(res: Response, expectedProtocol: string) {
		expect(res.status).toBe(403)
		const body = (await res.json()) as { error: { code: string; message: string } }
		expect(body.error.code).toBe('protocol_not_allowed')
		expect(body.error.message).toContain(expectedProtocol)
	}

	test('rest-only route rejects sse/multipart/websocket before MI token acquisition or upstream hit, then allows rest', async () => {
		// 1. SSE via Accept header
		const sseAccept = await fetch(`${gateway.baseUrl}/rest-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				accept: 'text/event-stream',
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o' }),
		})
		await expectProtocolDenied(sseAccept, 'sse')

		// 2. SSE via JSON body stream: true (no Accept: text/event-stream)
		const sseBody = await fetch(`${gateway.baseUrl}/rest-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o', stream: true }),
		})
		await expectProtocolDenied(sseBody, 'sse')

		// 3. SSE via query param (?alt=sse and ?stream=true)
		const sseQueryAlt = await fetch(`${gateway.baseUrl}/rest-only/v1/generate?alt=sse`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(sseQueryAlt, 'sse')

		const sseQueryStream = await fetch(`${gateway.baseUrl}/rest-only/v1/generate?stream=true`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(sseQueryStream, 'sse')

		// 4. Multipart upload
		const form = new FormData()
		form.append('model', 'whisper-1')
		const mpRes = await fetch(`${gateway.baseUrl}/rest-only/v1/upload`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		await expectProtocolDenied(mpRes, 'multipart')

		// 5. WebSocket upgrade
		const wsRes = await fetch(`${gateway.baseUrl}/rest-only/v1/realtime`, {
			headers: {
				'api-key': proxyKey,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		await expectProtocolDenied(wsRes, 'websocket')

		// Verify zero MI credential fetches and zero upstream touches on all rejected attempts
		expect(tokenFetchCalls).toEqual([])
		expect(upstreamHttpHits).toBe(0)
		expect(upstreamWsUpgrades).toBe(0)

		// 6. Unexpected SSE response from upstream on GET is also blocked on rest-only route
		const unexpectedSse = await fetch(`${gateway.baseUrl}/rest-only/v1/stream-always`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(unexpectedSse, 'sse')

		// 7. Legitimate REST POST with stream: false passes cleanly with intact JSON body
		const okRest = await fetch(`${gateway.baseUrl}/rest-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o', stream: false }),
		})
		expect(okRest.status).toBe(200)
		expect(await okRest.json()).toEqual({
			ok: true,
			receivedBody: { model: 'gpt-4o', stream: false },
		})
		expect(tokenFetchCalls).toEqual(['https://rest-only.test/.default'])
	})

	test('sse-only route rejects rest/multipart/websocket before MI token acquisition, then allows header and JSON stream: true SSE', async () => {
		// 1. Plain REST GET
		const restGet = await fetch(`${gateway.baseUrl}/sse-only/v1/models`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(restGet, 'rest')

		// 2. JSON REST POST with stream: false
		const restPost = await fetch(`${gateway.baseUrl}/sse-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o', stream: false }),
		})
		await expectProtocolDenied(restPost, 'rest')

		// 3. Multipart upload
		const form = new FormData()
		form.append('model', 'whisper-1')
		const mpRes = await fetch(`${gateway.baseUrl}/sse-only/v1/upload`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		await expectProtocolDenied(mpRes, 'multipart')

		// 4. WebSocket upgrade
		const wsRes = await fetch(`${gateway.baseUrl}/sse-only/v1/realtime`, {
			headers: {
				'api-key': proxyKey,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		await expectProtocolDenied(wsRes, 'websocket')

		expect(tokenFetchCalls).toEqual([])
		expect(upstreamHttpHits).toBe(0)
		expect(upstreamWsUpgrades).toBe(0)

		// 5. SSE via JSON body stream: true without Accept header passes and preserves request body
		const okBodySse = await fetch(`${gateway.baseUrl}/sse-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o', stream: true }),
		})
		expect(okBodySse.status).toBe(200)
		expect(okBodySse.headers.get('content-type')).toContain('text/event-stream')
		const bodyText = await okBodySse.text()
		expect(bodyText).toContain('"model":"gpt-4o"')
		expect(bodyText).toContain('"stream":true')

		// 6. SSE via Accept header passes
		const okAcceptSse = await fetch(`${gateway.baseUrl}/sse-only/v1/stream-always`, {
			headers: {
				'api-key': proxyKey,
				accept: 'text/event-stream',
			},
		})
		expect(okAcceptSse.status).toBe(200)
		expect(await okAcceptSse.text()).toContain('data: hi')
		expect(tokenFetchCalls).toEqual(['https://sse-only.test/.default'])

		// 7. SSE via JSON body stream: true with modelMappings reuses pre-read body and rewrites model
		gateway.store.updateRoute('sse-only', {
			modelMappings: { sse: 'gpt-4o-mini' },
		})
		const mappedSse = await fetch(`${gateway.baseUrl}/sse-only/v1/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ model: 'gpt-4o', stream: true }),
		})
		expect(mappedSse.status).toBe(200)
		const mappedText = await mappedSse.text()
		expect(mappedText).toContain('"model":"gpt-4o-mini"')
		expect(mappedText).toContain('"stream":true')
		gateway.store.updateRoute('sse-only', { modelMappings: {} })
	})

	test('multipart-only route rejects rest/sse/websocket before MI token acquisition, then allows multipart', async () => {
		const restRes = await fetch(`${gateway.baseUrl}/multipart-only/v1/upload`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(restRes, 'rest')

		const sseAcceptRes = await fetch(`${gateway.baseUrl}/multipart-only/v1/upload`, {
			headers: { 'api-key': proxyKey, accept: 'text/event-stream' },
		})
		await expectProtocolDenied(sseAcceptRes, 'sse')

		const sseBodyRes = await fetch(`${gateway.baseUrl}/multipart-only/v1/upload`, {
			method: 'POST',
			headers: { 'api-key': proxyKey, 'content-type': 'application/json' },
			body: JSON.stringify({ stream: true }),
		})
		await expectProtocolDenied(sseBodyRes, 'sse')

		const wsRes = await fetch(`${gateway.baseUrl}/multipart-only/v1/realtime`, {
			headers: {
				'api-key': proxyKey,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		await expectProtocolDenied(wsRes, 'websocket')

		expect(tokenFetchCalls).toEqual([])
		expect(upstreamHttpHits).toBe(0)
		expect(upstreamWsUpgrades).toBe(0)

		const form = new FormData()
		form.append('model', 'mai-transcribe-2')
		const okMp = await fetch(`${gateway.baseUrl}/multipart-only/v1/upload`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		expect(okMp.status).toBe(200)
		expect(await okMp.json()).toEqual({ ok: true, model: 'mai-transcribe-2' })
		expect(tokenFetchCalls).toEqual(['https://multipart-only.test/.default'])
	})

	test('websocket-only route rejects rest/sse/multipart before MI token acquisition, then allows websocket', async () => {
		const restRes = await fetch(`${gateway.baseUrl}/ws-only/v1/realtime`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(restRes, 'rest')

		const sseRes = await fetch(`${gateway.baseUrl}/ws-only/v1/realtime`, {
			headers: { 'api-key': proxyKey, accept: 'text/event-stream' },
		})
		await expectProtocolDenied(sseRes, 'sse')

		const form = new FormData()
		form.append('model', 'mai-transcribe-2')
		const mpRes = await fetch(`${gateway.baseUrl}/ws-only/v1/realtime`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		await expectProtocolDenied(mpRes, 'multipart')

		expect(tokenFetchCalls).toEqual([])
		expect(upstreamHttpHits).toBe(0)
		expect(upstreamWsUpgrades).toBe(0)

		// Allowed WebSocket upgrade succeeds
		const wsUrl = `${gateway.baseUrl.replace('http://', 'ws://')}/ws-only/v1/realtime`
		const reply = await new Promise<string>((resolve, reject) => {
			const ws = openUpstreamWebSocket(wsUrl, { headers: { 'api-key': proxyKey } })
			const timeout = setTimeout(() => {
				ws.close()
				reject(new Error('WS timeout'))
			}, 3000)
			ws.addEventListener('open', () => ws.send('hello'))
			ws.addEventListener('message', (ev) => {
				clearTimeout(timeout)
				ws.close(1000, 'done')
				resolve(String(ev.data))
			})
			ws.addEventListener('error', (err) => {
				clearTimeout(timeout)
				reject(err)
			})
		})
		expect(reply).toBe('ws-echo:hello')
		expect(tokenFetchCalls).toEqual(['https://ws-only.test/.default'])
		expect(upstreamWsUpgrades).toBe(1)
	})

	test('empty protocols list fails closed across all 4 protocols without acquiring credentials or hitting upstream', async () => {
		const restRes = await fetch(`${gateway.baseUrl}/empty-protocols/v1/chat`, {
			headers: { 'api-key': proxyKey },
		})
		await expectProtocolDenied(restRes, 'rest')

		const sseRes = await fetch(`${gateway.baseUrl}/empty-protocols/v1/chat`, {
			method: 'POST',
			headers: { 'api-key': proxyKey, 'content-type': 'application/json' },
			body: JSON.stringify({ stream: true }),
		})
		await expectProtocolDenied(sseRes, 'sse')

		const form = new FormData()
		form.append('model', 'x')
		const mpRes = await fetch(`${gateway.baseUrl}/empty-protocols/v1/upload`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		await expectProtocolDenied(mpRes, 'multipart')

		const wsRes = await fetch(`${gateway.baseUrl}/empty-protocols/v1/realtime`, {
			headers: {
				'api-key': proxyKey,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		await expectProtocolDenied(wsRes, 'websocket')

		expect(tokenFetchCalls).toEqual([])
		expect(upstreamHttpHits).toBe(0)
		expect(upstreamWsUpgrades).toBe(0)

		// Upstream key resolution is also never reached when protocol is rejected (403, not 502)
		const missingSecretWs = await fetch(`${gateway.baseUrl}/missing-secret-rest/v1/realtime`, {
			headers: {
				'api-key': proxyKey,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		await expectProtocolDenied(missingSecretWs, 'websocket')
		expect(upstreamWsUpgrades).toBe(0)
	})
})
