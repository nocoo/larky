export type UpstreamAuthProfile =
	| {
			kind: 'entra_mi'
			scope: string
			clientId?: string
	  }
	| {
			kind: 'upstream_key'
			secretEnv: string
			headerMode: 'api-key' | 'authorization_bearer' | 'x-goog-api-key'
	  }

export type GatewayProtocol = 'rest' | 'sse' | 'multipart' | 'websocket'

export type ProtocolModelMappings = Partial<Record<GatewayProtocol, string>>

export interface GatewayRoute {
	id: string
	name: string
	modelName: string
	prefix: string
	upstreamHost: string
	stripPrefix: boolean
	auth: UpstreamAuthProfile
	allowedPathPrefixes: string[]
	protocols: GatewayProtocol[]
	modelMappings: ProtocolModelMappings
	allowedModels: string[]
	enabled: boolean
	description: string
	createdAt: string
	updatedAt: string
}

export interface GatewayRouteInput {
	id?: string
	name: string
	modelName?: string
	prefix: string
	upstreamHost: string
	stripPrefix?: boolean
	auth: UpstreamAuthProfile
	allowedPathPrefixes?: string[]
	protocols?: GatewayProtocol[]
	modelMappings?: ProtocolModelMappings
	allowedModels?: string[]
	enabled?: boolean
	description?: string
}

export interface ProxyKeyRecord {
	id: string
	name: string
	owner: string
	keyPrefix: string
	keyHash: string
	allowedRoutes: string[]
	allowedModels: string[]
	allowedCidrs: string[]
	rpmLimit: number | null
	enabled: boolean
	expiresAt: string | null
	lastUsedAt: string | null
	createdAt: string
	updatedAt: string
}

export interface ProxyKeyCreateInput {
	name: string
	owner: string
	allowedRoutes: string[]
	allowedModels?: string[]
	allowedCidrs?: string[]
	rpmLimit?: number | null
	enabled?: boolean
	expiresAt?: string | null
}

export interface ProxyKeyUpdateInput {
	name?: string
	owner?: string
	allowedRoutes?: string[]
	allowedModels?: string[]
	allowedCidrs?: string[]
	rpmLimit?: number | null
	enabled?: boolean
	expiresAt?: string | null
}

export interface ProxyKeyCreateResult {
	key: ProxyKeyRecord
	plaintextKey: string
}

export type IpRuleMode = 'allow' | 'deny'

export interface IpRule {
	id: string
	cidr: string
	label: string
	mode: IpRuleMode
	enabled: boolean
	note: string
	createdAt: string
	updatedAt: string
}

export interface IpRuleInput {
	cidr: string
	label: string
	mode?: IpRuleMode
	enabled?: boolean
	note?: string
}

export interface GatewaySettings {
	enforceIpAllowlist: boolean
	trustProxyHeaders: boolean
	auditLogRetention: number
}

export interface AuditLogEntry {
	id: string
	timestamp: string
	requestId: string
	owner: string | null
	routeId: string | null
	requestedModel?: string | null
	responseModel?: string | null
	method: string
	path: string
	sourceIp: string
	statusCode: number
	upstreamLatencyMs: number
	totalMs: number
	isWebSocket: boolean
	errorCode: string | null
}

export interface IpCheckResult {
	ip: string
	allowed: boolean
	reason:
		| 'denied_by_rule'
		| 'allowed_by_rule'
		| 'allowlist_not_enforced'
		| 'not_in_allowlist'
		| 'invalid_ip'
	matchedRule: IpRule | null
}

export type AdminAuthMode = 'none' | 'token' | 'entra' | 'entra+token'

export interface AdminEntraPublicConfig {
	clientId: string
	tenantId: string
	authority: string
	redirectUri: string
}

export interface AdminSessionUser {
	oid: string
	email: string
	name: string
	avatarUrl?: string | null
}

