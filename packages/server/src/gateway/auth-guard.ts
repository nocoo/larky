import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import {
	evaluateIpAccess,
	type GatewayProtocol,
	type GatewayRoute,
	type IpRule,
	isIpInCidrList,
	type ProxyKeyRecord,
} from '@larky/shared'

import { matchRoute } from './router.ts'

export function hashApiKey(plaintext: string): string {
	return createHash('sha256').update(plaintext, 'utf8').digest('hex')
}

export function generateProxyApiKey(): {
	plaintextKey: string
	keyPrefix: string
	keyHash: string
} {
	const token = randomBytes(24).toString('base64url')
	const plaintextKey = `lky_${token}`
	return {
		plaintextKey,
		keyPrefix: `${plaintextKey.slice(0, 12)}...`,
		keyHash: hashApiKey(plaintextKey),
	}
}

function safeHexEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false
	const bufA = Buffer.from(a, 'utf8')
	const bufB = Buffer.from(b, 'utf8')
	if (bufA.length !== bufB.length) return false
	return timingSafeEqual(bufA, bufB)
}

export function verifyProxyKey(
	plaintext: string,
	keys: readonly ProxyKeyRecord[],
	nowMs = Date.now(),
): ProxyKeyRecord | null {
	if (!plaintext) return null
	const candidateHash = hashApiKey(plaintext)
	let matched: ProxyKeyRecord | null = null

	// Scan all entries to avoid early-exit timing leaks
	for (const key of keys) {
		if (safeHexEqual(candidateHash, key.keyHash)) {
			matched = key
		}
	}

	if (!matched || !matched.enabled) return null
	if (matched.expiresAt && Date.parse(matched.expiresAt) <= nowMs) return null
	return matched
}

export function isRouteAllowedForKey(key: ProxyKeyRecord, route: GatewayRoute): boolean {
	return key.allowedRoutes.some(
		(allowed) => allowed === '*' || allowed === route.id || allowed === route.prefix,
	)
}

export function isProtocolAllowed(
	protocol: GatewayProtocol,
	allowedProtocols: readonly GatewayProtocol[] | undefined,
): boolean {
	if (!Array.isArray(allowedProtocols) || allowedProtocols.length === 0) return false
	return allowedProtocols.includes(protocol)
}

export function isWebSocketUpgrade(headers: Headers): boolean {
	const upgrade = headers.get('upgrade')
	if (!upgrade) return false
	return upgrade.split(',').some((token) => token.trim().toLowerCase() === 'websocket')
}

export function classifyRequestProtocolFromMeta(
	headers: Headers,
	searchParams?: URLSearchParams,
): GatewayProtocol {
	if (isWebSocketUpgrade(headers)) return 'websocket'
	const contentType = headers.get('content-type')?.trim().toLowerCase() ?? ''
	if (contentType.startsWith('multipart/')) return 'multipart'
	const accept = headers.get('accept')?.toLowerCase() ?? ''
	if (accept.includes('text/event-stream')) return 'sse'
	if (
		searchParams?.get('alt')?.toLowerCase() === 'sse' ||
		searchParams?.get('stream')?.toLowerCase() === 'true'
	) {
		return 'sse'
	}
	return 'rest'
}

export function isJsonStreamPayload(rawBytes: Uint8Array): boolean {
	if (rawBytes.byteLength === 0) return false
	try {
		const parsed: unknown = JSON.parse(new TextDecoder('utf-8').decode(rawBytes))
		return (
			typeof parsed === 'object' &&
			parsed !== null &&
			!Array.isArray(parsed) &&
			(parsed as Record<string, unknown>).stream === true
		)
	} catch {
		return false
	}
}

export interface RateLimitDecision {
	allowed: boolean
	remaining: number
	retryAfterSeconds: number
}

export class SlidingWindowRateLimiter {
	private readonly buckets = new Map<string, number[]>()
	private readonly now: () => number
	private readonly windowMs: number

	constructor(now: () => number = Date.now, windowMs = 60_000) {
		this.now = now
		this.windowMs = windowMs
	}

