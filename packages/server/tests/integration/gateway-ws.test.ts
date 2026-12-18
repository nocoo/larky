import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { openUpstreamWebSocket } from '../../src/gateway/ws-proxy.ts'
import { createLarkyServer, type LarkyServerHandle } from '../../src/server.ts'

describe('Gateway WebSocket bidirectional bridge integration', () => {
	let upstream: ReturnType<typeof Bun.serve>
	let gateway: LarkyServerHandle
	let proxyKey: string
	let lastUpstreamAuth: string | null = null
	let lastUpstreamInboundKey: string | null = null
	let lastUpstreamProtocol: string | null = null
	let lastUpstreamQuery = ''

	beforeAll(() => {
		upstream = Bun.serve<{ delayMs: number }>({
			port: 0,
			hostname: '127.0.0.1',
			async fetch(req, server) {
				const url = new URL(req.url)
				const delayMs = Number(url.searchParams.get('delay') ?? '0')
				if (delayMs > 0) await Bun.sleep(delayMs)

				lastUpstreamAuth = req.headers.get('authorization')
				lastUpstreamInboundKey = req.headers.get('api-key')
				lastUpstreamProtocol = req.headers.get('sec-websocket-protocol')
				lastUpstreamQuery = url.search

				const upgraded = server.upgrade(req, {
					data: { delayMs },
					headers: lastUpstreamProtocol
						? { 'sec-websocket-protocol': lastUpstreamProtocol.split(',')[0]?.trim() ?? '' }
						: undefined,
				})
				return upgraded ? undefined : new Response('upgrade required', { status: 426 })
			},
			websocket: {
				message(ws, message) {
					if (typeof message === 'string') {
						if (message === '__close__') {
							ws.close(1000, 'session-complete')
							return
						}
						ws.send(`echo:${message}`)
					} else {
						// Echo binary frames with reversed bytes to prove binary pass-through
						const bytes = new Uint8Array(message)
						ws.send(bytes.reverse())
					}
				},
			},
		})

		gateway = createLarkyServer({
			host: '127.0.0.1',
			port: 0,
			dbPath: ':memory:',
			allowLoopbackUpstream: true,
			tokenFetcher: async (scope) => ({
				token: `ws-entra-token::${scope}`,
				expiresOnTimestamp: Date.now() + 600_000,
			}),
			auditWriteLine: () => {},
		})

		gateway.store.createRoute({
			id: 'mai',
			name: 'Foundry MAI Realtime',
			modelName: 'mai-transcribe-1',
			prefix: '/mai',
			upstreamHost: `127.0.0.1:${upstream.port}`,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			protocols: ['websocket'],
		})

		proxyKey = gateway.store.createKey({
			name: 'WS Test Key',
			owner: 'speedo-realtime',
			allowedRoutes: ['mai'],
		}).plaintextKey
	})

	afterAll(() => {
		gateway.stop()
		upstream.stop(true)
	})

	test('rejects unauthenticated WebSocket upgrade before opening socket', async () => {
		const res = await fetch(`${gateway.baseUrl}/mai/mai/v1/realtime?intent=transcription`, {
			headers: {
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		expect(res.status).toBe(401)
	})

	test('bridges text, binary, early buffered frames, subprotocol, and close code cleanly', async () => {
		const wsUrl = `${gateway.baseUrl.replace('http://', 'ws://')}/mai/mai/v1/realtime?intent=transcription&delay=45`

		const receivedText: string[] = []
		const receivedBinary: number[][] = []

		const closeInfo = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
			const ws = openUpstreamWebSocket(wsUrl, {
				headers: { 'api-key': proxyKey },
				protocols: ['realtime-v1'],
			})
			ws.binaryType = 'arraybuffer'

			const timeout = setTimeout(() => {
				ws.close()
				reject(new Error('WebSocket test timed out'))
			}, 5000)

			ws.addEventListener('open', () => {
				// Send frames immediately while upstream handshake is still delayed (tests early buffering & ordering!)
				ws.send('frame-1')
				ws.send('frame-2')
				ws.send(new Uint8Array([1, 2, 3, 4]))
			})

			ws.addEventListener('message', (event) => {
				if (typeof event.data === 'string') {
					receivedText.push(event.data)
				} else if (event.data instanceof ArrayBuffer) {
					receivedBinary.push([...new Uint8Array(event.data)])
				}

				if (receivedText.length === 2 && receivedBinary.length === 1) {
					ws.send('__close__')
				}
			})

			ws.addEventListener('close', (event) => {
				clearTimeout(timeout)
				resolve({ code: event.code, reason: event.reason })
			})

			ws.addEventListener('error', (err) => {
				clearTimeout(timeout)
				reject(err)
			})
		})

		expect(lastUpstreamAuth).toBe('Bearer ws-entra-token::https://ai.azure.com/.default')
		expect(lastUpstreamInboundKey).toBeNull()
		expect(lastUpstreamProtocol).toBe('realtime-v1')
		expect(lastUpstreamQuery).toBe('?intent=transcription&delay=45')
		expect(receivedText).toEqual(['echo:frame-1', 'echo:frame-2'])
		expect(receivedBinary).toEqual([[4, 3, 2, 1]])
		expect(closeInfo).toEqual({ code: 1000, reason: 'session-complete' })

		// Audit log recorded the completed WS session
		const wsLogs = gateway.store.listAuditLogs({ isWebSocket: true })
		expect(wsLogs.length).toBeGreaterThanOrEqual(1)
		expect(wsLogs[0]?.owner).toBe('speedo-realtime')
		expect(wsLogs[0]?.routeId).toBe('mai')
	})

	test('upgrades WebSocket without subprotocols and tracks active live session telemetry', async () => {
		const wsUrl = `${gateway.baseUrl.replace('http://', 'ws://')}/mai/mai/v1/realtime`
		const ws = openUpstreamWebSocket(wsUrl, {
			headers: { 'api-key': proxyKey },
		})

		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('WS open timeout')), 3000)
			ws.addEventListener('open', () => {
				ws.send('ping-live')
			})
			ws.addEventListener('message', async (event) => {
				if (event.data === 'echo:ping-live') {
					clearTimeout(timeout)
					const liveRes = await fetch(`${gateway.baseUrl}/api/admin/live`)
					const live = (await liveRes.json()) as {
						summary: { activeWs: number; totalFramesIn: number; totalFramesOut: number }
						activeConnections: Array<{ kind: string; owner: string; state: string }>
					}
					expect(live.summary.activeWs).toBeGreaterThanOrEqual(1)
					expect(live.summary.totalFramesIn).toBeGreaterThanOrEqual(1)
					expect(live.summary.totalFramesOut).toBeGreaterThanOrEqual(1)
					expect(
						live.activeConnections.some(
							(c) => c.kind === 'websocket' && c.owner === 'speedo-realtime' && c.state === 'open',
						),
					).toBe(true)
					ws.close(1000, 'done')
					resolve()
				}
			})
			ws.addEventListener('error', (err) => {
				clearTimeout(timeout)
				reject(err)
			})
		})
	})

	test('rewrites WebSocket session.update model via protocol mapping and blocks disallowed models', async () => {
		gateway.store.updateRoute('mai', {
			modelMappings: { websocket: 'mai-transcribe-2.5-streaming' },
			allowedModels: ['mai-transcribe-2*'],
		})

		const wsUrl = `${gateway.baseUrl.replace('http://', 'ws://')}/mai/mai/v1/realtime`
		const ws = openUpstreamWebSocket(wsUrl, {
			headers: { 'api-key': proxyKey },
		})

		const echoed = await new Promise<string>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('WS remap timeout')), 3000)
			ws.addEventListener('open', () => {
				ws.send(
					JSON.stringify({
						type: 'session.update',
						session: {
							type: 'transcription',
							audio: {
								input: {
									format: { type: 'audio/pcm', rate: 16000 },
									transcription: { model: 'default' },
								},
							},
						},
					}),
				)
			})
			ws.addEventListener('message', (event) => {
				if (typeof event.data === 'string' && event.data.startsWith('echo:')) {
					clearTimeout(timeout)
					ws.close(1000, 'done')
					resolve(event.data.slice('echo:'.length))
				}
			})
			ws.addEventListener('error', (err) => {
				clearTimeout(timeout)
				reject(err)
			})
		})

		const parsedEcho = JSON.parse(echoed) as {
			session: { audio: { input: { transcription: { model: string } } } }
		}
		expect(parsedEcho.session.audio.input.transcription.model).toBe('mai-transcribe-2.5-streaming')

		// Disallowed key model is rejected at WS upgrade when mapped model violates key allowlist
		const keyRestricted = gateway.store.createKey({
			name: 'WS Restricted',
			owner: 'restricted-ws',
			allowedRoutes: ['mai'],
			allowedModels: ['mai-transcribe-3*'],
		}).plaintextKey

		const upgradeRes = await fetch(`${gateway.baseUrl}/mai/mai/v1/realtime`, {
			headers: {
				'api-key': keyRestricted,
				upgrade: 'websocket',
				connection: 'Upgrade',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
			},
		})
		expect(upgradeRes.status).toBe(403)

		gateway.store.updateRoute('mai', { modelMappings: {}, allowedModels: [] })
	})
})
