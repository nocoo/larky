import { isIpInCidr, normalizeCidr, parseIp } from './cidr.ts'
import type {
	GatewayProtocol,
	GatewayRouteInput,
	IpRuleInput,
	IpRuleMode,
	ProxyKeyCreateInput,
	UpstreamAuthProfile,
} from './types.ts'

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string }

const RESERVED_PREFIXES = ['/admin', '/api/admin', '/api/live', '/auth', '/healthz'] as const
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/i
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const VALID_PROTOCOLS = new Set<GatewayProtocol>(['rest', 'sse', 'multipart', 'websocket'])
const VALID_HEADER_MODES = new Set(['api-key', 'authorization_bearer', 'x-goog-api-key'])

export function normalizeRoutePrefix(raw: string): string | null {
	const trimmed = raw.trim()
	if (!trimmed) return null
	if (/\s|[?#\\]/.test(trimmed) || trimmed.includes('..')) return null

	let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
	normalized = normalized.replace(/\/+$/g, '')
	if (!normalized || normalized === '/' || normalized.includes('//')) return null
	return normalized
}

export function isReservedPrefix(prefix: string): boolean {
	const lower = prefix.toLowerCase()
	return RESERVED_PREFIXES.some(
		(reserved) => lower === reserved || lower.startsWith(`${reserved}/`),
	)
}

export function validateUpstreamHost(
	raw: string,
	options?: { allowLoopback?: boolean },
): ValidationResult<string> {
	const trimmed = raw.trim()
	if (!trimmed) return { ok: false, error: 'Upstream host is required' }
	if (/[\s/?#@\\]/.test(trimmed) || trimmed.includes('://')) {
		return {
			ok: false,
			error: 'Upstream host must be a bare hostname (no scheme, path, or userinfo)',
		}
	}

	let hostPart = trimmed
	let portPart: string | null = null

	if (trimmed.startsWith('[')) {
		const closeIdx = trimmed.indexOf(']')
		if (closeIdx === -1) return { ok: false, error: 'Malformed IPv6 host literal' }
		hostPart = trimmed.slice(1, closeIdx)
		const rest = trimmed.slice(closeIdx + 1)
		if (rest.startsWith(':')) {
			portPart = rest.slice(1)
		} else if (rest.length > 0) {
			return { ok: false, error: 'Invalid characters after IPv6 host literal' }
		}
	} else {
		const colonIdx = trimmed.lastIndexOf(':')
		if (colonIdx !== -1 && trimmed.indexOf(':') === colonIdx) {
			hostPart = trimmed.slice(0, colonIdx)
			portPart = trimmed.slice(colonIdx + 1)
		}
	}

	if (portPart !== null) {
		if (!/^\d{1,5}$/.test(portPart)) return { ok: false, error: 'Invalid port number' }
		const port = Number(portPart)
		if (port < 1 || port > 65535) return { ok: false, error: 'Port must be between 1 and 65535' }
	}

	const lowerHost = hostPart.toLowerCase()

	// Always block cloud metadata hosts (IMDS / GCP metadata)
	if (
		lowerHost === 'metadata.google.internal' ||
		lowerHost === 'fd00:ec2::254' ||
		isIpInCidr(lowerHost, '169.254.0.0/16')
	) {
		return { ok: false, error: 'Link-local and cloud metadata hosts are forbidden' }
	}

	const isLoopback =
		lowerHost === 'localhost' ||
		lowerHost.endsWith('.localhost') ||
		lowerHost === '0.0.0.0' ||
		isIpInCidr(lowerHost, '127.0.0.0/8') ||
		isIpInCidr(lowerHost, '::1/128')

	if (isLoopback && !options?.allowLoopback) {
		return { ok: false, error: 'Loopback hosts are not allowed as upstream targets' }
	}

	const parsedIp = parseIp(hostPart)
	if (!parsedIp) {
		const labels = hostPart.split('.')
		if (labels.length === 0 || labels.some((label) => !HOST_LABEL_RE.test(label))) {
			return { ok: false, error: 'Upstream host is not a valid hostname or IP address' }
		}
	}

	return { ok: true, value: trimmed }
}

function validateAuthProfile(auth: UpstreamAuthProfile): ValidationResult<UpstreamAuthProfile> {
	if (auth.kind === 'entra_mi') {
		const scope = auth.scope.trim()
		if (!scope) return { ok: false, error: 'Entra Managed Identity scope is required' }
		const clientId = auth.clientId?.trim() || undefined
		return {
			ok: true,
			value: clientId ? { kind: 'entra_mi', scope, clientId } : { kind: 'entra_mi', scope },
		}
	}

	if (auth.kind === 'upstream_key') {
		const secretEnv = auth.secretEnv.trim()
		if (!ENV_NAME_RE.test(secretEnv)) {
			return { ok: false, error: 'secretEnv must be a valid environment variable name' }
		}
		if (!VALID_HEADER_MODES.has(auth.headerMode)) {
			return { ok: false, error: 'Invalid upstream headerMode' }
		}
		return {
			ok: true,
			value: { kind: 'upstream_key', secretEnv, headerMode: auth.headerMode },
		}
	}

	return { ok: false, error: 'Unsupported auth profile kind' }
}

export interface NormalizedRouteInput {
	id?: string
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
}

export function validateRouteInput(
	input: GatewayRouteInput,
	options?: { allowLoopback?: boolean },
): ValidationResult<NormalizedRouteInput> {
	const name = input.name.trim()
	if (!name) return { ok: false, error: 'Route name is required' }

	if (input.id !== undefined) {
		const id = input.id.trim().toLowerCase()
		if (!SLUG_RE.test(id)) {
			return { ok: false, error: 'Route ID must match lowercase alphanumeric slug format' }
		}
	}

	const prefix = normalizeRoutePrefix(input.prefix)
	if (!prefix) return { ok: false, error: 'Route prefix must be a valid path like /mai or /openai' }
	if (isReservedPrefix(prefix)) {
		return { ok: false, error: `Route prefix "${prefix}" is reserved for Larky control plane` }
	}

	const hostRes = validateUpstreamHost(input.upstreamHost, options)
	if (!hostRes.ok) return hostRes

	const authRes = validateAuthProfile(input.auth)
	if (!authRes.ok) return authRes

	const allowedPathPrefixes: string[] = []
	for (const rawSub of input.allowedPathPrefixes ?? []) {
		const trimmed = rawSub.trim()
		if (!trimmed) continue
		const sub = normalizeRoutePrefix(trimmed)
		if (!sub) return { ok: false, error: `Invalid allowed path prefix: "${rawSub}"` }
		allowedPathPrefixes.push(sub)
	}

	const protocols: GatewayProtocol[] =
		input.protocols && input.protocols.length > 0 ? [...new Set(input.protocols)] : ['rest', 'sse']
	for (const proto of protocols) {
		if (!VALID_PROTOCOLS.has(proto)) {
			return { ok: false, error: `Unsupported protocol: "${proto}"` }
		}
	}

	return {
		ok: true,
		value: {
			...(input.id !== undefined ? { id: input.id.trim().toLowerCase() } : {}),
			name,
			modelName: input.modelName?.trim() ?? '',
			prefix,
			upstreamHost: hostRes.value,
			stripPrefix: input.stripPrefix ?? true,
			auth: authRes.value,
			allowedPathPrefixes,
			protocols,
			enabled: input.enabled ?? true,
			description: input.description?.trim() ?? '',
		},
	}
}

export interface NormalizedProxyKeyInput {
	name: string
	owner: string
	allowedRoutes: string[]
	allowedCidrs: string[]
	rpmLimit: number | null
	enabled: boolean
	expiresAt: string | null
}

export function validateProxyKeyInput(
	input: ProxyKeyCreateInput,
): ValidationResult<NormalizedProxyKeyInput> {
	const name = input.name.trim()
	if (!name) return { ok: false, error: 'Key name is required' }

	const owner = input.owner.trim()
	if (!owner) return { ok: false, error: 'Key owner is required' }

	const allowedRoutes = [...new Set(input.allowedRoutes.map((r) => r.trim()).filter(Boolean))]
	if (allowedRoutes.length === 0) {
		return { ok: false, error: 'At least one allowed route (or "*") is required' }
	}

	const allowedCidrs: string[] = []
	for (const rawCidr of input.allowedCidrs ?? []) {
		const trimmed = rawCidr.trim()
		if (!trimmed) continue
		const normalized = normalizeCidr(trimmed)
		if (!normalized) return { ok: false, error: `Invalid CIDR: "${rawCidr}"` }
		allowedCidrs.push(normalized)
	}

	let rpmLimit: number | null = null
	if (input.rpmLimit !== undefined && input.rpmLimit !== null) {
		if (!Number.isInteger(input.rpmLimit) || input.rpmLimit < 1 || input.rpmLimit > 100_000) {
			return { ok: false, error: 'RPM limit must be an integer between 1 and 100000' }
		}
		rpmLimit = input.rpmLimit
	}

	let expiresAt: string | null = null
	if (input.expiresAt) {
		const ts = Date.parse(input.expiresAt)
		if (Number.isNaN(ts)) return { ok: false, error: 'Invalid expiresAt timestamp' }
		expiresAt = new Date(ts).toISOString()
	}

	return {
		ok: true,
		value: {
			name,
			owner,
			allowedRoutes,
			allowedCidrs,
			rpmLimit,
			enabled: input.enabled ?? true,
			expiresAt,
		},
	}
}

export interface NormalizedIpRuleInput {
	cidr: string
	label: string
	mode: IpRuleMode
	enabled: boolean
	note: string
}

export function validateIpRuleInput(input: IpRuleInput): ValidationResult<NormalizedIpRuleInput> {
	const normalizedCidr = normalizeCidr(input.cidr)
	if (!normalizedCidr) return { ok: false, error: `Invalid IP or CIDR: "${input.cidr}"` }

	const label = input.label.trim()
	if (!label) return { ok: false, error: 'IP rule label is required' }

	const mode: IpRuleMode = input.mode ?? 'allow'
	if (mode !== 'allow' && mode !== 'deny') {
		return { ok: false, error: 'IP rule mode must be "allow" or "deny"' }
	}

	return {
		ok: true,
		value: {
			cidr: normalizedCidr,
			label,
			mode,
			enabled: input.enabled ?? true,
			note: input.note?.trim() ?? '',
		},
	}
}
