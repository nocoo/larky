import type { GatewayRoute } from '@larky/shared'
import { type OutboundCredential, buildOutboundHeaders, filterResponseHeaders } from './headers.ts'
import { buildUpstreamUrl } from './router.ts'

export interface HttpProxyResult {
	response: Response
	upstreamLatencyMs: number
}

export async function proxyHttpRequest(
	req: Request,
	options: {
		route: GatewayRoute
		forwardedPath: string
		search: string
		credential: OutboundCredential
		allowInsecureLoopback?: boolean
	},
): Promise<HttpProxyResult> {
	const upstreamUrl = buildUpstreamUrl(options.route, options.forwardedPath, options.search, {
		isWebSocket: false,
		allowInsecureLoopback: options.allowInsecureLoopback,
	})
	const outboundHeaders = buildOutboundHeaders(req.headers, options.credential)

	const method = req.method.toUpperCase()
	const hasBody = method !== 'GET' && method !== 'HEAD'

	const startedAt = performance.now()
	const upstreamRes = await fetch(upstreamUrl, {
		method,
		headers: outboundHeaders,
		body: hasBody ? req.body : undefined,
		redirect: 'manual',
	})
	const upstreamLatencyMs = Math.round(performance.now() - startedAt)

	const responseHeaders = filterResponseHeaders(upstreamRes.headers)
	const contentType = responseHeaders.get('content-type')?.toLowerCase() ?? ''
	if (contentType.startsWith('text/event-stream')) {
		if (!responseHeaders.has('cache-control')) {
			responseHeaders.set('cache-control', 'no-cache')
		}
		responseHeaders.set('x-accel-buffering', 'no')
	}

	return {
		response: new Response(upstreamRes.body, {
			status: upstreamRes.status,
			statusText: upstreamRes.statusText,
			headers: responseHeaders,
		}),
		upstreamLatencyMs,
	}
}
