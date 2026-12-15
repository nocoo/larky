import { describe, expect, test } from 'bun:test'
import type { GatewayRoute, IpRule, ProxyKeyRecord } from '@larky/shared'
import {
	SlidingWindowRateLimiter,
	authorizeGatewayRequest,
	generateProxyApiKey,
	hashApiKey,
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

	test('authorizes full request pipeline: IP -> Key -> Route -> Key Policy -> Per-key CIDR -> RPM', () => {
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
		]
		const keys: ProxyKeyRecord[] = [
			{
				id: 'k1',
				name: 'Speedo',
				owner: 'speedo-dev',
				keyPrefix: gen.keyPrefix,
				keyHash: gen.keyHash,
				allowedRoutes: ['mai'],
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
		]
		const limiter = new SlidingWindowRateLimiter(() => 1_000_000)

		// 1. Blocked by global IP allowlist -> 403
		const ipDenied = authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '203.0.113.9',
			inboundKey: gen.plaintextKey,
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
		const noKey = authorizeGatewayRequest({
			pathname: '/mai/speechtotext',
			sourceIp: '10.0.0.5',
			inboundKey: null,
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(noKey.ok).toBe(false)
		if (!noKey.ok) expect(noKey.status).toBe(401)

		// 3. Unknown route -> 404
		const notFound = authorizeGatewayRequest({
			pathname: '/unknown/v1',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(notFound.ok).toBe(false)
		if (!notFound.ok) expect(notFound.status).toBe(404)

		// 4. Allowed path passes and consumes 1 RPM token
		const ok = authorizeGatewayRequest({
			pathname: '/mai/speechtotext/transcriptions',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
			routes,
			keys,
			ipRules,
			enforceIpAllowlist: true,
			rateLimiter: limiter,
		})
		expect(ok.ok).toBe(true)

		// 5. Second immediate request hits RPM limit -> 429
		const limited = authorizeGatewayRequest({
			pathname: '/mai/speechtotext/transcriptions',
			sourceIp: '10.0.0.5',
			inboundKey: gen.plaintextKey,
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
