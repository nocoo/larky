export interface EntraJwk {
	kid?: string
	kty?: string
	n?: string
	e?: string
}

export interface EntraJwks {
	keys: EntraJwk[]
}

export interface EntraIdTokenClaims {
	iss: string
	aud: string
	tid: string
	oid?: string
	sub?: string
	exp: number
	nbf?: number
	name?: string
	email?: string
	preferred_username?: string
}

export interface EntraAuthConfig {
	clientId: string
	tenantId: string
	authority: string
	redirectUri: string
	publicOrigin: string | null
	allowedOids: string[]
	allowedEmails: string[]
}

function parseCsvList(raw: string | undefined): string[] {
	if (!raw) return []
	return raw
		.split(',')
		.map((item) => item.trim().toLowerCase())
		.filter(Boolean)
}

function normalizeOrigin(raw: string | undefined): string | null {
	const trimmed = raw?.trim()
	if (!trimmed) return null
	try {
		const url = new URL(trimmed)
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
		return url.origin
	} catch {
		return null
	}
}

export function loadEntraConfig(env: Record<string, string | undefined>): EntraAuthConfig | null {
	const clientId = (env.AUTH_MICROSOFT_ENTRA_ID_ID ?? env.LARKY_ENTRA_CLIENT_ID ?? '').trim()
	const tenantId = (env.AUTH_MICROSOFT_ENTRA_ID_TENANT_ID ?? env.LARKY_ENTRA_TENANT_ID ?? '').trim()
	if (!clientId || !tenantId) return null

	const publicOrigin = normalizeOrigin(env.LARKY_PUBLIC_ORIGIN ?? env.AUTH_URL)
	return {
		clientId,
		tenantId,
		authority: `https://login.microsoftonline.com/${tenantId}`,
		redirectUri: publicOrigin ? `${publicOrigin}/auth/callback` : '/auth/callback',
		publicOrigin,
		allowedOids: parseCsvList(env.LARKY_ADMIN_ALLOWED_OIDS),
		allowedEmails: parseCsvList(env.LARKY_ADMIN_ALLOWED_EMAILS),
	}
}

export function entraJwksUrl(tenantId: string): string {
	return `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`
}

export function expectedEntraIssuer(tenantId: string): string {
	return `https://login.microsoftonline.com/${tenantId}/v2.0`
}

function decodeBase64Url(segment: string): Uint8Array {
	return new Uint8Array(Buffer.from(segment, 'base64url'))
}

function decodeJwt(token: string): {
	header: { alg?: string; kid?: string }
	payload: EntraIdTokenClaims
	signingInput: Uint8Array
	signature: Uint8Array
} {
	const parts = token.split('.')
	if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
		throw new Error('malformed_jwt')
	}
	const header = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0]))) as {
		alg?: string
		kid?: string
	}
	const payload = JSON.parse(
		new TextDecoder().decode(decodeBase64Url(parts[1])),
	) as EntraIdTokenClaims
	return {
		header,
		payload,
		signingInput: new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
		signature: decodeBase64Url(parts[2]),
	}
}

