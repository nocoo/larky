import {
	type ProxyKeyCreateInput,
	type ProxyKeyRecord,
	type ValidationResult,
	validateProxyKeyInput,
} from '@larky/shared'

export type KeyStatus = 'active' | 'disabled' | 'expired'
export type KeyStatusFilter = 'all' | KeyStatus

export interface KeyDraft {
	name: string
	owner: string
	allRoutes: boolean
	selectedRoutes: string[]
	allowedModelsText: string
	allowedCidrsText: string
	rpmLimitText: string
	expiresAt: string
	enabled: boolean
}

export function getKeyStatus(key: ProxyKeyRecord, nowMs = Date.now()): KeyStatus {
	if (!key.enabled) return 'disabled'
	if (key.expiresAt && Date.parse(key.expiresAt) <= nowMs) return 'expired'
	return 'active'
}

export function filterKeys(
	keys: readonly ProxyKeyRecord[],
	query: string,
	statusFilter: KeyStatusFilter,
	nowMs = Date.now(),
): ProxyKeyRecord[] {
	const needle = query.trim().toLowerCase()
	return keys.filter((key) => {
		const status = getKeyStatus(key, nowMs)
		if (statusFilter !== 'all' && status !== statusFilter) return false
		if (!needle) return true
		const haystack = [
			key.name,
			key.owner,
			key.keyPrefix,
			...key.allowedRoutes,
			...(key.allowedModels ?? []),
		]
			.join(' ')
			.toLowerCase()
		return haystack.includes(needle)
	})
}

export function createEmptyKeyDraft(): KeyDraft {
	return {
		name: '',
		owner: '',
		allRoutes: true,
		selectedRoutes: [],
		allowedModelsText: '',
		allowedCidrsText: '',
		rpmLimitText: '',
		expiresAt: '',
		enabled: true,
	}
}

export function keyToDraft(key: ProxyKeyRecord): KeyDraft {
	const allRoutes = key.allowedRoutes.includes('*')
	return {
		name: key.name,
		owner: key.owner,
		allRoutes,
		selectedRoutes: allRoutes ? [] : [...key.allowedRoutes],
		allowedModelsText: (key.allowedModels ?? []).join('\n'),
		allowedCidrsText: key.allowedCidrs.join('\n'),
		rpmLimitText: key.rpmLimit === null ? '' : String(key.rpmLimit),
		expiresAt: key.expiresAt ? key.expiresAt.slice(0, 10) : '',
		enabled: key.enabled,
	}
}

export function buildKeyInputFromDraft(draft: KeyDraft): ValidationResult<ProxyKeyCreateInput> {
	let rpmLimit: number | null = null
	if (draft.rpmLimitText.trim()) {
		if (!/^\d+$/.test(draft.rpmLimitText.trim())) {
			return { ok: false, error: 'RPM limit must be a positive integer' }
		}
		rpmLimit = Number(draft.rpmLimitText.trim())
	}

	const allowedModels = draft.allowedModelsText
		.split(/[\n,]/)
		.map((s) => s.trim())
		.filter(Boolean)

	const allowedCidrs = draft.allowedCidrsText
		.split(/[\n,]/)
		.map((s) => s.trim())
		.filter(Boolean)

	const allowedRoutes = draft.allRoutes ? ['*'] : draft.selectedRoutes
	const expiresAt = draft.expiresAt.trim()
		? new Date(`${draft.expiresAt.trim()}T23:59:59.000Z`).toISOString()
		: null

	const checked = validateProxyKeyInput({
		name: draft.name,
		owner: draft.owner,
		allowedRoutes,
		allowedModels,
		allowedCidrs,
		rpmLimit,
		enabled: draft.enabled,
		expiresAt,
	})
	if (!checked.ok) return checked
	return { ok: true, value: checked.value }
}

export function buildClientSnippets(
	gatewayOrigin: string,
	routePrefix: string,
	sampleKey: string,
): { curl: string; openaiSdk: string } {
	const cleanOrigin = gatewayOrigin.replace(/\/+$/, '')
	const cleanPrefix = routePrefix.startsWith('/') ? routePrefix : `/${routePrefix}`
	return {
		curl: `curl -X POST "${cleanOrigin}${cleanPrefix}/v1/chat/completions" \\\n  -H "api-key: ${sampleKey}" \\\n  -H "content-type: application/json" \\\n  -d '{"model":"gpt-4o","messages":[{"role":"user","content":"Hello"}]}'`,
		openaiSdk: `import OpenAI from "openai"\n\nconst client = new OpenAI({\n  baseURL: "${cleanOrigin}${cleanPrefix}/v1",\n  apiKey: "${sampleKey}",\n})`,
	}
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
	if (!iso) return 'Never'
	const parsed = Date.parse(iso)
	if (!Number.isFinite(parsed)) return 'Unknown'
	const diffSec = Math.floor((nowMs - parsed) / 1000)
	if (diffSec < 0) return iso.slice(0, 10)
	if (diffSec < 60) return 'Just now'
	const diffMin = Math.floor(diffSec / 60)
	if (diffMin < 60) return `${diffMin}m ago`
	const diffHour = Math.floor(diffMin / 60)
	if (diffHour < 24) return `${diffHour}h ago`
	const diffDay = Math.floor(diffHour / 24)
	if (diffDay < 30) return `${diffDay}d ago`
	return iso.slice(0, 10)
}
