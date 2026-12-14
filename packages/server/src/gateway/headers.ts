import { normalizeIp } from '@larky/shared'

const HOP_BY_HOP_HEADERS = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
])

const STRIPPED_INBOUND_HEADERS = new Set(['api-key', 'x-api-key', 'authorization', 'host'])

export interface OutboundCredential {
	headerName: 'authorization' | 'api-key' | 'x-goog-api-key'
	headerValue: string
}

export function extractInboundApiKey(headers: Headers): string | null {
	const apiKey = headers.get('api-key')?.trim()
	if (apiKey) return apiKey

	const xApiKey = headers.get('x-api-key')?.trim()
	if (xApiKey) return xApiKey

	const auth = headers.get('authorization')?.trim()
	if (auth) {
		const match = /^bearer\s+(.+)$/i.exec(auth)
		const token = match?.[1]?.trim()
		if (token) return token
	}

	return null
}

function collectConnectionHeaders(headers: Headers): Set<string> {
	const extras = new Set<string>()
	const conn = headers.get('connection')
	if (!conn) return extras
	for (const part of conn.split(',')) {
		const token = part.trim().toLowerCase()
		if (token) extras.add(token)
	}
	return extras
}

export function buildOutboundHeaders(inbound: Headers, credential: OutboundCredential): Headers {
	const out = new Headers()
	const dynamicHop = collectConnectionHeaders(inbound)

	inbound.forEach((value, key) => {
		const lower = key.toLowerCase()
		if (
			HOP_BY_HOP_HEADERS.has(lower) ||
			STRIPPED_INBOUND_HEADERS.has(lower) ||
			dynamicHop.has(lower)
		) {
			return
		}
		out.append(key, value)
	})

	out.set(credential.headerName, credential.headerValue)
	return out
}

export function filterResponseHeaders(upstream: Headers): Headers {
	const out = new Headers()
	const dynamicHop = collectConnectionHeaders(upstream)

	upstream.forEach((value, key) => {
		const lower = key.toLowerCase()
		if (HOP_BY_HOP_HEADERS.has(lower) || dynamicHop.has(lower)) {
			return
		}
		out.append(key, value)
	})

	return out
}

export function extractClientIp(
	req: Request,
	socketAddress: string | null | undefined,
	trustProxyHeaders: boolean,
): string {
	if (trustProxyHeaders) {
		const cfIp = req.headers.get('cf-connecting-ip')?.trim()
		if (cfIp) {
			const normalized = normalizeIp(cfIp)
			if (normalized) return normalized
		}

		const xff = req.headers.get('x-forwarded-for')
		if (xff) {
			const first = xff.split(',')[0]?.trim()
			if (first) {
				const normalized = normalizeIp(first)
				if (normalized) return normalized
			}
		}

		const realIp = req.headers.get('x-real-ip')?.trim()
		if (realIp) {
			const normalized = normalizeIp(realIp)
			if (normalized) return normalized
		}
	}

	if (socketAddress) {
		const normalized = normalizeIp(socketAddress)
		if (normalized) return normalized
		return socketAddress
	}

	return '127.0.0.1'
}