async function importRsaVerifyKey(jwk: EntraJwk): Promise<CryptoKey> {
	if (jwk.kty !== 'RSA' || !jwk.n || !jwk.e) {
		throw new Error('unsupported_jwk')
	}
	return crypto.subtle.importKey(
		'jwk',
		{ kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['verify'],
	)
}

export async function verifyEntraIdToken(
	token: string,
	input: {
		clientId: string
		tenantId: string
		jwks: EntraJwks
		nowSec?: number
	},
): Promise<EntraIdTokenClaims> {
	const decoded = decodeJwt(token)
	if (decoded.header.alg !== 'RS256') {
		throw new Error('invalid_alg')
	}
	const jwk = input.jwks.keys.find((key) => key.kid && key.kid === decoded.header.kid)
	if (!jwk) {
		throw new Error('unknown_kid')
	}

	const key = await importRsaVerifyKey(jwk)
	const verified = await crypto.subtle.verify(
		'RSASSA-PKCS1-v1_5',
		key,
		new Uint8Array(decoded.signature),
		new Uint8Array(decoded.signingInput),
	)
	if (!verified) {
		throw new Error('invalid_signature')
	}

	const now = input.nowSec ?? Math.floor(Date.now() / 1000)
	if (!Number.isFinite(decoded.payload.exp) || decoded.payload.exp <= now) {
		throw new Error('token_expired')
	}
	if (decoded.payload.nbf !== undefined && decoded.payload.nbf > now + 60) {
		throw new Error('token_not_yet_valid')
	}
	if (decoded.payload.iss !== expectedEntraIssuer(input.tenantId)) {
		throw new Error('invalid_iss')
	}
	if (decoded.payload.aud !== input.clientId) {
		throw new Error('invalid_aud')
	}
	if (decoded.payload.tid !== input.tenantId) {
		throw new Error('invalid_tid')
	}
	if (!decoded.payload.oid?.trim()) {
		throw new Error('missing_oid')
	}
	return decoded.payload
}

export function isAllowedEntraPrincipal(
	claims: EntraIdTokenClaims,
	allowlist: { allowedOids: readonly string[]; allowedEmails: readonly string[] },
): boolean {
	const oids = allowlist.allowedOids.map((v) => v.trim().toLowerCase()).filter(Boolean)
	const emails = allowlist.allowedEmails.map((v) => v.trim().toLowerCase()).filter(Boolean)
	if (oids.length === 0 && emails.length === 0) {
		return false
	}

	const oid = claims.oid?.trim().toLowerCase() ?? ''
	if (oid && oids.includes(oid)) {
		return true
	}

	const candidateEmails = [claims.email, claims.preferred_username]
		.map((v) => v?.trim().toLowerCase() ?? '')
		.filter(Boolean)
	return candidateEmails.some((addr) => emails.includes(addr))
}

export class EntraJwksCache {
	private cached: { jwks: EntraJwks; fetchedAt: number } | null = null
	private readonly ttlMs: number
	private readonly fetcher: (url: string) => Promise<EntraJwks>
	private readonly now: () => number

	constructor(options?: {
		ttlMs?: number
		fetcher?: (url: string) => Promise<EntraJwks>
		now?: () => number
	}) {
		this.ttlMs = options?.ttlMs ?? 15 * 60 * 1000
		this.fetcher =
			options?.fetcher ??
			(async (url: string) => {
				const res = await fetch(url, { cache: 'no-store' })
				if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`)
				return (await res.json()) as EntraJwks
			})
		this.now = options?.now ?? Date.now
	}

	async getJwks(tenantId: string, forceRefresh = false): Promise<EntraJwks> {
		if (!forceRefresh && this.cached && this.now() - this.cached.fetchedAt < this.ttlMs) {
			return this.cached.jwks
		}
		const jwks = await this.fetcher(entraJwksUrl(tenantId))
		this.cached = { jwks, fetchedAt: this.now() }
		return jwks
	}
}

export interface GraphPhotoPayload {
	contentType: string
	data: Uint8Array
}

export type GraphPhotoFetcher = (accessToken: string) => Promise<GraphPhotoPayload | null>

const MAX_AVATAR_BYTES = 1024 * 1024
const GRAPH_PHOTO_ENDPOINTS = [
	'https://graph.microsoft.com/v1.0/me/photos/96x96/$value',
	'https://graph.microsoft.com/v1.0/me/photo/$value',
] as const

export async function fetchEntraGraphPhoto(
	accessToken: string,
	fetchImpl: typeof fetch = fetch,
): Promise<GraphPhotoPayload | null> {
	const token = accessToken.trim()
	if (!token) return null

	for (const endpoint of GRAPH_PHOTO_ENDPOINTS) {
		try {
			const res = await fetchImpl(endpoint, {
				headers: { Authorization: `Bearer ${token}` },
				signal: AbortSignal.timeout(8000),
			})
			if (!res.ok) continue
			const rawCt = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
			if (rawCt.startsWith('text/') || rawCt.includes('json') || rawCt.includes('xml')) {
				continue
			}
			const buf = new Uint8Array(await res.arrayBuffer())
			if (buf.byteLength < 32 || buf.byteLength > MAX_AVATAR_BYTES) continue
			const contentType = rawCt.startsWith('image/') ? rawCt : 'image/jpeg'
			return { contentType, data: buf }
		} catch {
			// Try fallback endpoint or return null cleanly
		}
	}
	return null
}
