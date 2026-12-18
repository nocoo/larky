import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { AdminAuthMode, AdminEntraPublicConfig, AdminSessionUser } from '@larky/shared'

import {
	type EntraAuthConfig,
	type EntraJwks,
	EntraJwksCache,
	isAllowedEntraPrincipal,
	verifyEntraIdToken,
} from './entra.ts'

const COOKIE_NAME = 'larky_admin_session'
const SESSION_TTL_MS = 12 * 60 * 60 * 1000

interface SessionPayload {
	exp: number
	user: AdminSessionUser | null
}

function sha256Buffer(value: string): Buffer {
	return createHash('sha256').update(value, 'utf8').digest()
}

function constantTimeEquals(a: string, b: string): boolean {
	return timingSafeEqual(sha256Buffer(a), sha256Buffer(b))
}

function parseCookies(header: string | null): Map<string, string> {
	const result = new Map<string, string>()
	if (!header) return result
	for (const part of header.split(';')) {
		const eq = part.indexOf('=')
		if (eq === -1) continue
		const name = part.slice(0, eq).trim()
		const val = part.slice(eq + 1).trim()
		if (name) result.set(name, val)
	}
	return result
}

export interface AdminAuthManagerOptions {
	entra?: EntraAuthConfig | null
	sessionSecret?: string
	jwksFetcher?: (url: string) => Promise<EntraJwks>
	now?: () => number
}

export class AdminAuthManager {
	private readonly token: string
	private readonly entra: EntraAuthConfig | null
	private readonly signingKey: Buffer
	private readonly jwksCache: EntraJwksCache
	private readonly now: () => number

	constructor(adminToken: string | undefined, options?: AdminAuthManagerOptions) {
		this.token = adminToken?.trim() ?? ''
		this.entra = options?.entra ?? null
		const secretMaterial =
			options?.sessionSecret?.trim() || this.token || randomBytes(32).toString('hex')
		this.signingKey = createHash('sha256')
			.update(`larky-admin-session::${secretMaterial}`, 'utf8')
			.digest()
		this.now = options?.now ?? Date.now
		this.jwksCache = new EntraJwksCache({
			fetcher: options?.jwksFetcher,
			now: this.now,
		})
	}

	getMode(): AdminAuthMode {
		const hasToken = this.token.length > 0
		const hasEntra = this.entra !== null
		if (hasEntra && hasToken) return 'entra+token'
		if (hasEntra) return 'entra'
		if (hasToken) return 'token'
		return 'none'
	}

	isAuthRequired(): boolean {
		return this.getMode() !== 'none'
	}

	getPublicEntraConfig(requestOrigin?: string): AdminEntraPublicConfig | null {
		if (!this.entra) return null
		const origin = this.entra.publicOrigin ?? requestOrigin ?? ''
		return {
			clientId: this.entra.clientId,
			tenantId: this.entra.tenantId,
			authority: this.entra.authority,
			redirectUri: origin ? `${origin}/auth/callback` : this.entra.redirectUri,
		}
	}

	verifyToken(candidate: string): boolean {
		if (!this.token) return !this.isAuthRequired()
		if (!candidate) return false
		return constantTimeEquals(candidate.trim(), this.token)
	}

