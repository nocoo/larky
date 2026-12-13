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
	allowedCidrs?: string[]
	rpmLimit?: number | null
	enabled?: boolean
	expiresAt?: string | null
}

export interface ProxyKeyUpdateInput {
	name?: string
	owner?: string
	allowedRoutes?: string[]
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
}

export interface AdminAuthStatus {
	authRequired: boolean
	authenticated: boolean
	mode: AdminAuthMode
	entra: AdminEntraPublicConfig | null
	user: AdminSessionUser | null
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
	recentLogs: AuditLogEntry[]
}
