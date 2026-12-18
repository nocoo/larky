import { describe, expect, test } from 'bun:test'

import { AdminAuthManager } from '../../src/admin/auth.ts'
import {
	type EntraJwk,
	fetchEntraGraphPhoto,
	isAllowedEntraPrincipal,
	loadEntraConfig,
	verifyEntraIdToken,
} from '../../src/admin/entra.ts'

function base64UrlEncode(input: Uint8Array | string): string {
	const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
	return Buffer.from(bytes).toString('base64url')
}

async function createTestRsaSigner(kid: string) {
	const pair = await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256',
		},
		true,
		['sign', 'verify'],
	)
	const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as EntraJwk
	publicJwk.kid = kid

	async function signJwt(
		payload: Record<string, unknown>,
		headerOverrides: Record<string, unknown> = {},
	): Promise<string> {
		const header = { alg: 'RS256', typ: 'JWT', kid, ...headerOverrides }
		const headB64 = base64UrlEncode(JSON.stringify(header))
		const bodyB64 = base64UrlEncode(JSON.stringify(payload))
		const signingInput = new TextEncoder().encode(`${headB64}.${bodyB64}`)
		const sig = new Uint8Array(
			await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, signingInput),
		)
		return `${headB64}.${bodyB64}.${base64UrlEncode(sig)}`
	}

	return { jwks: { keys: [publicJwk] }, signJwt }
}

