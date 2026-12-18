import { describe, expect, test } from 'bun:test'

import type { GatewayProtocol, GatewayRoute, IpRule, ProxyKeyRecord } from '@larky/shared'

import {
	authorizeGatewayRequest,
	classifyRequestProtocolFromMeta,
	generateProxyApiKey,
	hashApiKey,
	isJsonStreamPayload,
	isProtocolAllowed,
	isWebSocketUpgrade,
	SlidingWindowRateLimiter,
	verifyProxyKey,
} from '../../src/gateway/auth-guard.ts'

describe('auth guard and rate limiter', () => {
	test('hashes and verifies proxy keys in constant time while respecting enabled & expiry', () => {
		const gen = generateProxyApiKey()
		expect(gen.plaintextKey.startsWith('lky_')).toBe(true)
		expect(gen.keyHash).toBe(hashApiKey(gen.plaintextKey))

		const now = Date.parse('2026-12-13T10:00:00.000Z')
		const keys: ProxyKeyRecord[] = [
			{
				id: 'k1',
				name: 'Active',
				owner: 'speedo',
				keyPrefix: gen.keyPrefix,
				keyHash: gen.keyHash,
				allowedRoutes: ['mai'],
				allowedModels: [],
				allowedCidrs: [],
				rpmLimit: null,
				enabled: true,
				expiresAt: '2026-12-31T00:00:00.000Z',
				lastUsedAt: null,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
		]

		expect(verifyProxyKey(gen.plaintextKey, keys, now)?.id).toBe('k1')
		expect(verifyProxyKey('lky_wrong_key', keys, now)).toBeNull()

		// Expired key rejected
		expect(
			verifyProxyKey(gen.plaintextKey, keys, Date.parse('2027-01-01T00:00:00.000Z')),
		).toBeNull()

		// Disabled key rejected
		const disabledKeys = keys.map((k) => ({ ...k, enabled: false }))
		expect(verifyProxyKey(gen.plaintextKey, disabledKeys, now)).toBeNull()
	})

	test('enforces per-key sliding window RPM limit', () => {
		let now = 1_000_000
		const limiter = new SlidingWindowRateLimiter(() => now)

		expect(limiter.consume('k1', 2)).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 })
		expect(limiter.consume('k1', 2)).toEqual({ allowed: true, remaining: 0, retryAfterSeconds: 0 })

		const blocked = limiter.consume('k1', 2)
		expect(blocked.allowed).toBe(false)
		expect(blocked.retryAfterSeconds).toBeGreaterThan(0)

		// Advance 61s -> window clears
		now += 61_000
		expect(limiter.consume('k1', 2).allowed).toBe(true)
	})

	test('classifies request protocols and enforces fail-closed protocol allowlists', () => {
		expect(isProtocolAllowed('rest', ['rest', 'sse'])).toBe(true)
		expect(isProtocolAllowed('sse', ['rest', 'sse'])).toBe(true)
		expect(isProtocolAllowed('multipart', ['rest', 'sse'])).toBe(false)
		expect(isProtocolAllowed('websocket', ['rest', 'sse'])).toBe(false)
		expect(isProtocolAllowed('rest', [])).toBe(false)
		expect(isProtocolAllowed('rest', undefined)).toBe(false)

		expect(isWebSocketUpgrade(new Headers({ upgrade: 'websocket' }))).toBe(true)
		expect(isWebSocketUpgrade(new Headers({ upgrade: 'h2c, WebSocket' }))).toBe(true)
		expect(isWebSocketUpgrade(new Headers({ upgrade: 'h2c' }))).toBe(false)
		expect(isWebSocketUpgrade(new Headers())).toBe(false)

		expect(
			classifyRequestProtocolFromMeta(
				new Headers({ upgrade: 'websocket', 'content-type': 'multipart/form-data; boundary=x' }),
			),
		).toBe('websocket')
		expect(
			classifyRequestProtocolFromMeta(
				new Headers({
					'content-type': 'multipart/form-data; boundary=abc',
					accept: 'text/event-stream',
				}),
			),
		).toBe('multipart')
		expect(classifyRequestProtocolFromMeta(new Headers({ accept: 'text/event-stream' }))).toBe(
			'sse',
		)
		expect(classifyRequestProtocolFromMeta(new Headers(), new URLSearchParams('alt=sse'))).toBe(
			'sse',
		)
		expect(classifyRequestProtocolFromMeta(new Headers(), new URLSearchParams('stream=true'))).toBe(
			'sse',
		)
		expect(
			classifyRequestProtocolFromMeta(new Headers({ 'content-type': 'application/json' })),
		).toBe('rest')

		const enc = new TextEncoder()
		expect(isJsonStreamPayload(enc.encode('{"model":"gpt-4o","stream":true}'))).toBe(true)
		expect(isJsonStreamPayload(enc.encode('{"model":"gpt-4o","stream":false}'))).toBe(false)
		expect(isJsonStreamPayload(enc.encode('{"model":"gpt-4o","stream":"true"}'))).toBe(false)
		expect(isJsonStreamPayload(enc.encode('["stream"]'))).toBe(false)
		expect(isJsonStreamPayload(enc.encode('not-json'))).toBe(false)
		expect(isJsonStreamPayload(new Uint8Array(0))).toBe(false)
	})

	test('authorizes full request pipeline: IP -> Key -> Route -> Key Policy -> Protocol -> RPM', async () => {
		const gen = generateProxyApiKey()
		const routes: GatewayRoute[] = [
			{
				id: 'mai',
				name: 'MAI',
				modelName: 'mai-transcribe-1',
				prefix: '/mai',
				upstreamHost: 'foundry.services.ai.azure.com',
				stripPrefix: true,
				auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
				allowedPathPrefixes: ['/speechtotext'],
				protocols: ['multipart'],
				modelMappings: {},
				allowedModels: [],
				enabled: true,
				description: '',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
			{
				id: 'other',
				name: 'Other',
				modelName: 'gpt-4o',
				prefix: '/other',
				upstreamHost: 'foundry.services.ai.azure.com',
				stripPrefix: true,
				auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
				allowedPathPrefixes: [],
				protocols: ['rest', 'sse'],
				modelMappings: {},
				allowedModels: [],
				enabled: true,
				description: '',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
			{
				id: 'empty-proto',
				name: 'Empty Proto',
				modelName: '',
				prefix: '/empty-proto',
				upstreamHost: 'foundry.services.ai.azure.com',
				stripPrefix: true,
				auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
				allowedPathPrefixes: [],
				protocols: [],
				modelMappings: {},
				allowedModels: [],
				enabled: true,
				description: '',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
		]
		const keys: ProxyKeyRecord[] = [
			{
				id: 'k1',
				name: 'Speedo',
				owner: 'speedo-dev',
				keyPrefix: gen.keyPrefix,
				keyHash: gen.keyHash,
				allowedRoutes: ['mai', 'empty-proto'],
				allowedModels: [],
				allowedCidrs: ['10.0.0.0/8'],
				rpmLimit: 1,
				enabled: true,
				expiresAt: null,
				lastUsedAt: null,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
		]
		const ipRules: IpRule[] = [
			{
				id: 'ip1',
				cidr: '10.0.0.0/8',
				label: 'VPN',
				mode: 'allow',
				enabled: true,
				note: '',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
			{
				id: 'ip2',
				cidr: '172.16.0.0/12',
				label: 'Corp',
				mode: 'allow',
				enabled: true,
				note: '',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
		]
		const limiter = new SlidingWindowRateLimiter(() => 1_000_000)

		// 1. Blocked by global IP allowlist -> 403
		const ipDenied = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '203.0.113.9',
			inboundKey: gen.plaintextKey,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(ipDenied.ok).toBe(false)
		if (!ipDenied.ok) {
			expect(ipDenied.status).toBe(403)
			expect(ipDenied.errorCode).toBe('ip_not_allowed')
		}

		// 2. Missing/invalid key -> 401
		const noKey = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '10.0.0.5',
			inboundKey: null,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(noKey.ok).toBe(false)
		if (!noKey.ok) expect(noKey.status).toBe(401)

		let resolverInvocations = 0
		const badKey = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '10.0.0.5',
			inboundKey: 'lky_wrong',
			protocol: async (): Promise<GatewayProtocol> => {
				resolverInvocations++
				return 'multipart'
			},
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(badKey.ok).toBe(false)
		if (!badKey.ok) expect(badKey.errorCode).toBe('invalid_api_key')
		expect(resolverInvocations).toBe(0)

		// 2b. Per-key CIDR denied -> 403
		const cidrDenied = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '172.16.1.5',
			inboundKey: gen.plaintextKey,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(cidrDenied.ok).toBe(false)
		if (!cidrDenied.ok) expect(cidrDenied.errorCode).toBe('key_cidr_denied')

		// 3. Unknown route -> 404
		const notFound = await authorizeGatewayRequest({
			pathname: '/unknown/v1',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(notFound.ok).toBe(false)
		if (!notFound.ok) expect(notFound.status).toBe(404)

		// 3b. Disallowed sub-path -> 403
		const badPath = await authorizeGatewayRequest({
			pathname: '/mai/other',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(badPath.ok).toBe(false)
		if (!badPath.ok) expect(badPath.errorCode).toBe('path_not_allowed')

		// 3c. Route forbidden for key -> 403
		const forbiddenRoute = await authorizeGatewayRequest({
			pathname: '/other/v1/chat',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			protocol: 'rest',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(forbiddenRoute.ok).toBe(false)
		if (!forbiddenRoute.ok) expect(forbiddenRoute.errorCode).toBe('route_forbidden')

		// 3d. Disallowed protocols on /mai -> 403 protocol_not_allowed (without consuming RPM)
		for (const disallowed of ['rest', 'sse', 'websocket'] as GatewayProtocol[]) {
			const deniedProto = await authorizeGatewayRequest({
				pathname: '/mai/speechtotext/transcriptions',
				sourceIp: '10.0.0.5',
				inboundKey: gen.plaintextKey,
				protocol: async () => disallowed,
				routes,
				keys,
				ipRules,
				enforceIpAllowlist: true,
				rateLimiter: limiter,
			})
			expect(deniedProto.ok).toBe(false)
			if (!deniedProto.ok) {
				expect(deniedProto.status).toBe(403)
				expect(deniedProto.errorCode).toBe('protocol_not_allowed')
				expect(deniedProto.protocol).toBe(disallowed)
			}
		}

		// 3e. Route with empty protocols fails closed for every protocol
		for (const proto of ['rest', 'sse', 'multipart', 'websocket'] as GatewayProtocol[]) {
			const emptyDenied = await authorizeGatewayRequest({
				pathname: '/empty-proto/v1',
				sourceIp: '10.0.0.5',
				inboundKey: gen.plaintextKey,
				protocol: proto,
				routes,
				keys,
				ipRules,
				enforceIpAllowlist: true,
				rateLimiter: limiter,
			})
			expect(emptyDenied.ok).toBe(false)
			if (!emptyDenied.ok) {
				expect(emptyDenied.status).toBe(403)
				expect(emptyDenied.errorCode).toBe('protocol_not_allowed')
			}
		}

		// 4. Allowed path & protocol passes and consumes 1 RPM token
		const ok = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext/transcriptions',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			protocol: async (): Promise<GatewayProtocol> => 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(ok.ok).toBe(true)
		if (ok.ok) expect(ok.protocol).toBe('multipart')

		// 5. Second immediate request hits RPM limit -> 429
		const limited = await authorizeGatewayRequest({
			pathname: '/mai/speechtotext/transcriptions',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			protocol: 'multipart',
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(limited.ok).toBe(false)
		if (!limited.ok) {
			expect(limited.status).toBe(429)
			expect(limited.errorCode).toBe('rate_limited')
		}
	})
})
