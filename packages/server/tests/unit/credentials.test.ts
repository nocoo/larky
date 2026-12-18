import { describe, expect, test } from 'bun:test'

import {
	MissingUpstreamSecretError,
	resolveUpstreamCredential,
} from '../../src/gateway/credentials.ts'
import { ManagedIdentityTokenCache } from '../../src/gateway/token-cache.ts'

describe('resolveUpstreamCredential', () => {
	test('acquires Entra Managed Identity bearer token via cache', async () => {
		const cache = new ManagedIdentityTokenCache({
			fetcher: async (scope, clientId) => ({
				token: `mi:${clientId ?? 'sys'}:${scope}`,
				expiresOnTimestamp: Date.now() + 600_000,
			}),
		})

		const cred = await resolveUpstreamCredential(
			{ kind: 'entra_mi', scope: 'https://ai.azure.com/.default', clientId: 'uami-1' },
			cache,
			{},
		)
		expect(cred).toEqual({
			headerName: 'authorization',
			headerValue: 'Bearer mi:uami-1:https://ai.azure.com/.default',
		})
	})

	test('injects upstream_key in api-key, authorization_bearer, and x-goog-api-key modes', async () => {
		const cache = new ManagedIdentityTokenCache()
		const env = {
			DEEPSEEK_KEY: 'sk-deepseek-123',
			GEMINI_KEY: 'gm-key-456',
			AZURE_LEGACY_KEY: 'az-key-789',
		}

		expect(
			await resolveUpstreamCredential(
				{ kind: 'upstream_key', secretEnv: 'DEEPSEEK_KEY', headerMode: 'authorization_bearer' },
				cache,
				env,
			),
		).toEqual({ headerName: 'authorization', headerValue: 'Bearer sk-deepseek-123' })

		expect(
			await resolveUpstreamCredential(
				{ kind: 'upstream_key', secretEnv: 'GEMINI_KEY', headerMode: 'x-goog-api-key' },
				cache,
				env,
			),
		).toEqual({ headerName: 'x-goog-api-key', headerValue: 'gm-key-456' })

		expect(
			await resolveUpstreamCredential(
				{ kind: 'upstream_key', secretEnv: 'AZURE_LEGACY_KEY', headerMode: 'api-key' },
				cache,
				env,
			),
		).toEqual({ headerName: 'api-key', headerValue: 'az-key-789' })
	})

	test('throws MissingUpstreamSecretError when referenced env var is unset', async () => {
		const cache = new ManagedIdentityTokenCache()
		await expect(
			resolveUpstreamCredential(
				{ kind: 'upstream_key', secretEnv: 'UNSET_SECRET', headerMode: 'api-key' },
				cache,
				{},
			),
		).rejects.toBeInstanceOf(MissingUpstreamSecretError)
	})
})
