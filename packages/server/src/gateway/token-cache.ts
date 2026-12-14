import { ManagedIdentityCredential } from '@azure/identity'

export interface TokenLease {
	token: string
	expiresOnTimestamp: number
}

export type TokenFetcher = (scope: string, clientId?: string) => Promise<TokenLease>

export interface TokenCacheOptions {
	fetcher?: TokenFetcher
	defaultClientId?: string
	now?: () => number
	refreshMarginMs?: number
}

const DEFAULT_REFRESH_MARGIN_MS = 120_000

export interface CredentialLike {
	getToken(scope: string): Promise<{ token: string; expiresOnTimestamp: number } | null>
}

export function createManagedIdentityFetcher(
	credentialFactory: (clientId?: string) => CredentialLike = (clientId) =>
		clientId ? new ManagedIdentityCredential(clientId) : new ManagedIdentityCredential(),
): TokenFetcher {
	const credentials = new Map<string, CredentialLike>()
	return async (scope: string, clientId?: string): Promise<TokenLease> => {
		const credKey = clientId ?? 'system'
		let cred = credentials.get(credKey)
		if (!cred) {
			cred = credentialFactory(clientId)
			credentials.set(credKey, cred)
		}
		const accessToken = await cred.getToken(scope)
		if (!accessToken?.token) {
			throw new Error(`Managed Identity returned empty token for scope "${scope}"`)
		}
		return {
			token: accessToken.token,
			expiresOnTimestamp: accessToken.expiresOnTimestamp,
		}
	}
}

export class ManagedIdentityTokenCache {
	private readonly cache = new Map<string, TokenLease>()
	private readonly inflight = new Map<string, Promise<TokenLease>>()
	private readonly fetcher: TokenFetcher
	private readonly defaultClientId?: string
	private readonly now: () => number
	private readonly refreshMarginMs: number

	constructor(options?: TokenCacheOptions) {
		this.fetcher = options?.fetcher ?? createManagedIdentityFetcher()
		this.defaultClientId = options?.defaultClientId?.trim() || undefined
		this.now = options?.now ?? Date.now
		this.refreshMarginMs = options?.refreshMarginMs ?? DEFAULT_REFRESH_MARGIN_MS
	}

	async getToken(scope: string, clientId?: string): Promise<string> {
		const effectiveClientId = clientId?.trim() || this.defaultClientId
		const cacheKey = `${effectiveClientId || 'system'}::${scope}`
		const cached = this.cache.get(cacheKey)
		if (cached && this.now() < cached.expiresOnTimestamp - this.refreshMarginMs) {
			return cached.token
		}

		let pending = this.inflight.get(cacheKey)
		if (!pending) {
			pending = this.fetcher(scope, effectiveClientId)
				.then((lease) => {
					this.cache.set(cacheKey, lease)
					return lease
				})
				.finally(() => {
					this.inflight.delete(cacheKey)
				})
			this.inflight.set(cacheKey, pending)
		}

		const lease = await pending
		return lease.token
	}

	getActiveEntryCount(): number {
		const current = this.now()
		let count = 0
		for (const lease of this.cache.values()) {
			if (current < lease.expiresOnTimestamp) count++
		}
		return count
	}

	clear(): void {
		this.cache.clear()
		this.inflight.clear()
	}
}