	async verifyEntraLogin(
		idToken: string,
		originHeader: string | null,
	): Promise<
		| { ok: true; user: AdminSessionUser }
		| { ok: false; status: number; code: string; message: string }
	> {
		if (!this.entra) {
			return {
				ok: false,
				status: 503,
				code: 'entra_not_configured',
				message: 'Microsoft Entra ID authentication is not configured',
			}
		}

		if (this.entra.publicOrigin && originHeader) {
			const cleanOrigin = originHeader.trim().replace(/\/+$/, '')
			if (cleanOrigin !== this.entra.publicOrigin) {
				return {
					ok: false,
					status: 403,
					code: 'forbidden_origin',
					message: 'Request origin does not match configured public origin',
				}
			}
		}

		let claims: Awaited<ReturnType<typeof verifyEntraIdToken>>
		try {
			const jwks = await this.jwksCache.getJwks(this.entra.tenantId, false)
			try {
				claims = await verifyEntraIdToken(idToken, {
					clientId: this.entra.clientId,
					tenantId: this.entra.tenantId,
					jwks,
					nowSec: Math.floor(this.now() / 1000),
				})
			} catch (err) {
				if (err instanceof Error && err.message === 'unknown_kid') {
					const freshJwks = await this.jwksCache.getJwks(this.entra.tenantId, true)
					claims = await verifyEntraIdToken(idToken, {
						clientId: this.entra.clientId,
						tenantId: this.entra.tenantId,
						jwks: freshJwks,
						nowSec: Math.floor(this.now() / 1000),
					})
				} else {
					throw err
				}
			}
		} catch (err) {
			const code = err instanceof Error ? err.message : 'invalid_id_token'
			return {
				ok: false,
				status: 401,
				code,
				message: 'Microsoft Entra ID token verification failed',
			}
		}

		if (
			!isAllowedEntraPrincipal(claims, {
				allowedOids: this.entra.allowedOids,
				allowedEmails: this.entra.allowedEmails,
			})
		) {
			return {
				ok: false,
				status: 403,
				code: 'entra_user_not_allowed',
				message: 'This Microsoft account is not authorized to access Larky Admin',
			}
		}

		const user: AdminSessionUser = {
			oid: claims.oid ?? '',
			email: claims.email ?? claims.preferred_username ?? '',
			name: claims.name ?? claims.preferred_username ?? claims.email ?? 'Admin',
		}
		return { ok: true, user }
	}

	private signPayload(payload: string): string {
		return createHmac('sha256', this.signingKey).update(payload, 'utf8').digest('base64url')
	}

	createSessionCookie(secure: boolean, user: AdminSessionUser | null = null): string {
		const session: SessionPayload = {
			exp: this.now() + SESSION_TTL_MS,
			user,
		}
		const encoded = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')
		const payload = `v2.${encoded}`
		const sig = this.signPayload(payload)
		const attrs = [
			`${COOKIE_NAME}=${payload}.${sig}`,
			'Path=/',
			'HttpOnly',
			'SameSite=Lax',
			`Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
		]
		if (secure) attrs.push('Secure')
		return attrs.join('; ')
	}

	clearSessionCookie(secure: boolean): string {
		const attrs = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
		if (secure) attrs.push('Secure')
		return attrs.join('; ')
	}

	private readSession(req: Request): SessionPayload | null {
		const cookies = parseCookies(req.headers.get('cookie'))
		const raw = cookies.get(COOKIE_NAME)
		if (!raw) return null

		const parts = raw.split('.')
		if (parts.length !== 3) return null
		const [version, encoded, sig] = parts
		if (version !== 'v2' || !encoded || !sig) return null

		const expectedSig = this.signPayload(`${version}.${encoded}`)
		if (!constantTimeEquals(sig, expectedSig)) return null

		try {
			const parsed = JSON.parse(
				Buffer.from(encoded, 'base64url').toString('utf8'),
			) as SessionPayload
			if (!Number.isFinite(parsed.exp) || parsed.exp <= this.now()) return null
			return parsed
		} catch {
			return null
		}
	}

	getSessionUser(req: Request): AdminSessionUser | null {
		return this.readSession(req)?.user ?? null
	}

	isAuthenticated(req: Request): boolean {
		if (!this.isAuthRequired()) return true

		if (this.token) {
			const authHeader = req.headers.get('authorization')?.trim()
			if (authHeader) {
				const bearer = /^bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim()
				if (bearer && this.verifyToken(bearer)) return true
			}
		}

		return this.readSession(req) !== null
	}
}
