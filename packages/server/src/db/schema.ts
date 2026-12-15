export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS routes (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	model_name TEXT NOT NULL DEFAULT '',
	prefix TEXT NOT NULL UNIQUE,
	upstream_host TEXT NOT NULL,
	strip_prefix INTEGER NOT NULL DEFAULT 1,
	auth_json TEXT NOT NULL,
	allowed_path_prefixes_json TEXT NOT NULL DEFAULT '[]',
	protocols_json TEXT NOT NULL DEFAULT '["rest","sse"]',
	model_mappings_json TEXT NOT NULL DEFAULT '{}',
	allowed_models_json TEXT NOT NULL DEFAULT '[]',
	enabled INTEGER NOT NULL DEFAULT 1,
	description TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proxy_keys (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	owner TEXT NOT NULL,
	key_prefix TEXT NOT NULL,
	key_hash TEXT NOT NULL UNIQUE,
	allowed_routes_json TEXT NOT NULL DEFAULT '["*"]',
	allowed_models_json TEXT NOT NULL DEFAULT '[]',
	allowed_cidrs_json TEXT NOT NULL DEFAULT '[]',
	rpm_limit INTEGER,
	enabled INTEGER NOT NULL DEFAULT 1,
	expires_at TEXT,
	last_used_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_rules (
	id TEXT PRIMARY KEY,
	cidr TEXT NOT NULL UNIQUE,
	label TEXT NOT NULL,
	mode TEXT NOT NULL DEFAULT 'allow',
	enabled INTEGER NOT NULL DEFAULT 1,
	note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
	id TEXT PRIMARY KEY,
	timestamp TEXT NOT NULL,
	request_id TEXT NOT NULL,
	owner TEXT,
	route_id TEXT,
	requested_model TEXT,
	response_model TEXT,
	method TEXT NOT NULL,
	path TEXT NOT NULL,
	source_ip TEXT NOT NULL,
	status_code INTEGER NOT NULL,
	upstream_latency_ms INTEGER NOT NULL,
	total_ms INTEGER NOT NULL,
	is_websocket INTEGER NOT NULL DEFAULT 0,
	error_code TEXT
);

CREATE TABLE IF NOT EXISTS admin_avatars (
	oid TEXT PRIMARY KEY,
	content_type TEXT NOT NULL,
	data BLOB NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs (request_id);
`