export interface AdminAuthStatus {
	authRequired: boolean
	authenticated: boolean
	mode: AdminAuthMode
	entra: AdminEntraPublicConfig | null
	user: AdminSessionUser | null
}

export interface ObservedModelStat {
	model: string
	routeId: string | null
	requests24h: number
	errors24h: number
	avgLatencyMs: number
	lastSeenAt: string
	wsRequests24h: number
	httpRequests24h: number
}

export interface AdminOverviewResponse {
	version: string
	uptimeSeconds: number
	clientIp: string
	settings: GatewaySettings
	counts: {
		routesTotal: number
		routesEnabled: number
		keysTotal: number
		keysEnabled: number
		ipRulesTotal: number
		ipAllowEnabled: number
		ipDenyEnabled: number
		requests24h: number
		errors24h: number
		wsSessions24h: number
		avgLatencyMs: number
	}
	envSecretStatus: Record<string, boolean>
	observedModels: ObservedModelStat[]
	recentLogs: AuditLogEntry[]
}

export type ActiveConnectionKind = GatewayProtocol
export type ActiveConnectionState = 'connecting' | 'streaming' | 'open'

export interface ActiveConnectionSnapshot {
	id: string
	kind: ActiveConnectionKind
	state: ActiveConnectionState
	owner: string
	routeId: string
	requestedModel?: string | null
	responseModel?: string | null
	method: string
	path: string
	sourceIp: string
	startedAt: string
	durationMs: number
	upstreamLatencyMs: number
	framesIn: number
	framesOut: number
	bytesIn: number
	bytesOut: number
}

export interface TelemetryTimeBucket {
	timestamp: string
	requests: number
	errors: number
	wsSessions: number
	avgLatencyMs: number
	p95LatencyMs: number
	peakActive: number
	bytesIn: number
	bytesOut: number
	framesIn: number
	framesOut: number
}

export interface ProtocolTrafficStat {
	protocol: ActiveConnectionKind
	requests: number
	active: number
}

export interface StatusTrafficStat {
	bucket: '2xx' | '4xx' | '5xx' | 'ws'
	count: number
}

export interface RouteTrafficStat {
	routeId: string
	name: string
	prefix: string
	enabled: boolean
	active: number
	requests: number
	errors: number
	avgLatencyMs: number
}

export interface ModelTrafficStat {
	model: string
	routeId: string | null
	active: number
	requests: number
	errors: number
	avgLatencyMs: number
}

export interface CallerTrafficStat {
	owner: string
	keyName: string
	active: number
	requestsLastMinute: number
	requestsWindow: number
	errorsWindow: number
	rpmLimit: number | null
	lastUsedAt: string | null
}

export interface AdminLiveTelemetryResponse {
	generatedAt: string
	windowSeconds: number
	bucketSeconds: number
	summary: {
		activeTotal: number
		activeRest: number
		activeSse: number
		activeMultipart: number
		activeWs: number
		peakActive: number
		requestsPerMinute: number
		requestsWindow: number
		errorsWindow: number
		successRate: number
		avgLatencyMs: number
		p50LatencyMs: number
		p95LatencyMs: number
		totalFramesIn: number
		totalFramesOut: number
		totalBytesIn: number
		totalBytesOut: number
	}
	runtime: {
		uptimeSeconds: number
		rssMb: number
		heapUsedMb: number
		tokenCacheEntries: number
		sseSubscribers: number
	}
	activeConnections: ActiveConnectionSnapshot[]
	series: TelemetryTimeBucket[]
	protocols: ProtocolTrafficStat[]
	statuses: StatusTrafficStat[]
	routes: RouteTrafficStat[]
	models: ModelTrafficStat[]
	callers: CallerTrafficStat[]
}

export interface CallerProjectIdentity {
	owner: string
	repo: string
	title: string
	description: string
	archived: boolean
	github: string
	website: string | null
	url: string
	icons: {
		small: string
		large: string
	}
	navigationIcon: string
}
