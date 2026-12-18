import { describe, expect, test } from 'bun:test'

import type { GatewayRoute } from '@larky/shared'

import { buildUpstreamUrl, matchRoute } from '../../src/gateway/router.ts'

function makeRoute(overrides: Partial<GatewayRoute>): GatewayRoute {
	return {
		id: 'mai',
		name: 'MAI',
		modelName: 'mai-transcribe-1',
		prefix: '/mai',
		upstreamHost: 'my-foundry.services.ai.azure.com',
		stripPrefix: true,
		auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
		allowedPathPrefixes: [],
		protocols: ['rest', 'websocket'],
		modelMappings: {},
		allowedModels: [],
		enabled: true,
		description: '',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	}
}

describe('gateway router', () => {
	test('matches longest prefix first with strict segment boundaries', () => {
		const routes = [
			makeRoute({ id: 'models', prefix: '/models', stripPrefix: true }),
			makeRoute({
				id: 'models-v2',
				prefix: '/models/v2',
				upstreamHost: 'v2.services.ai.azure.com',
				stripPrefix: true,
			}),
			makeRoute({ id: 'disabled-route', prefix: '/models/v2/beta', enabled: false }),
		]

		const m1 = matchRoute('/models/v2/chat/completions', routes)
		expect(m1?.ok).toBe(true)
		if (m1?.ok) {
			expect(m1.route.id).toBe('models-v2')
			expect(m1.forwardedPath).toBe('/chat/completions')
		}

		// Disabled route is skipped, falling back to parent /models/v2
		const m2 = matchRoute('/models/v2/beta/run', routes)
		expect(m2?.ok).toBe(true)
		if (m2?.ok) {
			expect(m2.route.id).toBe('models-v2')
			expect(m2.forwardedPath).toBe('/beta/run')
		}

		// Segment boundary check: /models2 must NOT match /models
		expect(matchRoute('/models2/chat', routes)).toBeNull()
	})

	test('respects stripPrefix=false and exact prefix match', () => {
		const route = makeRoute({
			id: 'openai',
			prefix: '/openai',
			stripPrefix: false,
		})
		const m1 = matchRoute('/openai/deployments/gpt-4o/chat/completions', [route])
		expect(m1?.ok).toBe(true)
		if (m1?.ok) {
			expect(m1.forwardedPath).toBe('/openai/deployments/gpt-4o/chat/completions')
		}

		const stripped = makeRoute({ id: 'mai', prefix: '/mai', stripPrefix: true })
		const m2 = matchRoute('/mai', [stripped])
		expect(m2?.ok).toBe(true)
		if (m2?.ok) {
			expect(m2.forwardedPath).toBe('/')
		}
	})

	test('enforces allowedPathPrefixes allowlist on forwarded path', () => {
		const route = makeRoute({
			id: 'mai',
			prefix: '/mai',
			stripPrefix: true,
			allowedPathPrefixes: ['/speechtotext', '/mai/v1/realtime'],
		})

		const allowed = matchRoute('/mai/speechtotext/transcriptions:transcribe', [route])
		expect(allowed?.ok).toBe(true)

		const denied = matchRoute('/mai/admin/secrets', [route])
		expect(denied).toEqual({
			ok: false,
			reason: 'path_not_allowed',
			route,
		})
	})

	test('builds HTTPS and WSS upstream URLs and only allows HTTP/WS for loopback in dev/test', () => {
		const prodRoute = makeRoute({ upstreamHost: 'foundry.services.ai.azure.com' })
		expect(
			buildUpstreamUrl(prodRoute, '/mai/v1/realtime', '?intent=transcription', {
				isWebSocket: true,
			}),
		).toBe('wss://foundry.services.ai.azure.com/mai/v1/realtime?intent=transcription')
		expect(buildUpstreamUrl(prodRoute, '/chat/completions', '')).toBe(
			'https://foundry.services.ai.azure.com/chat/completions',
		)

		const localRoute = makeRoute({ upstreamHost: '127.0.0.1:19999' })
		expect(
			buildUpstreamUrl(localRoute, '/test', '?a=1', {
				isWebSocket: false,
				allowInsecureLoopback: true,
			}),
		).toBe('http://127.0.0.1:19999/test?a=1')
		expect(
			buildUpstreamUrl(localRoute, '/ws', '', {
				isWebSocket: true,
				allowInsecureLoopback: true,
			}),
		).toBe('ws://127.0.0.1:19999/ws')
	})
})
