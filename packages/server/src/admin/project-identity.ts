import type { CallerProjectIdentity } from '@larky/shared'

const DEFAULT_HEXLY_API_BASE = 'https://hexly.ai/api/projects'
const DEFAULT_OWNER = 'nocoo'
const OWNER_RE = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i
const REPO_RE = /^[a-z\d._-]{1,100}$/i
const HIT_TTL_MS = 60 * 60 * 1000
const MISS_TTL_MS = 5 * 60 * 1000

function isHttpsUrl(raw: unknown): raw is string {
	if (typeof raw !== 'string') return false
	try {
		const url = new URL(raw)
		return url.protocol === 'https:'
	} catch {
		return false
	}
}

export function resolveCallerProjectKey(
	caller: string,
	defaultOwner = DEFAULT_OWNER,
): string | null {
	const trimmed = caller.trim()
	if (!trimmed) return null
	const parts = trimmed.split('/')
	if (parts.length === 1) {
		const repo = parts[0] ?? ''
		const owner = defaultOwner.trim() || DEFAULT_OWNER
		if (!OWNER_RE.test(owner)) return null
		if (!REPO_RE.test(repo) || repo === '.' || repo === '..') return null
		return `${owner}/${repo}`.toLowerCase()
	}
	if (parts.length === 2) {
		const [owner = '', repo = ''] = parts
		if (!OWNER_RE.test(owner)) return null
		if (!REPO_RE.test(repo) || repo === '.' || repo === '..') return null
		return `${owner}/${repo}`.toLowerCase()
	}
	return null
}

interface RawHexlyLogo {
	url?: unknown
	width?: unknown
	height?: unknown
	format?: unknown
	role?: unknown
	background?: unknown
	usage?: unknown
	theme?: unknown
}

export function parseHexlyProjectIdentity(
	data: unknown,
	expectedKey: string,
): CallerProjectIdentity | null {
	if (!data || typeof data !== 'object') return null
	const raw = data as Record<string, unknown>
	if (raw.schemaVersion !== 1) return null
	if (typeof raw.owner !== 'string' || typeof raw.repo !== 'string') return null
	if (typeof raw.title !== 'string' || !raw.title.trim()) return null
	if (typeof raw.archived !== 'boolean') return null

	const descObj = raw.description as Record<string, unknown> | undefined
	const description =
		typeof descObj?.zh === 'string' && descObj.zh.trim()
			? descObj.zh.trim()
			: typeof descObj?.en === 'string'
				? descObj.en.trim()
				: ''

	if (!isHttpsUrl(raw.github) || !isHttpsUrl(raw.url)) return null
	const website = raw.website === null ? null : isHttpsUrl(raw.website) ? raw.website : null

	const iconsObj = raw.icons as Record<string, unknown> | undefined
	if (!isHttpsUrl(iconsObj?.small) || !isHttpsUrl(iconsObj?.large)) return null

	const resolvedKey = resolveCallerProjectKey(`${raw.owner}/${raw.repo}`)
	if (resolvedKey !== expectedKey) return null
	if (raw.github.toLowerCase() !== `https://github.com/${expectedKey}`) return null

	const logos = Array.isArray(raw.logos) ? (raw.logos as RawHexlyLogo[]) : []
	const navPngs = logos.filter(
		(logo): logo is RawHexlyLogo & { url: string; width: number; height: number } =>
			isHttpsUrl(logo.url) &&
			typeof logo.width === 'number' &&
			logo.width > 0 &&
			typeof logo.height === 'number' &&
			logo.height > 0 &&
			logo.role === 'project-identity' &&
			logo.background === 'transparent' &&
			logo.usage === 'navigation' &&
			logo.theme === 'any' &&
			logo.format === 'png',
	)
	const navigationIcon =
		navPngs
			.filter((logo) => Math.min(logo.width, logo.height) >= 64)
			.sort((a, b) => a.width * a.height - b.width * b.height)[0]?.url ?? iconsObj.small

	return {
		owner: raw.owner,
		repo: raw.repo,
		title: raw.title.trim(),
		description,
		archived: raw.archived,
		github: raw.github,
		website,
		url: raw.url,
		icons: {
			small: iconsObj.small,
			large: iconsObj.large,
		},
		navigationIcon,
	}
}

export function resolveHexlyApiBase(
	env: Record<string, string | undefined>,
	allowLoopback = false,
): string {
	const custom = env.HEXLY_API_BASE?.trim()
	if (allowLoopback && custom) {
		const url = new URL(custom)
		if (
			url.protocol !== 'http:' ||
			url.hostname !== '127.0.0.1' ||
			url.username ||
			url.password ||
			url.search ||
			url.hash
		) {
			throw new Error('Invalid HEXLY_API_BASE fixture endpoint')
		}
		return custom.replace(/\/+$/, '')
	}
	return DEFAULT_HEXLY_API_BASE
}

export interface ProjectIdentityCacheOptions {
	apiBase?: string
	defaultOwner?: string
	fetchImpl?: typeof fetch
	now?: () => number
}

export class HexlyProjectIdentityCache {
	private readonly apiBase: string
	private readonly defaultOwner: string
	private readonly fetchImpl: typeof fetch
	private readonly now: () => number
	private readonly cache = new Map<
		string,
		{ value: CallerProjectIdentity | null; expiresAt: number }
	>()
	private readonly inflight = new Map<string, Promise<CallerProjectIdentity | null>>()

	constructor(options?: ProjectIdentityCacheOptions) {
		this.apiBase = (options?.apiBase ?? DEFAULT_HEXLY_API_BASE).replace(/\/+$/, '')
		this.defaultOwner = options?.defaultOwner?.trim() || DEFAULT_OWNER
		this.fetchImpl = options?.fetchImpl ?? fetch
		this.now = options?.now ?? Date.now
	}

	async lookup(caller: string): Promise<CallerProjectIdentity | null> {
		const key = resolveCallerProjectKey(caller, this.defaultOwner)
		if (!key) return null

		const current = this.now()
		const cached = this.cache.get(key)
		if (cached && cached.expiresAt > current) {
			return cached.value
		}

		const running = this.inflight.get(key)
		if (running) return running

		const promise = this.fetchOne(key)
			.then((project) => {
				this.cache.set(key, {
					value: project,
					expiresAt: this.now() + (project ? HIT_TTL_MS : MISS_TTL_MS),
				})
				return project
			})
			.finally(() => {
				this.inflight.delete(key)
			})
		this.inflight.set(key, promise)
		return promise
	}

	private async fetchOne(key: string): Promise<CallerProjectIdentity | null> {
		try {
			const res = await this.fetchImpl(`${this.apiBase}/${key}`, {
				signal: AbortSignal.timeout(3000),
				redirect: 'manual',
			})
			if (!res.ok) return null
			return parseHexlyProjectIdentity(await res.json(), key)
		} catch {
			return null
		}
	}
}
