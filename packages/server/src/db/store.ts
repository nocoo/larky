import { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import {
	type AuditLogEntry,
	formatModelDisplayName,
	type GatewayProtocol,
	type GatewayRoute,
	type GatewayRouteInput,
	type GatewaySettings,
	type IpRule,
	type IpRuleInput,
	type IpRuleMode,
	normalizeCidr,
	type ObservedModelStat,
	type ProtocolModelMappings,
	type ProxyKeyCreateInput,
	type ProxyKeyCreateResult,
	type ProxyKeyRecord,
	type ProxyKeyUpdateInput,
	type UpstreamAuthProfile,
	validateIpRuleInput,
	validateProxyKeyInput,
	validateRouteInput,
} from '@larky/shared'

import { generateProxyApiKey } from '../gateway/auth-guard.ts'
import { SCHEMA_SQL } from './schema.ts'

interface RouteRow {
	id: string
	name: string
	model_name: string
	prefix: string
	upstream_host: string
	strip_prefix: number
	auth_json: string
	allowed_path_prefixes_json: string
	protocols_json: string
	model_mappings_json?: string | null
	allowed_models_json?: string | null
	enabled: number
	description: string
	created_at: string
	updated_at: string
}

interface ProxyKeyRow {
	id: string
	name: string
	owner: string
	key_prefix: string
	key_hash: string
	allowed_routes_json: string
	allowed_models_json?: string | null
	allowed_cidrs_json: string
	rpm_limit: number | null
	enabled: number
	expires_at: string | null
	last_used_at: string | null
	created_at: string
	updated_at: string
}

interface IpRuleRow {
	id: string
	cidr: string
	label: string
	mode: IpRuleMode
	enabled: number
	note: string
	created_at: string
	updated_at: string
}

interface AuditLogRow {
	id: string
	timestamp: string
	request_id: string
	owner: string | null
	route_id: string | null
	requested_model: string | null
	response_model: string | null
	method: string
	path: string
	source_ip: string
	status_code: number
	upstream_latency_ms: number
	total_ms: number
	is_websocket: number
	error_code: string | null
}

export interface AdminAvatarRecord {
	oid: string
	contentType: string
	data: Uint8Array
	updatedAt: string
}

const DEFAULT_SETTINGS: GatewaySettings = {
	enforceIpAllowlist: false,
	trustProxyHeaders: true,
	auditLogRetention: 1000,
}

function mapRoute(row: RouteRow): GatewayRoute {
	return {
		id: row.id,
		name: row.name,
		modelName: row.model_name,
		prefix: row.prefix,
		upstreamHost: row.upstream_host,
		stripPrefix: row.strip_prefix === 1,
		auth: JSON.parse(row.auth_json) as UpstreamAuthProfile,
		allowedPathPrefixes: JSON.parse(row.allowed_path_prefixes_json) as string[],
		protocols: JSON.parse(row.protocols_json) as GatewayProtocol[],
		modelMappings: row.model_mappings_json
			? (JSON.parse(row.model_mappings_json) as ProtocolModelMappings)
			: {},
		allowedModels: row.allowed_models_json ? (JSON.parse(row.allowed_models_json) as string[]) : [],
		enabled: row.enabled === 1,
		description: row.description,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function mapKey(row: ProxyKeyRow): ProxyKeyRecord {
	return {
		id: row.id,
		name: row.name,
		owner: row.owner,
		keyPrefix: row.key_prefix,
		keyHash: row.key_hash,
		allowedRoutes: JSON.parse(row.allowed_routes_json) as string[],
		allowedModels: row.allowed_models_json ? (JSON.parse(row.allowed_models_json) as string[]) : [],
		allowedCidrs: JSON.parse(row.allowed_cidrs_json) as string[],
		rpmLimit: row.rpm_limit,
		enabled: row.enabled === 1,
		expiresAt: row.expires_at,
		lastUsedAt: row.last_used_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function mapIpRule(row: IpRuleRow): IpRule {
	return {
		id: row.id,
		cidr: row.cidr,
		label: row.label,
		mode: row.mode,
		enabled: row.enabled === 1,
		note: row.note,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function mapAuditLog(row: AuditLogRow): AuditLogEntry {
	return {
		id: row.id,
		timestamp: row.timestamp,
		requestId: row.request_id,
		owner: row.owner,
		routeId: row.route_id,
		requestedModel: row.requested_model ?? null,
		responseModel: row.response_model ?? null,
		method: row.method,
		path: row.path,
		sourceIp: row.source_ip,
		statusCode: row.status_code,
		upstreamLatencyMs: row.upstream_latency_ms,
		totalMs: row.total_ms,
		isWebSocket: row.is_websocket === 1,
		errorCode: row.error_code,
	}
}

function slugFromPrefix(prefix: string): string {
	const cleaned = prefix
		.replace(/^\/+/, '')
		.replace(/[^a-z0-9]+/gi, '-')
		.replace(/^-+|-+$/g, '')
		.toLowerCase()
	return cleaned || `route-${randomUUID().slice(0, 8)}`
}

export interface StoreOptions {
	allowLoopbackUpstream?: boolean
	journalMode?: 'WAL' | 'DELETE'
}

export class SqliteStore {
	private readonly db: Database
	private readonly allowLoopbackUpstream: boolean

	constructor(dbPath: string, options?: StoreOptions) {
		this.allowLoopbackUpstream = options?.allowLoopbackUpstream ?? false
		const journalMode = options?.journalMode === 'DELETE' ? 'DELETE' : 'WAL'
		if (dbPath !== ':memory:') {
			mkdirSync(dirname(dbPath), { recursive: true })
		}
		this.db = new Database(dbPath, { create: true })
		this.db.exec(`PRAGMA journal_mode = ${journalMode};`)
		this.db.exec('PRAGMA busy_timeout = 5000;')
		this.db.exec(SCHEMA_SQL)
		this.ensureMigrations()
	}

	private ensureMigrations(): void {
		const routeCols = this.db
			.query<{ name: string }, []>('PRAGMA table_info(routes)')
			.all()
			.map((c) => c.name)
		if (!routeCols.includes('model_mappings_json')) {
			this.db.exec(`ALTER TABLE routes ADD COLUMN model_mappings_json TEXT NOT NULL DEFAULT '{}';`)
		}
		if (!routeCols.includes('allowed_models_json')) {
			this.db.exec(`ALTER TABLE routes ADD COLUMN allowed_models_json TEXT NOT NULL DEFAULT '[]';`)
		}

		const keyCols = this.db
			.query<{ name: string }, []>('PRAGMA table_info(proxy_keys)')
			.all()
			.map((c) => c.name)
		if (!keyCols.includes('allowed_models_json')) {
			this.db.exec(
				`ALTER TABLE proxy_keys ADD COLUMN allowed_models_json TEXT NOT NULL DEFAULT '[]';`,
			)
		}

		const cols = this.db
			.query<{ name: string }, []>('PRAGMA table_info(audit_logs)')
			.all()
			.map((c) => c.name)
		if (!cols.includes('requested_model')) {
			this.db.exec('ALTER TABLE audit_logs ADD COLUMN requested_model TEXT;')
		}
		if (!cols.includes('response_model')) {
			this.db.exec('ALTER TABLE audit_logs ADD COLUMN response_model TEXT;')
		}
	}

	ping(): boolean {
		const row = this.db.query<{ ok: number }, []>('SELECT 1 AS ok').get()
		return row?.ok === 1
	}

	exportSnapshot(destPath: string): void {
		const escaped = destPath.replace(/'/g, "''")
		this.db.exec(`VACUUM INTO '${escaped}';`)
	}

	close(): void {
		this.db.close()
	}

	// ---- Settings ----

	getSettings(): GatewaySettings {
		const rows = this.db
			.query<{ key: string; value: string }, []>('SELECT key, value FROM settings')
			.all()
		const map = new Map(rows.map((r) => [r.key, r.value]))
		const retention = Number(map.get('auditLogRetention'))
		return {
			enforceIpAllowlist: map.has('enforceIpAllowlist')
				? map.get('enforceIpAllowlist') === 'true'
				: DEFAULT_SETTINGS.enforceIpAllowlist,
			trustProxyHeaders: map.has('trustProxyHeaders')
				? map.get('trustProxyHeaders') === 'true'
				: DEFAULT_SETTINGS.trustProxyHeaders,
			auditLogRetention:
				Number.isInteger(retention) && retention >= 1 && retention <= 50_000
					? retention
					: DEFAULT_SETTINGS.auditLogRetention,
		}
	}

	updateSettings(patch: Partial<GatewaySettings>): GatewaySettings {
		const current = this.getSettings()
		const next: GatewaySettings = {
			enforceIpAllowlist: patch.enforceIpAllowlist ?? current.enforceIpAllowlist,
			trustProxyHeaders: patch.trustProxyHeaders ?? current.trustProxyHeaders,
			auditLogRetention: patch.auditLogRetention ?? current.auditLogRetention,
		}
		if (
			!Number.isInteger(next.auditLogRetention) ||
			next.auditLogRetention < 1 ||
			next.auditLogRetention > 50_000
		) {
			throw new Error('auditLogRetention must be an integer between 1 and 50000')
		}

		const upsert = this.db.query(
			'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
		)
		upsert.run('enforceIpAllowlist', String(next.enforceIpAllowlist))
		upsert.run('trustProxyHeaders', String(next.trustProxyHeaders))
		upsert.run('auditLogRetention', String(next.auditLogRetention))
		return next
	}

	// ---- Routes / Models ----

	listRoutes(): GatewayRoute[] {
		const rows = this.db.query<RouteRow, []>('SELECT * FROM routes ORDER BY prefix ASC').all()
		return rows.map(mapRoute)
	}

	getRoute(id: string): GatewayRoute | null {
		const row = this.db.query<RouteRow, [string]>('SELECT * FROM routes WHERE id = ?').get(id)
		return row ? mapRoute(row) : null
	}

	createRoute(input: GatewayRouteInput): GatewayRoute {
		const validated = validateRouteInput(input, { allowLoopback: this.allowLoopbackUpstream })
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value

		let id = data.id ?? slugFromPrefix(data.prefix)
		if (!data.id && this.getRoute(id)) {
			id = `${id}-${randomUUID().slice(0, 6)}`
		}

		const now = new Date().toISOString()
		this.db
			.query(
				`INSERT INTO routes (
					id, name, model_name, prefix, upstream_host, strip_prefix,
					auth_json, allowed_path_prefixes_json, protocols_json,
					model_mappings_json, allowed_models_json,
					enabled, description, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				data.name,
				data.modelName,
				data.prefix,
				data.upstreamHost,
				data.stripPrefix ? 1 : 0,
				JSON.stringify(data.auth),
				JSON.stringify(data.allowedPathPrefixes),
				JSON.stringify(data.protocols),
				JSON.stringify(data.modelMappings),
				JSON.stringify(data.allowedModels),
				data.enabled ? 1 : 0,
				data.description,
				now,
				now,
			)

		const created = this.getRoute(id)
		if (!created) throw new Error('Failed to retrieve created route')
		return created
	}

	updateRoute(id: string, patch: Partial<GatewayRouteInput>): GatewayRoute | null {
		const existing = this.getRoute(id)
		if (!existing) return null

		const merged: GatewayRouteInput = {
			id: existing.id,
			name: patch.name ?? existing.name,
			modelName: patch.modelName ?? existing.modelName,
			prefix: patch.prefix ?? existing.prefix,
			upstreamHost: patch.upstreamHost ?? existing.upstreamHost,
			stripPrefix: patch.stripPrefix ?? existing.stripPrefix,
			auth: patch.auth ?? existing.auth,
			allowedPathPrefixes: patch.allowedPathPrefixes ?? existing.allowedPathPrefixes,
			protocols: patch.protocols ?? existing.protocols,
			modelMappings: patch.modelMappings ?? existing.modelMappings,
			allowedModels: patch.allowedModels ?? existing.allowedModels,
			enabled: patch.enabled ?? existing.enabled,
			description: patch.description ?? existing.description,
		}

		const validated = validateRouteInput(merged, { allowLoopback: this.allowLoopbackUpstream })
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value
		const now = new Date().toISOString()

		this.db
			.query(
				`UPDATE routes SET
					name = ?, model_name = ?, prefix = ?, upstream_host = ?, strip_prefix = ?,
					auth_json = ?, allowed_path_prefixes_json = ?, protocols_json = ?,
					model_mappings_json = ?, allowed_models_json = ?,
					enabled = ?, description = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(
				data.name,
				data.modelName,
				data.prefix,
				data.upstreamHost,
				data.stripPrefix ? 1 : 0,
				JSON.stringify(data.auth),
				JSON.stringify(data.allowedPathPrefixes),
				JSON.stringify(data.protocols),
				JSON.stringify(data.modelMappings),
				JSON.stringify(data.allowedModels),
				data.enabled ? 1 : 0,
				data.description,
				now,
				id,
			)

		return this.getRoute(id)
	}

	deleteRoute(id: string): boolean {
		const res = this.db.query('DELETE FROM routes WHERE id = ?').run(id)
		return res.changes > 0
	}

	// ---- Proxy API Keys ----

	listKeys(): ProxyKeyRecord[] {
		const rows = this.db
			.query<ProxyKeyRow, []>('SELECT * FROM proxy_keys ORDER BY created_at DESC')
			.all()
		return rows.map(mapKey)
	}

	getKey(id: string): ProxyKeyRecord | null {
		const row = this.db
			.query<ProxyKeyRow, [string]>('SELECT * FROM proxy_keys WHERE id = ?')
			.get(id)
		return row ? mapKey(row) : null
	}

	createKey(input: ProxyKeyCreateInput): ProxyKeyCreateResult {
		const validated = validateProxyKeyInput(input)
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value

		const id = randomUUID()
		const generated = generateProxyApiKey()
		const now = new Date().toISOString()

		this.db
			.query(
				`INSERT INTO proxy_keys (
					id, name, owner, key_prefix, key_hash, allowed_routes_json,
					allowed_models_json, allowed_cidrs_json, rpm_limit, enabled, expires_at, last_used_at,
					created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				data.name,
				data.owner,
				generated.keyPrefix,
				generated.keyHash,
				JSON.stringify(data.allowedRoutes),
				JSON.stringify(data.allowedModels),
				JSON.stringify(data.allowedCidrs),
				data.rpmLimit,
				data.enabled ? 1 : 0,
				data.expiresAt,
				null,
				now,
				now,
			)

		const key = this.getKey(id)
		if (!key) throw new Error('Failed to retrieve created key')
		return { key, plaintextKey: generated.plaintextKey }
	}

	createKeyWithHash(
		input: ProxyKeyCreateInput & { keyHash: string; keyPrefix?: string },
	): ProxyKeyRecord {
		const validated = validateProxyKeyInput(input)
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value
		const id = randomUUID()
		const now = new Date().toISOString()
		const keyPrefix = input.keyPrefix ?? `sha256:${input.keyHash.slice(0, 8)}...`

		this.db
			.query(
				`INSERT INTO proxy_keys (
					id, name, owner, key_prefix, key_hash, allowed_routes_json,
					allowed_models_json, allowed_cidrs_json, rpm_limit, enabled, expires_at, last_used_at,
					created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				data.name,
				data.owner,
				keyPrefix,
				input.keyHash,
				JSON.stringify(data.allowedRoutes),
				JSON.stringify(data.allowedModels),
				JSON.stringify(data.allowedCidrs),
				data.rpmLimit,
				data.enabled ? 1 : 0,
				data.expiresAt,
				null,
				now,
				now,
			)

		const key = this.getKey(id)
		if (!key) throw new Error('Failed to retrieve seeded key')
		return key
	}

	updateKey(id: string, patch: ProxyKeyUpdateInput): ProxyKeyRecord | null {
		const existing = this.getKey(id)
		if (!existing) return null

		const merged: ProxyKeyCreateInput = {
			name: patch.name ?? existing.name,
			owner: patch.owner ?? existing.owner,
			allowedRoutes: patch.allowedRoutes ?? existing.allowedRoutes,
			allowedModels: patch.allowedModels ?? existing.allowedModels,
			allowedCidrs: patch.allowedCidrs ?? existing.allowedCidrs,
			rpmLimit: patch.rpmLimit === undefined ? existing.rpmLimit : patch.rpmLimit,
			enabled: patch.enabled ?? existing.enabled,
			expiresAt: patch.expiresAt === undefined ? existing.expiresAt : patch.expiresAt,
		}

		const validated = validateProxyKeyInput(merged)
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value
		const now = new Date().toISOString()

		this.db
			.query(
				`UPDATE proxy_keys SET
					name = ?, owner = ?, allowed_routes_json = ?, allowed_models_json = ?, allowed_cidrs_json = ?,
					rpm_limit = ?, enabled = ?, expires_at = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(
				data.name,
				data.owner,
				JSON.stringify(data.allowedRoutes),
				JSON.stringify(data.allowedModels),
				JSON.stringify(data.allowedCidrs),
				data.rpmLimit,
				data.enabled ? 1 : 0,
				data.expiresAt,
				now,
				id,
			)

		return this.getKey(id)
	}

	rotateKey(id: string): ProxyKeyCreateResult | null {
		const existing = this.getKey(id)
		if (!existing) return null

		const generated = generateProxyApiKey()
		const now = new Date().toISOString()
		this.db
			.query('UPDATE proxy_keys SET key_prefix = ?, key_hash = ?, updated_at = ? WHERE id = ?')
			.run(generated.keyPrefix, generated.keyHash, now, id)

		const updated = this.getKey(id)
		if (!updated) return null
		return { key: updated, plaintextKey: generated.plaintextKey }
	}

	touchKeyLastUsed(id: string, timestamp = new Date().toISOString()): void {
		this.db.query('UPDATE proxy_keys SET last_used_at = ? WHERE id = ?').run(timestamp, id)
	}

	deleteKey(id: string): boolean {
		const res = this.db.query('DELETE FROM proxy_keys WHERE id = ?').run(id)
		return res.changes > 0
	}

	// ---- IP Rules ----

	listIpRules(): IpRule[] {
		const rows = this.db
			.query<IpRuleRow, []>('SELECT * FROM ip_rules ORDER BY mode DESC, created_at DESC')
			.all()
		return rows.map(mapIpRule)
	}

	getIpRule(id: string): IpRule | null {
		const row = this.db.query<IpRuleRow, [string]>('SELECT * FROM ip_rules WHERE id = ?').get(id)
		return row ? mapIpRule(row) : null
	}

	createIpRule(input: IpRuleInput): IpRule {
		const validated = validateIpRuleInput(input)
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value

		const id = randomUUID()
		const now = new Date().toISOString()

		this.db
			.query(
				`INSERT INTO ip_rules (id, cidr, label, mode, enabled, note, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(id, data.cidr, data.label, data.mode, data.enabled ? 1 : 0, data.note, now, now)

		const created = this.getIpRule(id)
		if (!created) throw new Error('Failed to retrieve created IP rule')
		return created
	}

	updateIpRule(id: string, patch: Partial<IpRuleInput>): IpRule | null {
		const existing = this.getIpRule(id)
		if (!existing) return null

		const merged: IpRuleInput = {
			cidr: patch.cidr ?? existing.cidr,
			label: patch.label ?? existing.label,
			mode: patch.mode ?? existing.mode,
			enabled: patch.enabled ?? existing.enabled,
			note: patch.note ?? existing.note,
		}

		const validated = validateIpRuleInput(merged)
		if (!validated.ok) throw new Error(validated.error)
		const data = validated.value
		const now = new Date().toISOString()

		this.db
			.query(
				`UPDATE ip_rules SET cidr = ?, label = ?, mode = ?, enabled = ?, note = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(data.cidr, data.label, data.mode, data.enabled ? 1 : 0, data.note, now, id)

		return this.getIpRule(id)
	}

	deleteIpRule(id: string): boolean {
		const res = this.db.query('DELETE FROM ip_rules WHERE id = ?').run(id)
		return res.changes > 0
	}

	// ---- Audit Logs ----

	recordAuditLog(entry: Omit<AuditLogEntry, 'id'>): AuditLogEntry {
		const id = randomUUID()
		this.db
			.query(
				`INSERT INTO audit_logs (
					id, timestamp, request_id, owner, route_id, requested_model, response_model,
					method, path, source_ip, status_code, upstream_latency_ms, total_ms,
					is_websocket, error_code
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				entry.timestamp,
				entry.requestId,
				entry.owner,
				entry.routeId,
				entry.requestedModel ?? null,
				entry.responseModel ?? null,
				entry.method,
				entry.path,
				entry.sourceIp,
				entry.statusCode,
				Math.round(entry.upstreamLatencyMs),
				Math.round(entry.totalMs),
				entry.isWebSocket ? 1 : 0,
				entry.errorCode,
			)

		const retention = this.getSettings().auditLogRetention
		this.db
			.query(
				`DELETE FROM audit_logs WHERE id NOT IN (
					SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT ?
				)`,
			)
			.run(retention)

		return {
			id,
			...entry,
			requestedModel: entry.requestedModel ?? null,
			responseModel: entry.responseModel ?? null,
		}
	}

	updateAuditLogModels(
		requestId: string,
		models: { requestedModel?: string | null; responseModel?: string | null },
	): void {
		if (!models.requestedModel && !models.responseModel) return
		this.db
			.query(
				`UPDATE audit_logs
				SET requested_model = COALESCE(?, requested_model),
					response_model = COALESCE(?, response_model)
				WHERE request_id = ?`,
			)
			.run(models.requestedModel ?? null, models.responseModel ?? null, requestId)
	}

	// ---- Admin Avatars ----

	saveAdminAvatar(oid: string, contentType: string, data: Uint8Array): AdminAvatarRecord {
		const normalizedOid = oid.trim().toLowerCase()
		const updatedAt = new Date().toISOString()
		this.db
			.query(
				`INSERT INTO admin_avatars (oid, content_type, data, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(oid) DO UPDATE SET
					content_type = excluded.content_type,
					data = excluded.data,
					updated_at = excluded.updated_at`,
			)
			.run(normalizedOid, contentType, data, updatedAt)
		return { oid: normalizedOid, contentType, data, updatedAt }
	}

	getAdminAvatar(oid: string): AdminAvatarRecord | null {
		const normalizedOid = oid.trim().toLowerCase()
		if (!normalizedOid) return null
		const row = this.db
			.query<{ oid: string; content_type: string; data: Uint8Array; updated_at: string }, [string]>(
				'SELECT oid, content_type, data, updated_at FROM admin_avatars WHERE oid = ?',
			)
			.get(normalizedOid)
		if (!row) return null
		return {
			oid: row.oid,
			contentType: row.content_type,
			data: new Uint8Array(row.data),
			updatedAt: row.updated_at,
		}
	}

	listAuditLogs(filters?: {
		owner?: string
		routeId?: string
		isWebSocket?: boolean
		statusMin?: number
		limit?: number
	}): AuditLogEntry[] {
		const clauses: string[] = []
		const params: (string | number)[] = []

		if (filters?.owner) {
			clauses.push('owner = ?')
			params.push(filters.owner)
		}
		if (filters?.routeId) {
			clauses.push('route_id = ?')
			params.push(filters.routeId)
		}
		if (filters?.isWebSocket !== undefined) {
			clauses.push('is_websocket = ?')
			params.push(filters.isWebSocket ? 1 : 0)
		}
		if (filters?.statusMin !== undefined) {
			clauses.push('status_code >= ?')
			params.push(filters.statusMin)
		}

		const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
		const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 500)
		params.push(limit)

		const rows = this.db
			.query<AuditLogRow, (string | number)[]>(
				`SELECT * FROM audit_logs ${where} ORDER BY timestamp DESC LIMIT ?`,
			)
			.all(...params)

		return rows.map(mapAuditLog)
	}

	get24hStats(): {
		requests24h: number
		errors24h: number
		wsSessions24h: number
		avgLatencyMs: number
	} {
		const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
		const row = this.db
			.query<
				{
					total: number
					errors: number | null
					ws: number | null
					avg_ms: number | null
				},
				[string]
			>(
				`SELECT
					COUNT(*) AS total,
					SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
					SUM(CASE WHEN is_websocket = 1 THEN 1 ELSE 0 END) AS ws,
					AVG(total_ms) AS avg_ms
				FROM audit_logs
				WHERE timestamp >= ?`,
			)
			.get(cutoff)

		return {
			requests24h: row?.total ?? 0,
			errors24h: row?.errors ?? 0,
			wsSessions24h: row?.ws ?? 0,
			avgLatencyMs: Math.round(row?.avg_ms ?? 0),
		}
	}

	get24hObservedModels(): ObservedModelStat[] {
		const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
		const rows = this.db
			.query<
				{
					model: string
					route_id: string | null
					total: number
					errors: number | null
					avg_ms: number | null
					last_seen: string
					ws_count: number | null
					http_count: number | null
				},
				[string]
			>(
				`SELECT
					LOWER(COALESCE(NULLIF(response_model, ''), NULLIF(requested_model, ''))) AS model_key,
					MAX(COALESCE(NULLIF(response_model, ''), NULLIF(requested_model, ''))) AS model,
					route_id,
					COUNT(*) AS total,
					SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
					AVG(total_ms) AS avg_ms,
					MAX(timestamp) AS last_seen,
					SUM(CASE WHEN is_websocket = 1 THEN 1 ELSE 0 END) AS ws_count,
					SUM(CASE WHEN is_websocket = 0 THEN 1 ELSE 0 END) AS http_count
				FROM audit_logs
				WHERE timestamp >= ?
					AND COALESCE(NULLIF(response_model, ''), NULLIF(requested_model, '')) IS NOT NULL
				GROUP BY model_key, route_id
				ORDER BY total DESC, last_seen DESC`,
			)
			.all(cutoff)

		return rows.map((row) => ({
			model: formatModelDisplayName(row.model),
			routeId: row.route_id,
			requests24h: row.total,
			errors24h: row.errors ?? 0,
			avgLatencyMs: Math.round(row.avg_ms ?? 0),
			lastSeenAt: row.last_seen,
			wsRequests24h: row.ws_count ?? 0,
			httpRequests24h: row.http_count ?? 0,
		}))
	}

	// ---- Optional Env Bootstrap (only when tables are empty) ----

	seedFromEnv(env: Record<string, string | undefined>): void {
		if (env.ROUTES_JSON && this.listRoutes().length === 0) {
			const parsed = JSON.parse(env.ROUTES_JSON) as GatewayRouteInput[]
			if (Array.isArray(parsed)) {
				for (const item of parsed) {
					this.createRoute(item)
				}
			}
		}

		if (env.PROXY_KEYS_JSON && this.listKeys().length === 0) {
			const parsed = JSON.parse(env.PROXY_KEYS_JSON) as Array<{
				name?: string
				owner: string
				keyHash: string
				allowedRoutes: string[]
				allowedModels?: string[]
				allowedCidrs?: string[]
				rpmLimit?: number | null
			}>
			if (Array.isArray(parsed)) {
				for (const item of parsed) {
					this.createKeyWithHash({
						name: item.name ?? `${item.owner} (env)`,
						owner: item.owner,
						keyHash: item.keyHash,
						allowedRoutes: item.allowedRoutes,
						allowedModels: item.allowedModels,
						allowedCidrs: item.allowedCidrs,
						rpmLimit: item.rpmLimit,
					})
				}
			}
		}

		if (env.ALLOWED_CIDRS && this.listIpRules().length === 0) {
			const cidrs = env.ALLOWED_CIDRS.split(',')
				.map((s) => s.trim())
				.filter(Boolean)
			let added = 0
			for (const raw of cidrs) {
				const normalized = normalizeCidr(raw)
				if (!normalized) continue
				this.createIpRule({
					cidr: normalized,
					label: `Env seed (${normalized})`,
					mode: 'allow',
					note: 'Seeded from ALLOWED_CIDRS',
				})
				added++
			}
			if (added > 0) {
				this.updateSettings({ enforceIpAllowlist: true })
			}
		}
	}
}
