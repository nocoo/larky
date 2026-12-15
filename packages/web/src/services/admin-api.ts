import type {
	AdminAuthStatus,
	AdminLiveTelemetryResponse,
	AdminOverviewResponse,
	AdminSessionUser,
	AuditLogEntry,
	CallerProjectIdentity,
	GatewayRoute,
	GatewayRouteInput,
	GatewaySettings,
	IpCheckResult,
	IpRule,
	IpRuleInput,
	ObservedModelStat,
	ProxyKeyCreateInput,
	ProxyKeyCreateResult,
	ProxyKeyRecord,
	ProxyKeyUpdateInput,
} from '@larky/shared'

export class AdminApiError extends Error {
	readonly status: number
	readonly code: string

	constructor(status: number, code: string, message: string) {
		super(message)
		this.name = 'AdminApiError'
		this.status = status
		this.code = code
	}
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
	const headers = new Headers(init?.headers)
	if (init?.body && !headers.has('content-type')) {
		headers.set('content-type', 'application/json')
	}

	const res = await fetch(url, {
		...init,
		headers,
		credentials: 'same-origin',
	})

	if (!res.ok) {
		let code = 'request_failed'
		let message = `Request failed with status ${res.status}`
		try {
			const payload = (await res.json()) as { error?: { code?: string; message?: string } }
			if (payload.error?.code) code = payload.error.code
			if (payload.error?.message) message = payload.error.message
		} catch {
			// Fall back to generic status message
		}
		throw new AdminApiError(res.status, code, message)
	}

	return (await res.json()) as T
}

export function fetchAuthStatus(): Promise<AdminAuthStatus> {
	return requestJson<AdminAuthStatus>('/api/admin/auth/status')
}

export function exchangeEntraIdToken(
	idToken: string,
	accessToken?: string | null,
): Promise<{ ok: boolean; user: AdminSessionUser }> {
	return requestJson<{ ok: boolean; user: AdminSessionUser }>('/api/admin/auth/entra/session', {
		method: 'POST',
		body: JSON.stringify({
			id_token: idToken,
			...(accessToken ? { access_token: accessToken } : {}),
		}),
	})
}

export function syncAdminAvatar(
	accessToken: string,
): Promise<{ ok: boolean; avatarUrl: string | null }> {
	return requestJson<{ ok: boolean; avatarUrl: string | null }>('/api/admin/auth/avatar', {
		method: 'POST',
		body: JSON.stringify({ access_token: accessToken }),
	})
}

export function logoutAdmin(): Promise<{ ok: boolean }> {
	return requestJson<{ ok: boolean }>('/api/admin/auth/logout', { method: 'POST' })
}

export function fetchOverview(): Promise<AdminOverviewResponse> {
	return requestJson<AdminOverviewResponse>('/api/admin/overview')
}

export function fetchLiveTelemetry(): Promise<AdminLiveTelemetryResponse> {
	return requestJson<AdminLiveTelemetryResponse>('/api/admin/live')
}

export type LiveStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'paused'

export function subscribeLiveTelemetry(handlers: {
	onSnapshot: (snapshot: AdminLiveTelemetryResponse) => void
	onStatusChange: (status: LiveStreamStatus) => void
}): () => void {
	if (typeof EventSource === 'undefined') {
		handlers.onStatusChange('reconnecting')
		return () => {}
	}

	handlers.onStatusChange('connecting')
	const source = new EventSource('/api/admin/live/stream', { withCredentials: true })

	const handleSnapshot = (event: MessageEvent<string>) => {
		try {
			const parsed = JSON.parse(event.data) as AdminLiveTelemetryResponse
			handlers.onStatusChange('live')
			handlers.onSnapshot(parsed)
		} catch {
			// Ignore malformed SSE event frames
		}
	}

	source.addEventListener('snapshot', handleSnapshot as EventListener)
	source.onopen = () => handlers.onStatusChange('live')
	source.onerror = () => {
		handlers.onStatusChange('reconnecting')
	}

	return () => {
		source.removeEventListener('snapshot', handleSnapshot as EventListener)
		source.close()
	}
}

