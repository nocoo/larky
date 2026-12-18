import type { UpstreamAuthProfile } from '@larky/shared'

import type { OutboundCredential } from './headers.ts'
import type { ManagedIdentityTokenCache } from './token-cache.ts'

export class MissingUpstreamSecretError extends Error {
	readonly secretEnv: string

	constructor(secretEnv: string) {
		super(`Upstream secret environment variable "${secretEnv}" is not configured`)
		this.name = 'MissingUpstreamSecretError'
		this.secretEnv = secretEnv
	}
}

export async function resolveUpstreamCredential(
	auth: UpstreamAuthProfile,
	tokenCache: ManagedIdentityTokenCache,
	env: Record<string, string | undefined>,
): Promise<OutboundCredential> {
	if (auth.kind === 'entra_mi') {
		const token = await tokenCache.getToken(auth.scope, auth.clientId)
		return {
			headerName: 'authorization',
			headerValue: `Bearer ${token}`,
		}
	}

	const secret = env[auth.secretEnv]?.trim()
	if (!secret) {
		throw new MissingUpstreamSecretError(auth.secretEnv)
	}

	switch (auth.headerMode) {
		case 'api-key':
			return { headerName: 'api-key', headerValue: secret }
		case 'x-goog-api-key':
			return { headerName: 'x-goog-api-key', headerValue: secret }
		case 'authorization_bearer':
			return { headerName: 'authorization', headerValue: `Bearer ${secret}` }
	}
}
