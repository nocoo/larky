import { beforeEach, describe, expect, test } from 'bun:test'

import type { CallerProjectIdentity } from '@larky/shared'

import {
	cachedCallerProject,
	clearCallerProjectCache,
	loadCallerProject,
	normalizeCallerKey,
} from '../../src/viewmodels/project-identity.state.ts'

const SAMPLE_PROJECT: CallerProjectIdentity = {
	owner: 'nocoo',
	repo: 'mico',
	title: 'Mico',
	description: '一个本地优先的画布，让人与 AI Agent 共同创作',
	archived: false,
	github: 'https://github.com/nocoo/mico',
	website: 'https://mico.hexly.ai',
	url: 'https://hexly.ai/projects/mico',
	icons: {
		small: 'https://h.no.mt/projects/mico/64.webp',
		large: 'https://h.no.mt/projects/mico/512.webp',
	},
	navigationIcon: 'https://h.no.mt/projects/mico/nav.png',
}

describe('caller project identity ViewModel', () => {
	beforeEach(() => {
		clearCallerProjectCache()
	})

	test('normalizes valid caller slugs and rejects unsafe values', () => {
		expect(normalizeCallerKey('  Mico ')).toBe('mico')
		expect(normalizeCallerKey('nocoo/speedo')).toBe('nocoo/speedo')
		expect(normalizeCallerKey('')).toBeNull()
		expect(normalizeCallerKey('../etc')).toBeNull()
		expect(normalizeCallerKey('bad space')).toBeNull()
	})

	test('caches resolved projects, deduplicates inflight requests, and handles misses', async () => {
		let calls = 0
		const fetcher = async (key: string) => {
			calls++
			return key === 'mico' ? SAMPLE_PROJECT : null
		}

		const [a, b] = await Promise.all([
			loadCallerProject('Mico', fetcher),
			loadCallerProject('mico', fetcher),
		])
		expect(a?.title).toBe('Mico')
		expect(b?.title).toBe('Mico')
		expect(calls).toBe(1)

		const cached = cachedCallerProject('mico')
		expect(cached.hit).toBe(true)
		if (cached.hit) expect(cached.project?.title).toBe('Mico')

		expect(await loadCallerProject('unknown-app', fetcher)).toBeNull()
		expect(await loadCallerProject('unknown-app', fetcher)).toBeNull()
		expect(calls).toBe(2)
	})
})
