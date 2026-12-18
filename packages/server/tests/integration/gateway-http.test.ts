import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { createLarkyServer, type LarkyServerHandle } from '../../src/server.ts'

describe('Gateway HTTP / SSE / Multipart pass-through integration', () => {
	let upstream: ReturnType<typeof Bun.serve>
	let gateway: LarkyServerHandle
	let proxyKey: string
	let restrictedKey: string
	let upstreamHost: string
	const auditLines: string[] = []

	beforeAll(() => {
		upstream = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			async fetch(req) {
				const url = new URL(req.url)

				if (url.pathname === '/v1/chat/completions') {
					const body = await req.json()
					return Response.json({
						path: url.pathname,
						query: url.search,
						authHeader: req.headers.get('authorization'),
						inboundApiKey: req.headers.get('api-key'),
						inboundXApiKey: req.headers.get('x-api-key'),
						receivedBody: body,
					})
				}

				if (url.pathname === '/v1/stream') {
					const encoder = new TextEncoder()
					const stream = new ReadableStream<Uint8Array>({
						async start(controller) {
							controller.enqueue(encoder.encode('data: chunk-1\n\n'))
							await Bun.sleep(15)
							controller.enqueue(encoder.encode('data: chunk-2\n\n'))
							await Bun.sleep(15)
							controller.enqueue(encoder.encode('data: [DONE]\n\n'))
							controller.close()
						},
					})
					return new Response(stream, {
						status: 200,
						headers: {
							'content-type': 'text/event-stream',
							'cache-control': 'no-cache',
						},
					})
				}

				if (url.pathname === '/speechtotext/transcriptions:transcribe') {
					const contentType = req.headers.get('content-type') ?? ''
					const form = await req.formData()
					const audio = form.get('audio')
					const model = form.get('model')
					const bytes = audio instanceof Blob ? new Uint8Array(await audio.arrayBuffer()) : null
					return Response.json({
						contentType,
						model,
						audioLength: bytes?.byteLength ?? 0,
						firstFourBytes: bytes ? [...bytes.slice(0, 4)] : [],
						authHeader: req.headers.get('authorization'),
						apiKeyHeader: req.headers.get('api-key'),
					})
				}

				if (url.pathname === '/tts/cognitiveservices/voices/list') {
					return Response.json([{ ShortName: 'zh-CN-Bo:MAI-Voice-2.1', Locale: 'zh-CN' }])
				}

				if (url.pathname === '/tts/cognitiveservices/v1') {
					const ssml = await req.text()
					return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
						status: 200,
						headers: {
							'content-type': 'audio/mpeg',
							'x-echo-ssml': encodeURIComponent(ssml),
							'x-echo-format': req.headers.get('x-microsoft-outputformat') ?? '',
						},
					})
				}

				if (url.pathname === '/v1/redirect-trap') {
					return new Response(null, {
						status: 302,
						headers: { location: 'https://evil.example/ssrf-target' },
					})
				}

				if (url.pathname === '/maas-echo') {
					return Response.json({
						googKey: req.headers.get('x-goog-api-key'),
						authHeader: req.headers.get('authorization'),
						inboundXApiKey: req.headers.get('x-api-key'),
					})
				}

				return new Response('upstream not found', { status: 404 })
			},
		})

		upstreamHost = `127.0.0.1:${upstream.port}`

		gateway = createLarkyServer({
			host: '127.0.0.1',
			port: 0,
			dbPath: ':memory:',
			allowLoopbackUpstream: true,
			env: {
				GEMINI_UPSTREAM_KEY: 'secret-gemini-val',
			},
			tokenFetcher: async (scope) => ({
				token: `entra-token-for-${scope}`,
				expiresOnTimestamp: Date.now() + 600_000,
			}),
			auditWriteLine: (line) => auditLines.push(line),
		})

		gateway.store.createRoute({
			id: 'models',
			name: 'Foundry Models',
			modelName: 'gpt-4o',
			prefix: '/models',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			protocols: ['rest', 'sse'],
		})

		gateway.store.createRoute({
			id: 'mai',
			name: 'Foundry MAI',
			modelName: 'mai-transcribe-1',
			prefix: '/mai',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/speechtotext'],
			protocols: ['multipart', 'websocket'],
		})

		gateway.store.createRoute({
			id: 'maas',
			name: 'Gemini MaaS',
			modelName: 'gemini-2.5-pro',
			prefix: '/maas',
			upstreamHost,
			stripPrefix: true,
			auth: {
				kind: 'upstream_key',
				secretEnv: 'GEMINI_UPSTREAM_KEY',
				headerMode: 'x-goog-api-key',
			},
			protocols: ['rest', 'sse'],
		})

		gateway.store.createRoute({
			id: 'broken-maas',
			name: 'Unconfigured MaaS',
			prefix: '/broken-maas',
			upstreamHost,
			stripPrefix: true,
			auth: {
				kind: 'upstream_key',
				secretEnv: 'MISSING_SECRET_ENV',
				headerMode: 'api-key',
			},
		})

		proxyKey = gateway.store.createKey({
			name: 'Full Test Key',
			owner: 'speedo-dev',
			allowedRoutes: ['*'],
		}).plaintextKey

		restrictedKey = gateway.store.createKey({
			name: 'MAI Only Key',
			owner: 'ci-runner',
			allowedRoutes: ['mai'],
			rpmLimit: 2,
		}).plaintextKey
	})

	afterAll(() => {
		gateway.stop()
		upstream.stop(true)
	})

	test('exposes /healthz and /api/live without authentication', async () => {
		const res1 = await fetch(`${gateway.baseUrl}/healthz`)
		expect(res1.status).toBe(200)
		const body1 = (await res1.json()) as { ok: boolean; db: string }
		expect(body1.ok).toBe(true)
		expect(body1.db).toBe('ok')

		const res2 = await fetch(`${gateway.baseUrl}/api/live`)
		expect(res2.status).toBe(200)
	})

	test('proxies JSON REST with identity translation and strips inbound credentials', async () => {
		const res = await fetch(
			`${gateway.baseUrl}/models/v1/chat/completions?api-version=2025-01-01`,
			{
				method: 'POST',
				headers: {
					authorization: `Bearer ${proxyKey}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }),
			},
		)

		expect(res.status).toBe(200)
		const payload = (await res.json()) as Record<string, unknown>
		expect(payload.path).toBe('/v1/chat/completions')
		expect(payload.query).toBe('?api-version=2025-01-01')
		expect(payload.authHeader).toBe('Bearer entra-token-for-https://ai.azure.com/.default')
		expect(payload.inboundApiKey).toBeNull()
		expect(payload.inboundXApiKey).toBeNull()
		expect(payload.receivedBody).toEqual({
			model: 'gpt-4o',
			messages: [{ role: 'user', content: 'hi' }],
		})
	})

	test('streams SSE chunks without buffering and preserves streaming headers', async () => {
		const res = await fetch(`${gateway.baseUrl}/models/v1/stream`, {
			headers: { 'api-key': proxyKey },
		})

		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('text/event-stream')
		expect(res.headers.get('cache-control')).toContain('no-cache')
		expect(res.headers.get('x-accel-buffering')).toBe('no')

		const chunks: string[] = []
		const reader = res.body?.getReader()
		const decoder = new TextDecoder()
		expect(reader).toBeDefined()
		while (reader) {
			const { done, value } = await reader.read()
			if (done) break
			chunks.push(decoder.decode(value))
		}
		expect(chunks.join('')).toContain('data: chunk-1')
		expect(chunks.join('')).toContain('data: chunk-2')
		expect(chunks.join('')).toContain('data: [DONE]')
	})

	test('streams multipart/form-data audio uploads with exact boundary and bytes', async () => {
		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00])
		const form = new FormData()
		form.append('model', 'mai-transcribe-1')
		form.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), 'sample.wav')

		const res = await fetch(`${gateway.baseUrl}/mai/speechtotext/transcriptions:transcribe`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})

		expect(res.status).toBe(200)
		const payload = (await res.json()) as Record<string, unknown>
		expect(String(payload.contentType)).toContain('multipart/form-data; boundary=')
		expect(payload.model).toBe('mai-transcribe-1')
		expect(payload.audioLength).toBe(8)
		expect(payload.firstFourBytes).toEqual([0x52, 0x49, 0x46, 0x46])
		expect(payload.authHeader).toBe('Bearer entra-token-for-https://ai.azure.com/.default')
		expect(payload.apiKeyHeader).toBeNull()

		const logs = gateway.store.listAuditLogs({ limit: 10 })
		expect(logs.some((l) => l.requestedModel === 'mai-transcribe-1')).toBe(true)
		expect(logs.some((l) => l.requestedModel === 'gpt-4o')).toBe(true)
	})

	test('injects upstream_key secrets and returns 502 cleanly if secret env is missing', async () => {
		const okRes = await fetch(`${gateway.baseUrl}/maas/maas-echo`, {
			headers: { 'x-api-key': proxyKey },
		})
		expect(okRes.status).toBe(200)
		expect(await okRes.json()).toEqual({
			googKey: 'secret-gemini-val',
			authHeader: null,
			inboundXApiKey: null,
		})

		const missingRes = await fetch(`${gateway.baseUrl}/broken-maas/anything`, {
			headers: { 'api-key': proxyKey },
		})
		expect(missingRes.status).toBe(502)
	})

	test('does not follow upstream HTTP redirects (anti-SSRF redirect: manual)', async () => {
		const res = await fetch(`${gateway.baseUrl}/models/v1/redirect-trap`, {
			headers: { 'api-key': proxyKey },
			redirect: 'manual',
		})
		expect(res.status).toBe(302)
		expect(res.headers.get('location')).toBe('https://evil.example/ssrf-target')
	})

	test('enforces route scope, allowedPathPrefixes, IP rules, and RPM limits', async () => {
		// Route forbidden for restrictedKey
		const forbiddenRoute = await fetch(`${gateway.baseUrl}/models/v1/chat/completions`, {
			method: 'POST',
			headers: { 'api-key': restrictedKey },
			body: '{}',
		})
		expect(forbiddenRoute.status).toBe(403)

		// Sub-path outside allowedPathPrefixes on /mai
		const forbiddenSubPath = await fetch(`${gateway.baseUrl}/mai/forbidden/endpoint`, {
			headers: { 'api-key': restrictedKey },
		})
		expect(forbiddenSubPath.status).toBe(403)

		// Disallowed protocol (REST GET on multipart/websocket-only /mai) is blocked before RPM/upstream
		const disallowedRest = await fetch(`${gateway.baseUrl}/mai/speechtotext/ok0`, {
			headers: { 'api-key': restrictedKey },
		})
		expect(disallowedRest.status).toBe(403)
		const disallowedRestBody = (await disallowedRest.json()) as { error: { code: string } }
		expect(disallowedRestBody.error.code).toBe('protocol_not_allowed')

		// RPM limit (2 rpm) on restrictedKey using allowed multipart protocol
		const makeMultipart = () => {
			const form = new FormData()
			form.append('model', 'mai-transcribe-1')
			return form
		}
		const r1 = await fetch(`${gateway.baseUrl}/mai/speechtotext/ok1`, {
			method: 'POST',
			headers: { 'api-key': restrictedKey },
			body: makeMultipart(),
		})
		const r2 = await fetch(`${gateway.baseUrl}/mai/speechtotext/ok2`, {
			method: 'POST',
			headers: { 'api-key': restrictedKey },
			body: makeMultipart(),
		})
		const r3 = await fetch(`${gateway.baseUrl}/mai/speechtotext/ok3`, {
			method: 'POST',
			headers: { 'api-key': restrictedKey },
			body: makeMultipart(),
		})
		expect(r1.status).toBe(404) // reached upstream (which returned 404)
		expect(r2.status).toBe(404)
		expect(r3.status).toBe(429)
		expect(Number(r3.headers.get('retry-after'))).toBeGreaterThan(0)

		// Enable global IP allowlist denying 198.51.100.77
		gateway.store.updateSettings({ enforceIpAllowlist: true, trustProxyHeaders: true })
		gateway.store.createIpRule({ cidr: '127.0.0.1/32', label: 'Local', mode: 'allow' })

		const blockedIp = await fetch(`${gateway.baseUrl}/models/v1/stream`, {
			headers: {
				'api-key': proxyKey,
				'x-forwarded-for': '198.51.100.77',
			},
		})
		expect(blockedIp.status).toBe(403)

		// Verify audit logs never leak raw proxy keys or upstream secrets
		const joinedAudit = auditLines.join('\n')
		expect(joinedAudit).not.toContain(proxyKey)
		expect(joinedAudit).not.toContain('secret-gemini-val')
		expect(joinedAudit).not.toContain('entra-token-for')
	})

	test('rewrites multipart & JSON models via Admin protocol mappings and enforces allowedModels', async () => {
		gateway.store.updateRoute('mai', {
			modelMappings: { multipart: 'MAI-Transcribe-3' },
			allowedModels: ['MAI-Transcribe-3', 'MAI-Transcribe-2*'],
		})

		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x11, 0x22, 0x33, 0x44])
		const form = new FormData()
		form.append('model', 'default')
		form.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), 'sample.wav')

		const mappedRes = await fetch(`${gateway.baseUrl}/mai/speechtotext/transcriptions:transcribe`, {
			method: 'POST',
			headers: { 'api-key': proxyKey },
			body: form,
		})
		expect(mappedRes.status).toBe(200)
		const mappedPayload = (await mappedRes.json()) as Record<string, unknown>
		expect(mappedPayload.model).toBe('MAI-Transcribe-3')
		expect(mappedPayload.audioLength).toBe(8)
		expect(mappedPayload.firstFourBytes).toEqual([0x52, 0x49, 0x46, 0x46])

		const narrowKey = gateway.store.createKey({
			name: 'MAI-2 Only Key',
			owner: 'legacy-caller',
			allowedRoutes: ['mai'],
			allowedModels: ['MAI-Transcribe-2*'],
		}).plaintextKey

		const deniedForm = new FormData()
		deniedForm.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), 'sample.wav')
		const deniedRes = await fetch(`${gateway.baseUrl}/mai/speechtotext/transcriptions:transcribe`, {
			method: 'POST',
			headers: { 'api-key': narrowKey },
			body: deniedForm,
		})
		expect(deniedRes.status).toBe(403)
		const deniedBody = (await deniedRes.json()) as { error: { code: string } }
		expect(deniedBody.error.code).toBe('model_not_allowed')

		const overviewRes = await fetch(`${gateway.baseUrl}/api/admin/overview`)
		expect(overviewRes.status).toBe(200)
		const overview = (await overviewRes.json()) as {
			observedModels: Array<{ model: string; routeId: string | null; requests24h: number }>
		}
		expect(
			overview.observedModels.some((m) => m.model === 'MAI-Transcribe-3' && m.routeId === 'mai'),
		).toBe(true)

		gateway.store.updateRoute('mai', { modelMappings: {}, allowedModels: [] })
	})

	test('proxies MAI-Voice SSML with protocol mapping, allowlist enforcement, and GET voices list', async () => {
		gateway.store.createRoute({
			id: 'mai-voice',
			name: 'MAI Voice',
			prefix: '/mai-voice',
			upstreamHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/tts/cognitiveservices'],
			protocols: ['rest'],
			modelMappings: { rest: 'MAI-Voice-2.1' },
			allowedModels: ['MAI-Voice-2.1', 'MAI-Voice-2', 'MAI-Voice-1'],
		})

		// GET /voices/list passes even when allowedModels is configured
		const voicesRes = await fetch(
			`${gateway.baseUrl}/mai-voice/tts/cognitiveservices/voices/list`,
			{ headers: { 'api-key': proxyKey } },
		)
		expect(voicesRes.status).toBe(200)

		// Bare voice name in SSML is rewritten to zh-CN-Bo:MAI-Voice-2.1
		const mappedRes = await fetch(`${gateway.baseUrl}/mai-voice/tts/cognitiveservices/v1`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/ssml+xml',
				'x-microsoft-outputformat': 'audio-24khz-96kbitrate-mono-mp3',
			},
			body: '<speak version="1.0" xml:lang="zh-CN"><voice name="zh-CN-Bo">你好</voice></speak>',
		})
		expect(mappedRes.status).toBe(200)
		expect(mappedRes.headers.get('content-type')).toBe('audio/mpeg')
		expect(decodeURIComponent(mappedRes.headers.get('x-echo-ssml') ?? '')).toContain(
			'name="zh-CN-Bo:MAI-Voice-2.1"',
		)
		expect(mappedRes.headers.get('x-echo-format')).toBe('audio-24khz-96kbitrate-mono-mp3')

		// Passthrough route blocks disallowed Flash model when allowlist excludes *-Flash
		gateway.store.updateRoute('mai-voice', { modelMappings: {} })
		const flashBlocked = await fetch(`${gateway.baseUrl}/mai-voice/tts/cognitiveservices/v1`, {
			method: 'POST',
			headers: {
				'api-key': proxyKey,
				'content-type': 'application/ssml+xml',
			},
			body: '<speak version="1.0" xml:lang="zh-CN"><voice name="zh-CN-Bo:MAI-Voice-2.1-Flash">你好</voice></speak>',
		})
		expect(flashBlocked.status).toBe(403)
		const errBody = (await flashBlocked.json()) as { error: { code: string } }
		expect(errBody.error.code).toBe('model_not_allowed')

		const overviewRes = await fetch(`${gateway.baseUrl}/api/admin/overview`)
		const overview = (await overviewRes.json()) as {
			observedModels: Array<{ model: string; routeId: string | null }>
		}
		expect(
			overview.observedModels.some((m) => m.model === 'MAI-Voice-2.1' && m.routeId === 'mai-voice'),
		).toBe(true)
	})
})