export function fetchRoutes(): Promise<{
	routes: GatewayRoute[]
	envSecretStatus: Record<string, boolean>
	observedModels: ObservedModelStat[]
}> {
	return requestJson('/api/admin/routes')
}

export function createRoute(input: GatewayRouteInput): Promise<{ route: GatewayRoute }> {
	return requestJson('/api/admin/routes', {
		method: 'POST',
		body: JSON.stringify(input),
	})
}

export function updateRoute(
	id: string,
	patch: Partial<GatewayRouteInput>,
): Promise<{ route: GatewayRoute }> {
	return requestJson(`/api/admin/routes/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		body: JSON.stringify(patch),
	})
}

export function deleteRoute(id: string): Promise<{ deleted: boolean }> {
	return requestJson(`/api/admin/routes/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fetchKeys(): Promise<{ keys: ProxyKeyRecord[] }> {
	return requestJson('/api/admin/keys')
}

export function createKey(input: ProxyKeyCreateInput): Promise<ProxyKeyCreateResult> {
	return requestJson('/api/admin/keys', {
		method: 'POST',
		body: JSON.stringify(input),
	})
}

export function updateKey(
	id: string,
	patch: ProxyKeyUpdateInput,
): Promise<{ key: ProxyKeyRecord }> {
	return requestJson(`/api/admin/keys/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		body: JSON.stringify(patch),
	})
}

export function rotateKey(id: string): Promise<ProxyKeyCreateResult> {
	return requestJson(`/api/admin/keys/${encodeURIComponent(id)}/rotate`, { method: 'POST' })
}

export function deleteKey(id: string): Promise<{ deleted: boolean }> {
	return requestJson(`/api/admin/keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fetchIpRules(): Promise<{
	rules: IpRule[]
	settings: GatewaySettings
	clientIp: string
}> {
	return requestJson('/api/admin/ip-rules')
}

export function createIpRule(input: IpRuleInput): Promise<{ rule: IpRule }> {
	return requestJson('/api/admin/ip-rules', {
		method: 'POST',
		body: JSON.stringify(input),
	})
}

export function updateIpRule(id: string, patch: Partial<IpRuleInput>): Promise<{ rule: IpRule }> {
	return requestJson(`/api/admin/ip-rules/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		body: JSON.stringify(patch),
	})
}

export function deleteIpRule(id: string): Promise<{ deleted: boolean }> {
	return requestJson(`/api/admin/ip-rules/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function checkIpAccess(ip: string): Promise<IpCheckResult> {
	return requestJson('/api/admin/ip-rules/check', {
		method: 'POST',
		body: JSON.stringify({ ip }),
	})
}

export function updateSettings(
	patch: Partial<GatewaySettings>,
): Promise<{ settings: GatewaySettings }> {
	return requestJson('/api/admin/settings', {
		method: 'PATCH',
		body: JSON.stringify(patch),
	})
}

export function fetchAuditLogs(params?: {
	owner?: string
	routeId?: string
	isWebSocket?: boolean
	statusMin?: number
	limit?: number
}): Promise<{ logs: AuditLogEntry[] }> {
	const search = new URLSearchParams()
	if (params?.owner) search.set('owner', params.owner)
	if (params?.routeId) search.set('routeId', params.routeId)
	if (params?.isWebSocket !== undefined) search.set('isWebSocket', String(params.isWebSocket))
	if (params?.statusMin !== undefined) search.set('statusMin', String(params.statusMin))
	if (params?.limit !== undefined) search.set('limit', String(params.limit))
	const qs = search.toString()
	return requestJson(`/api/admin/audit-logs${qs ? `?${qs}` : ''}`)
}

export async function fetchCallerProject(caller: string): Promise<CallerProjectIdentity | null> {
	const encoded = caller
		.trim()
		.split('/')
		.filter(Boolean)
		.map((seg) => encodeURIComponent(seg))
		.join('/')
	if (!encoded) return null
	const res = await requestJson<{ project: CallerProjectIdentity | null }>(
		`/api/admin/projects/${encoded}`,
	)
	return res.project ?? null
}
