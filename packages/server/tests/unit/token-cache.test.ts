import { describe, expect, test } from 'bun:test'

import {
	createManagedIdentityFetcher,
	ManagedIdentityTokenCache,
} from '../../src/gateway/token-cache.ts'

describe('ManagedIdentityTokenCache', () => {
	test('caches tokens by (clientId, scope) and refreshes 120s before expiry', async () => {
		let now = 1_000_000
		let calls = 0

		const cache = new ManagedIdentityTokenCache({
			now: () => now,
			refreshMarginMs: 120_000,
			fetcher: async (scope, clientId) => {
				calls++
				return {
					token: `tok-${calls}-${clientId ?? 'system'}-${scope}`,
					expiresOnTimestamp: now + 300_000,
				}
			},
		})

		const t1 = await cache.getToken('https://ai.azure.com/.default')
		const t2 = await cache.getToken('https://ai.azure.com/.default')
		expect(t1).toBe(t2)
		expect(calls).toBe(1)

		// Different clientId gets isolated cache slot
		const tClient = await cache.getToken('https://ai.azure.com/.default', 'uami-1')
		expect(tClient).not.toBe(t1)
		expect(calls).toBe(2)

		// Advance 179s: still valid (121s remaining > 120s margin)
		now += 179_000
		expect(await cache.getToken('https://ai.azure.com/.default')).toBe(t1)
		expect(calls).toBe(2)

		// Advance 2s more: 119s remaining <= 120s margin -> proactive refresh
		now += 2_000
		const t3 = await cache.getToken('https://ai.azure.com/.default')
		expect(t3).not.toBe(t1)
		expect(calls).toBe(3)
	})

	test('deduplicates concurrent inflight token acquisitions for the same key', async () => {
		let calls = 0
		let resolveFetch!: (val: { token: string; expiresOnTimestamp: number }) => void

		const cache = new ManagedIdentityTokenCache({
			now: () => 1_000_000,
			fetcher: () => {
				calls++
				return new Promise((resolve) => {
					resolveFetch = resolve
				})
			},
		})

		const p1 = cache.getToken('https://ai.azure.com/.default')
		const p2 = cache.getToken('https://ai.azure.com/.default')
		const p3 = cache.getToken('https://ai.azure.com/.default')

		expect(calls).toBe(1)
		resolveFetch({ token: 'shared-token', expiresOnTimestamp: 2_000_000 })

		const results = await Promise.all([p1, p2, p3])
		expect(results).toEqual(['shared-token', 'shared-token', 'shared-token'])
		expect(calls).toBe(1)
	})

	test('clears inflight slot after fetch error so subsequent calls retry cleanly', async () => {
		let calls = 0
		const cache = new ManagedIdentityTokenCache({
			now: () => 1_000_000,
			fetcher: async () => {
				calls++
				if (calls === 1) throw new Error('IMDS timeout')
				return { token: 'recovered-token', expiresOnTimestamp: 2_000_000 }
			},
		})

		await expect(cache.getToken('https://ai.azure.com/.default')).rejects.toThrow('IMDS timeout')
		const recovered = await cache.getToken('https://ai.azure.com/.default')
		expect(recovered).toBe('recovered-token')
		expect(calls).toBe(2)

		cache.clear()
		await cache.getToken('https://ai.azure.com/.default')
		expect(calls).toBe(3)
	})

	test('createManagedIdentityFetcher reuses credential instances per clientId and rejects empty tokens', async () => {
		const createdClients: Array<string | undefined> = []
		const fetcher = createManagedIdentityFetcher((clientId) => {
			createdClients.push(clientId)
			return {
				async getToken(scope) {
					if (scope === 'empty') return null
					return { token: `mi-${clientId ?? 'sys'}-${scope}`, expiresOnTimestamp: 9_999_999 }
				},
			}
		})

		const first = await fetcher('https://ai.azure.com/.default')
		const second = await fetcher('https://cognitiveservices.azure.com/.default')
		const uami = await fetcher('https://ai.azure.com/.default', 'uami-abc')
		expect(first.token).toBe('mi-sys-https://ai.azure.com/.default')
		expect(second.token).toBe('mi-sys-https://cognitiveservices.azure.com/.default')
		expect(uami.token).toBe('mi-uami-abc-https://ai.azure.com/.default')
		expect(createdClients).toEqual([undefined, 'uami-abc'])

		await expect(fetcher('empty')).rejects.toThrow('empty token')
	})

	test('falls back to defaultClientId when route does not specify clientId', async () => {
		const seenClientIds: Array<string | undefined> = []
		const cache = new ManagedIdentityTokenCache({
			defaultClientId: 'uami-default-123',
			fetcher: async (scope, clientId) => {
				seenClientIds.push(clientId)
				return { token: `tok:${clientId}:${scope}`, expiresOnTimestamp: Date.now() + 600_000 }
			},
		})

		const t1 = await cache.getToken('https://ai.azure.com/.default')
		const t2 = await cache.getToken('https://ai.azure.com/.default', 'uami-override-456')
		expect(t1).toBe('tok:uami-default-123:https://ai.azure.com/.default')
		expect(t2).toBe('tok:uami-override-456:https://ai.azure.com/.default')
		expect(seenClientIds).toEqual(['uami-default-123', 'uami-override-456'])
	})
})
