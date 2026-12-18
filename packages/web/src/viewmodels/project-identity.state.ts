import type { CallerProjectIdentity } from '@larky/shared'

import { fetchCallerProject } from '../services/admin-api.ts'

const HIT_TTL_MS = 60 * 60 * 1000
const MISS_TTL_MS = 5 * 60 * 1000
const CALLER_KEY_RE = /^[a-z\d][a-z\d._/-]{0,120}$/i

const cache = new Map<string, { project: CallerProjectIdentity | null; expiresAt: number }>()
const pending = new Map<string, Promise<CallerProjectIdentity | null>>()

export function normalizeCallerKey(owner: string): string | null {
	const cleaned = owner.trim().toLowerCase()
	if (!cleaned || cleaned.includes('..') || !CALLER_KEY_RE.test(cleaned)) return null
	return cleaned
}

export function cachedCallerProject(
	owner: string,
	nowMs = Date.now(),
): { hit: true; project: CallerProjectIdentity | null } | { hit: false } {
	const key = normalizeCallerKey(owner)
	if (!key) return { hit: true, project: null }
	const entry = cache.get(key)
	if (entry && entry.expiresAt > nowMs) {
		return { hit: true, project: entry.project }
	}
	cache.delete(key)
	return { hit: false }
}

export function clearCallerProjectCache(): void {
	cache.clear()
	pending.clear()
}

export async function loadCallerProject(
	owner: string,
	fetcher: (caller: string) => Promise<CallerProjectIdentity | null> = fetchCallerProject,
	now: () => number = Date.now,
): Promise<CallerProjectIdentity | null> {
	const key = normalizeCallerKey(owner)
	if (!key) return null

	const cached = cachedCallerProject(key, now())
	if (cached.hit) return cached.project

	const running = pending.get(key)
	if (running) return running

	const request = fetcher(key)
		.then((project) => {
			cache.set(key, {
				project,
				expiresAt: now() + (project ? HIT_TTL_MS : MISS_TTL_MS),
			})
			return project
		})
		.catch(() => null)
		.finally(() => {
			pending.delete(key)
		})
	pending.set(key, request)
	return request
}
