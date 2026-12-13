import { type GatewayRoute, isIpInCidr } from '@larky/shared'

export type RouteMatchResult =
	| {
			ok: true
			route: GatewayRoute
			forwardedPath: string
	  }
	| {
			ok: false
			reason: 'path_not_allowed'
			route: GatewayRoute
	  }

function matchesPathPrefix(path: string, prefix: string): boolean {
	return path === prefix || path.startsWith(`${prefix}/`)
}

export function matchRoute(
	pathname: string,
	routes: readonly GatewayRoute[],
): RouteMatchResult | null {
	const enabledRoutes = routes
		.filter((route) => route.enabled)
		.sort((a, b) => b.prefix.length - a.prefix.length)

	for (const route of enabledRoutes) {
		if (!matchesPathPrefix(pathname, route.prefix)) continue

		const forwardedPath = route.stripPrefix ? pathname.slice(route.prefix.length) || '/' : pathname

		if (route.allowedPathPrefixes.length > 0) {
			const subAllowed = route.allowedPathPrefixes.some((allowed) =>
				matchesPathPrefix(forwardedPath, allowed),
			)
			if (!subAllowed) {
				return { ok: false, reason: 'path_not_allowed', route }
			}
		}

		return { ok: true, route, forwardedPath }
	}

	return null
}

function isLoopbackHost(hostWithOptionalPort: string): boolean {
	let host = hostWithOptionalPort.toLowerCase()
	if (host.startsWith('[')) {
		const closeIdx = host.indexOf(']')
		host = closeIdx !== -1 ? host.slice(1, closeIdx) : host
	} else {
		const colonIdx = host.lastIndexOf(':')
		if (colonIdx !== -1 && host.indexOf(':') === colonIdx) {
			host = host.slice(0, colonIdx)
		}
	}
	return (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		isIpInCidr(host, '127.0.0.0/8') ||
		isIpInCidr(host, '::1/128')
	)
}

export function buildUpstreamUrl(
	route: GatewayRoute,
	forwardedPath: string,
	search: string,
	options?: { isWebSocket?: boolean; allowInsecureLoopback?: boolean },
): string {
	const useInsecure = Boolean(options?.allowInsecureLoopback && isLoopbackHost(route.upstreamHost))
	const scheme = options?.isWebSocket
		? useInsecure
			? 'ws'
			: 'wss'
		: useInsecure
			? 'http'
			: 'https'

	const normalizedPath = forwardedPath.startsWith('/') ? forwardedPath : `/${forwardedPath}`
	return `${scheme}://${route.upstreamHost}${normalizedPath}${search}`
}