	consume(keyId: string, rpmLimit: number): RateLimitDecision {
		const current = this.now()
		const cutoff = current - this.windowMs
		const timestamps = this.buckets.get(keyId) ?? []
		const active = timestamps.filter((ts) => ts > cutoff)

		if (active.length >= rpmLimit) {
			const oldest = active[0] ?? current
			const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - current) / 1000))
			this.buckets.set(keyId, active)
			return { allowed: false, remaining: 0, retryAfterSeconds }
		}

		active.push(current)
		this.buckets.set(keyId, active)
		return {
			allowed: true,
			remaining: Math.max(0, rpmLimit - active.length),
			retryAfterSeconds: 0,
		}
	}

	getCount(keyId: string): number {
		const cutoff = this.now() - this.windowMs
		const timestamps = this.buckets.get(keyId)
		if (!timestamps || timestamps.length === 0) return 0
		let count = 0
		for (const ts of timestamps) {
			if (ts > cutoff) count++
		}
		return count
	}
}

export type GatewayAuthResult =
	| {
			ok: true
			key: ProxyKeyRecord
			route: GatewayRoute
			forwardedPath: string
			protocol: GatewayProtocol
	  }
	| {
			ok: false
			status: number
			errorCode: string
			message: string
			owner: string | null
			routeId: string | null
			protocol?: GatewayProtocol
			retryAfterSeconds?: number
	  }

export async function authorizeGatewayRequest(params: {
	pathname: string
	sourceIp: string
	inboundKey: string | null
	protocol:
		| GatewayProtocol
		| ((route: GatewayRoute, key: ProxyKeyRecord) => Promise<GatewayProtocol> | GatewayProtocol)
	routes: readonly GatewayRoute[]
	keys: readonly ProxyKeyRecord[]
	ipRules: readonly IpRule[]
	enforceIpAllowlist: boolean
	rateLimiter: SlidingWindowRateLimiter
	nowMs?: number
}): Promise<GatewayAuthResult> {
	const ipDecision = evaluateIpAccess(params.sourceIp, params.ipRules, params.enforceIpAllowlist)
	if (!ipDecision.allowed) {
		return {
			ok: false,
			status: 403,
			errorCode: 'ip_not_allowed',
			message: 'Source IP address is not allowed',
			owner: null,
			routeId: null,
		}
	}

	if (!params.inboundKey) {
		return {
			ok: false,
			status: 401,
			errorCode: 'missing_api_key',
			message: 'Missing Proxy API Key',
			owner: null,
			routeId: null,
		}
	}

	const key = verifyProxyKey(params.inboundKey, params.keys, params.nowMs)
	if (!key) {
		return {
			ok: false,
			status: 401,
			errorCode: 'invalid_api_key',
			message: 'Invalid, disabled, or expired Proxy API Key',
			owner: null,
			routeId: null,
		}
	}

	if (key.allowedCidrs.length > 0 && !isIpInCidrList(params.sourceIp, key.allowedCidrs)) {
		return {
			ok: false,
			status: 403,
			errorCode: 'key_cidr_denied',
			message: 'Source IP is outside the key CIDR policy',
			owner: key.owner,
			routeId: null,
		}
	}

	const matched = matchRoute(params.pathname, params.routes)
	if (!matched) {
		return {
			ok: false,
			status: 404,
			errorCode: 'route_not_found',
			message: 'No gateway route matches the request path',
			owner: key.owner,
			routeId: null,
		}
	}

	if (!matched.ok) {
		return {
			ok: false,
			status: 403,
			errorCode: 'path_not_allowed',
			message: 'Sub-path is not permitted on this route',
			owner: key.owner,
			routeId: matched.route.id,
		}
	}

	if (!isRouteAllowedForKey(key, matched.route)) {
		return {
			ok: false,
			status: 403,
			errorCode: 'route_forbidden',
			message: 'API key is not authorized for this route',
			owner: key.owner,
			routeId: matched.route.id,
		}
	}

	const actualProtocol =
		typeof params.protocol === 'function'
			? await params.protocol(matched.route, key)
			: params.protocol

	if (!isProtocolAllowed(actualProtocol, matched.route.protocols)) {
		return {
			ok: false,
			status: 403,
			errorCode: 'protocol_not_allowed',
			message: `Protocol "${actualProtocol}" is not allowed on this route`,
			owner: key.owner,
			routeId: matched.route.id,
			protocol: actualProtocol,
		}
	}

	if (key.rpmLimit !== null) {
		const limit = params.rateLimiter.consume(key.id, key.rpmLimit)
		if (!limit.allowed) {
			return {
				ok: false,
				status: 429,
				errorCode: 'rate_limited',
				message: 'Rate limit exceeded for API key',
				owner: key.owner,
				routeId: matched.route.id,
				protocol: actualProtocol,
				retryAfterSeconds: limit.retryAfterSeconds,
			}
		}
	}

	return {
		ok: true,
		key,
		route: matched.route,
		forwardedPath: matched.forwardedPath,
		protocol: actualProtocol,
	}
}
