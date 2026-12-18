import {
	type GatewayProtocol,
	type GatewayRoute,
	type GatewayRouteInput,
	type ProtocolModelMappings,
	validateRouteInput,
	type ValidationResult,
} from '@larky/shared'

export type RouteAuthFilter = 'all' | 'entra_mi' | 'upstream_key' | 'disabled'

export interface RouteDraft {
	id: string
	name: string
	modelName: string
	prefix: string
	upstreamHost: string
	stripPrefix: boolean
	authKind: 'entra_mi' | 'upstream_key'
	entraScope: string
	entraClientId: string
	secretEnv: string
	headerMode: 'api-key' | 'authorization_bearer' | 'x-goog-api-key'
	allowedPathPrefixesText: string
	protocols: GatewayProtocol[]
	modelMappings: Record<GatewayProtocol, string>
	allowedModelsText: string
	enabled: boolean
	description: string
}

const EMPTY_MAPPINGS: Record<GatewayProtocol, string> = {
	rest: '',
	sse: '',
	multipart: '',
	websocket: '',
}

export function createEmptyRouteDraft(): RouteDraft {
	return {
		id: '',
		name: '',
		modelName: '',
		prefix: '/models',
		upstreamHost: '',
		stripPrefix: true,
		authKind: 'entra_mi',
		entraScope: 'https://ai.azure.com/.default',
		entraClientId: '',
		secretEnv: '',
		headerMode: 'authorization_bearer',
		allowedPathPrefixesText: '',
		protocols: ['rest', 'sse'],
		modelMappings: { ...EMPTY_MAPPINGS },
		allowedModelsText: '',
		enabled: true,
		description: '',
	}
}

export function routeToDraft(route: GatewayRoute): RouteDraft {
	return {
		id: route.id,
		name: route.name,
		modelName: route.modelName,
		prefix: route.prefix,
		upstreamHost: route.upstreamHost,
		stripPrefix: route.stripPrefix,
		authKind: route.auth.kind,
		entraScope: route.auth.kind === 'entra_mi' ? route.auth.scope : 'https://ai.azure.com/.default',
		entraClientId: route.auth.kind === 'entra_mi' ? (route.auth.clientId ?? '') : '',
		secretEnv: route.auth.kind === 'upstream_key' ? route.auth.secretEnv : '',
		headerMode: route.auth.kind === 'upstream_key' ? route.auth.headerMode : 'authorization_bearer',
		allowedPathPrefixesText: route.allowedPathPrefixes.join('\n'),
		protocols: [...route.protocols],
		modelMappings: {
			rest: route.modelMappings?.rest ?? '',
			sse: route.modelMappings?.sse ?? '',
			multipart: route.modelMappings?.multipart ?? '',
			websocket: route.modelMappings?.websocket ?? '',
		},
		allowedModelsText: (route.allowedModels ?? []).join('\n'),
		enabled: route.enabled,
		description: route.description,
	}
}

function splitListText(text: string): string[] {
	return text
		.split(/[\n,]/)
		.map((item) => item.trim())
		.filter(Boolean)
}

export function buildRouteInputFromDraft(draft: RouteDraft): ValidationResult<GatewayRouteInput> {
	const activeProtocols: GatewayProtocol[] =
		draft.protocols.length > 0 ? draft.protocols : ['rest', 'sse']
	const modelMappings: ProtocolModelMappings = {}
	for (const proto of activeProtocols) {
		const target = draft.modelMappings[proto]?.trim()
		if (target) {
			modelMappings[proto] = target
		}
	}

	const input: GatewayRouteInput = {
		...(draft.id.trim() ? { id: draft.id.trim() } : {}),
		name: draft.name,
		modelName: draft.modelName,
		prefix: draft.prefix,
		upstreamHost: draft.upstreamHost,
		stripPrefix: draft.stripPrefix,
		auth:
			draft.authKind === 'entra_mi'
				? {
						kind: 'entra_mi',
						scope: draft.entraScope,
						...(draft.entraClientId.trim() ? { clientId: draft.entraClientId.trim() } : {}),
					}
				: {
						kind: 'upstream_key',
						secretEnv: draft.secretEnv,
						headerMode: draft.headerMode,
					},
		allowedPathPrefixes: splitListText(draft.allowedPathPrefixesText),
		protocols: activeProtocols,
		modelMappings,
		allowedModels: splitListText(draft.allowedModelsText),
		enabled: draft.enabled,
		description: draft.description,
	}

	const checked = validateRouteInput(input, { allowLoopback: true })
	if (!checked.ok) return checked
	return { ok: true, value: checked.value }
}

export function filterRoutes(
	routes: readonly GatewayRoute[],
	query: string,
	authFilter: RouteAuthFilter,
): GatewayRoute[] {
	const needle = query.trim().toLowerCase()
	return routes.filter((route) => {
		if (authFilter === 'entra_mi' && route.auth.kind !== 'entra_mi') return false
		if (authFilter === 'upstream_key' && route.auth.kind !== 'upstream_key') return false
		if (authFilter === 'disabled' && route.enabled) return false

		if (!needle) return true
		const haystack = [
			route.id,
			route.name,
			route.modelName,
			route.prefix,
			route.upstreamHost,
			route.description,
			...Object.values(route.modelMappings ?? {}),
			...(route.allowedModels ?? []),
		]
			.join(' ')
			.toLowerCase()
		return haystack.includes(needle)
	})
}

export function formatProtocolShortLabel(protocol: GatewayProtocol): string {
	switch (protocol) {
		case 'websocket':
			return 'WS'
		case 'multipart':
			return 'MULTI'
		case 'sse':
			return 'SSE'
		case 'rest':
			return 'REST'
	}
}

export function describeAuthSummary(
	route: GatewayRoute,
	envSecretStatus: Record<string, boolean>,
): { label: string; detail: string; tone: 'info' | 'success' | 'warning' } {
	if (route.auth.kind === 'entra_mi') {
		return {
			label: 'Entra MI',
			detail: route.auth.scope,
			tone: 'info',
		}
	}

	const configured = envSecretStatus[route.auth.secretEnv] === true
	return {
		label: configured ? `Key · ${route.auth.secretEnv}` : `Missing · ${route.auth.secretEnv}`,
		detail: route.auth.headerMode,
		tone: configured ? 'success' : 'warning',
	}
}