describe('Entra SPA JWKS verification and allowlist', () => {
	const CLIENT_ID = '11111111-1111-4111-8111-111111111111'
	const TENANT_ID = '22222222-2222-4222-8222-222222222222'
	const OID = '33333333-3333-4333-8333-333333333333'
	const NOW = 1_750_000_000

	test('loads Entra config from env vars and computes redirect URI', () => {
		expect(loadEntraConfig({})).toBeNull()

		const cfg = loadEntraConfig({
			AUTH_MICROSOFT_ENTRA_ID_ID: CLIENT_ID,
			AUTH_MICROSOFT_ENTRA_ID_TENANT_ID: TENANT_ID,
			LARKY_PUBLIC_ORIGIN: 'https://larky.azurecontainerapps.io/',
			LARKY_ADMIN_ALLOWED_OIDS: ` ${OID} `,
			LARKY_ADMIN_ALLOWED_EMAILS: 'Admin@Example.com',
		})
		expect(cfg).toEqual({
			clientId: CLIENT_ID,
			tenantId: TENANT_ID,
			authority: `https://login.microsoftonline.com/${TENANT_ID}`,
			redirectUri: 'https://larky.azurecontainerapps.io/auth/callback',
			publicOrigin: 'https://larky.azurecontainerapps.io',
			allowedOids: [OID],
			allowedEmails: ['admin@example.com'],
		})
	})

	test('verifies valid RS256 ID token and rejects tampered/invalid claims', async () => {
		const { jwks, signJwt } = await createTestRsaSigner('kid-1')
		const basePayload = {
			iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
			aud: CLIENT_ID,
			tid: TENANT_ID,
			oid: OID,
			preferred_username: 'admin@example.com',
			name: 'Example Admin',
			nbf: NOW - 30,
			exp: NOW + 3600,
		}

		const validToken = await signJwt(basePayload)
		const claims = await verifyEntraIdToken(validToken, {
			clientId: CLIENT_ID,
			tenantId: TENANT_ID,
			jwks,
			nowSec: NOW,
		})
		expect(claims.oid).toBe(OID)
		expect(claims.preferred_username).toBe('admin@example.com')

		// Tampered signature
		const tampered = `${validToken.slice(0, -4)}AAAA`
		await expect(
			verifyEntraIdToken(tampered, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('invalid_signature')

		// Wrong alg
		const wrongAlg = await signJwt(basePayload, { alg: 'HS256' })
		await expect(
			verifyEntraIdToken(wrongAlg, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('invalid_alg')

		// Expired
		const expired = await signJwt({ ...basePayload, exp: NOW - 1 })
		await expect(
			verifyEntraIdToken(expired, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('token_expired')

		// Missing oid
		const noOid = await signJwt({ ...basePayload, oid: '' })
		await expect(
			verifyEntraIdToken(noOid, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('missing_oid')

		// Wrong audience
		const wrongAud = await signJwt({ ...basePayload, aud: 'other-client' })
		await expect(
			verifyEntraIdToken(wrongAud, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('invalid_aud')

		// Wrong tenant
		const wrongTid = await signJwt({ ...basePayload, tid: 'other-tenant' })
		await expect(
			verifyEntraIdToken(wrongTid, { clientId: CLIENT_ID, tenantId: TENANT_ID, jwks, nowSec: NOW }),
		).rejects.toThrow('invalid_tid')
	})

	test('enforces admin principal allowlist and fails closed when allowlist is empty', () => {
		const claims = {
			iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
			aud: CLIENT_ID,
			tid: TENANT_ID,
			oid: OID,
			preferred_username: 'admin@example.com',
			name: 'Example Admin',
			exp: NOW + 3600,
		}

		expect(isAllowedEntraPrincipal(claims, { allowedOids: [], allowedEmails: [] })).toBe(false)
		expect(
			isAllowedEntraPrincipal(claims, { allowedOids: [OID.toUpperCase()], allowedEmails: [] }),
		).toBe(true)
		expect(
			isAllowedEntraPrincipal(claims, {
				allowedOids: [],
				allowedEmails: ['admin@example.com'],
			}),
		).toBe(true)
		expect(
			isAllowedEntraPrincipal(claims, {
				allowedOids: ['00000000-0000-0000-0000-000000000000'],
				allowedEmails: ['other@example.com'],
			}),
		).toBe(false)
	})

	test('AdminAuthManager issues and reads signed Entra user session cookies', () => {
		const entra = loadEntraConfig({
			AUTH_MICROSOFT_ENTRA_ID_ID: CLIENT_ID,
			AUTH_MICROSOFT_ENTRA_ID_TENANT_ID: TENANT_ID,
			LARKY_PUBLIC_ORIGIN: 'https://larky.azurecontainerapps.io',
			LARKY_ADMIN_ALLOWED_OIDS: OID,
		})
		const auth = new AdminAuthManager('', {
			entra,
			sessionSecret: 'test-hmac-secret-key',
			now: () => NOW * 1000,
		})

		expect(auth.getMode()).toBe('entra')
		expect(auth.isAuthRequired()).toBe(true)

		const cookieHeader = auth.createSessionCookie(true, {
			oid: OID,
			email: 'admin@example.com',
			name: 'Example Admin',
		})
		const cookiePair = cookieHeader.split(';')[0] ?? ''
		const req = new Request('https://larky.azurecontainerapps.io/api/admin/overview', {
			headers: { cookie: cookiePair },
		})

		expect(auth.isAuthenticated(req)).toBe(true)
		expect(auth.getSessionUser(req)).toEqual({
			oid: OID,
			email: 'admin@example.com',
			name: 'Example Admin',
		})
	})

	test('AdminAuthManager.verifyEntraLogin validates origin, refreshes JWKS on kid miss, and enforces allowlist', async () => {
		const signer1 = await createTestRsaSigner('kid-old')
		const signer2 = await createTestRsaSigner('kid-new')
		let jwksCalls = 0

		const entra = loadEntraConfig({
			AUTH_MICROSOFT_ENTRA_ID_ID: CLIENT_ID,
			AUTH_MICROSOFT_ENTRA_ID_TENANT_ID: TENANT_ID,
			LARKY_PUBLIC_ORIGIN: 'https://larky.azurecontainerapps.io',
			LARKY_ADMIN_ALLOWED_OIDS: OID,
		})
		const auth = new AdminAuthManager('backup-token', {
			entra,
			sessionSecret: 'test-hmac-secret',
			now: () => NOW * 1000,
			jwksFetcher: async () => {
				jwksCalls++
				return jwksCalls === 1 ? signer1.jwks : signer2.jwks
			},
		})

		expect(auth.getMode()).toBe('entra+token')
		expect(auth.getPublicEntraConfig()?.redirectUri).toBe(
			'https://larky.azurecontainerapps.io/auth/callback',
		)

		// Wrong origin -> 403
		const badOrigin = await auth.verifyEntraLogin('any', 'https://evil.example')
		expect(badOrigin.ok).toBe(false)
		if (!badOrigin.ok) expect(badOrigin.status).toBe(403)

		// Token signed by rotated key triggers JWKS refresh and succeeds
		const rotatedJwt = await signer2.signJwt({
			iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
			aud: CLIENT_ID,
			tid: TENANT_ID,
			oid: OID,
			preferred_username: 'admin@example.com',
			name: 'Example Admin',
			exp: NOW + 3600,
		})
		const ok = await auth.verifyEntraLogin(rotatedJwt, 'https://larky.azurecontainerapps.io')
		expect(ok).toEqual({
			ok: true,
			user: { oid: OID, email: 'admin@example.com', name: 'Example Admin' },
		})
		expect(jwksCalls).toBe(2)

		// Unauthorized principal -> 403
		const otherJwt = await signer2.signJwt({
			iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
			aud: CLIENT_ID,
			tid: TENANT_ID,
			oid: '44444444-4444-4444-8444-444444444444',
			preferred_username: 'someone@example.com',
			exp: NOW + 3600,
		})
		const denied = await auth.verifyEntraLogin(otherJwt, 'https://larky.azurecontainerapps.io')
		expect(denied.ok).toBe(false)
		if (!denied.ok) expect(denied.status).toBe(403)

		// Unconfigured Entra -> 503
		const noEntra = new AdminAuthManager('only-token')
		const unconf = await noEntra.verifyEntraLogin(rotatedJwt, null)
		expect(unconf.ok).toBe(false)
		if (!unconf.ok) expect(unconf.status).toBe(503)
	})

	test('fetchEntraGraphPhoto fetches valid images and safely rejects non-image/error payloads', async () => {
		expect(await fetchEntraGraphPhoto('   ')).toBeNull()

		const validBytes = new Uint8Array(64).fill(0xab)
		const okPhoto = await fetchEntraGraphPhoto(
			'tok-1',
			(async () =>
				new Response(validBytes, {
					status: 200,
					headers: { 'content-type': 'image/jpeg; charset=binary' },
				})) as unknown as typeof fetch,
		)
		expect(okPhoto?.contentType).toBe('image/jpeg')
		expect(okPhoto?.data.byteLength).toBe(64)

		expect(
			await fetchEntraGraphPhoto(
				'tok-2',
				(async () => new Response('not found', { status: 404 })) as unknown as typeof fetch,
			),
		).toBeNull()

		// Falls back from 96x96 404 to /me/photo/$value and normalizes octet-stream to image/jpeg
		const fallbackPhoto = await fetchEntraGraphPhoto('tok-fallback', (async (
			url: string | URL | Request,
		) => {
			if (String(url).includes('/photos/96x96/')) {
				return new Response('missing', { status: 404 })
			}
			return new Response(validBytes, {
				status: 200,
				headers: { 'content-type': 'application/octet-stream' },
			})
		}) as unknown as typeof fetch)
		expect(fallbackPhoto?.contentType).toBe('image/jpeg')
		expect(fallbackPhoto?.data.byteLength).toBe(64)

		expect(
			await fetchEntraGraphPhoto(
				'tok-3',
				(async () =>
					new Response(validBytes, {
						status: 200,
						headers: { 'content-type': 'text/html' },
					})) as unknown as typeof fetch,
			),
		).toBeNull()

		expect(
			await fetchEntraGraphPhoto('tok-4', (async () => {
				throw new Error('network down')
			}) as unknown as typeof fetch),
		).toBeNull()
	})
})
