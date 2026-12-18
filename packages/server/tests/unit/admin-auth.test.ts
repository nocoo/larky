import { describe, expect, test } from 'bun:test'

import { AdminAuthManager } from '../../src/admin/auth.ts'

describe('AdminAuthManager', () => {
	test('allows all requests when no admin token is configured', () => {
		const auth = new AdminAuthManager('')
		expect(auth.isAuthRequired()).toBe(false)
		expect(auth.isAuthenticated(new Request('http://localhost/api/admin/overview'))).toBe(true)
	})

	test('verifies token in constant time and issues signed session cookies', () => {
		let now = 1_700_000_000_000
		const auth = new AdminAuthManager('super-secret-admin-token', { now: () => now })
		expect(auth.isAuthRequired()).toBe(true)

		expect(auth.verifyToken('super-secret-admin-token')).toBe(true)
		expect(auth.verifyToken('wrong-token')).toBe(false)
		expect(auth.verifyToken('short')).toBe(false)

		// Unauthenticated request rejected
		expect(auth.isAuthenticated(new Request('http://localhost/api/admin/overview'))).toBe(false)

		// Direct Bearer header accepted
		expect(
			auth.isAuthenticated(
				new Request('http://localhost/api/admin/overview', {
					headers: { authorization: 'Bearer super-secret-admin-token' },
				}),
			),
		).toBe(true)

		// Signed session cookie accepted until expiry and tamper-evident
		const cookieHeader = auth.createSessionCookie(false)
		expect(cookieHeader).toContain('HttpOnly')
		expect(cookieHeader).toContain('SameSite=Lax')
		const cookiePair = cookieHeader.split(';')[0] ?? ''

		expect(
			auth.isAuthenticated(
				new Request('http://localhost/api/admin/overview', {
					headers: { cookie: cookiePair },
				}),
			),
		).toBe(true)

		// Tampered cookie rejected
		expect(
			auth.isAuthenticated(
				new Request('http://localhost/api/admin/overview', {
					headers: { cookie: `${cookiePair}tampered` },
				}),
			),
		).toBe(false)

		// Expired cookie rejected
		now += 13 * 60 * 60 * 1000
		expect(
			auth.isAuthenticated(
				new Request('http://localhost/api/admin/overview', {
					headers: { cookie: cookiePair },
				}),
			),
		).toBe(false)

		const cleared = auth.clearSessionCookie(true)
		expect(cleared).toContain('Max-Age=0')
		expect(cleared).toContain('Secure')
	})
})
