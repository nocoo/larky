import { describe, expect, test } from 'bun:test'

import type { ProxyKeyRecord } from '@larky/shared'

import {
	buildClientSnippets,
	buildKeyInputFromDraft,
	createEmptyKeyDraft,
	filterKeys,
	formatRelativeTime,
	getKeyStatus,
	keyToDraft,
} from '../../src/viewmodels/keys.state.ts'

const NOW = Date.parse('2026-12-13T10:00:00.000Z')

const KEYS: ProxyKeyRecord[] = [
	{
		id: 'k1',
		name: 'Speedo Local',
		owner: 'speedo-dev',
		keyPrefix: 'lky_abc12345...',
		keyHash: 'h1',
		allowedRoutes: ['mai', 'openai'],
		allowedModels: ['MAI-Transcribe-2*'],
		allowedCidrs: ['127.0.0.1/32'],
		rpmLimit: 120,
		enabled: true,
		expiresAt: '2027-01-01T00:00:00.000Z',
		lastUsedAt: '2026-12-13T09:00:00.000Z',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
	{
		id: 'k2',
		name: 'Expired CI Key',
		owner: 'ci-runner',
		keyPrefix: 'lky_exp12345...',
		keyHash: 'h2',
		allowedRoutes: ['*'],
		allowedModels: [],
		allowedCidrs: [],
		rpmLimit: null,
		enabled: true,
		expiresAt: '2026-01-01T00:00:00.000Z',
		lastUsedAt: null,
		createdAt: '2025-01-01T00:00:00.000Z',
		updatedAt: '2025-01-01T00:00:00.000Z',
	},
	{
		id: 'k3',
		name: 'Paused Roso',
		owner: 'roso-prod',
		keyPrefix: 'lky_dis12345...',
		keyHash: 'h3',
		allowedRoutes: ['models'],
		allowedModels: [],
		allowedCidrs: [],
		rpmLimit: null,
		enabled: false,
		expiresAt: null,
		lastUsedAt: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
]

describe('keys ViewModel', () => {
	test('computes status and filters keys by query and status', () => {
		expect(getKeyStatus(KEYS[0] as ProxyKeyRecord, NOW)).toBe('active')
		expect(getKeyStatus(KEYS[1] as ProxyKeyRecord, NOW)).toBe('expired')
		expect(getKeyStatus(KEYS[2] as ProxyKeyRecord, NOW)).toBe('disabled')

		expect(filterKeys(KEYS, 'speedo', 'all', NOW).map((k) => k.id)).toEqual(['k1'])
		expect(filterKeys(KEYS, '', 'active', NOW).map((k) => k.id)).toEqual(['k1'])
		expect(filterKeys(KEYS, '', 'expired', NOW).map((k) => k.id)).toEqual(['k2'])
		expect(filterKeys(KEYS, '', 'disabled', NOW).map((k) => k.id)).toEqual(['k3'])
	})

	test('builds validated key payload from editable draft', () => {
		const draft = keyToDraft(KEYS[0] as ProxyKeyRecord)
		expect(draft.rpmLimitText).toBe('120')
		expect(draft.allowedCidrsText).toBe('127.0.0.1/32')
		expect(draft.allowedModelsText).toBe('MAI-Transcribe-2*')

		const res = buildKeyInputFromDraft(draft)
		expect(res.ok).toBe(true)
		if (res.ok) {
			expect(res.value.rpmLimit).toBe(120)
			expect(res.value.allowedRoutes).toEqual(['mai', 'openai'])
			expect(res.value.allowedModels).toEqual(['MAI-Transcribe-2*'])
		}

		const invalidRpm = buildKeyInputFromDraft({
			...createEmptyKeyDraft(),
			name: 'Key',
			owner: 'dev',
			rpmLimitText: 'abc',
		})
		expect(invalidRpm.ok).toBe(false)
	})

	test('generates ready-to-use curl and OpenAI SDK snippets', () => {
		const snippets = buildClientSnippets('https://gateway.example.com', '/openai', 'lky_demo')
		expect(snippets.curl).toContain('https://gateway.example.com/openai')
		expect(snippets.curl).toContain('api-key: lky_demo')
		expect(snippets.openaiSdk).toContain('baseURL')
		expect(snippets.openaiSdk).toContain('lky_demo')
	})

	test('formats relative timestamps cleanly', () => {
		expect(formatRelativeTime(null, NOW)).toBe('Never')
		expect(formatRelativeTime(undefined, NOW)).toBe('Never')
		expect(formatRelativeTime('invalid-date', NOW)).toBe('Unknown')
		expect(formatRelativeTime('2026-12-13T09:59:30.000Z', NOW)).toBe('Just now')
		expect(formatRelativeTime('2026-12-13T09:45:00.000Z', NOW)).toBe('15m ago')
		expect(formatRelativeTime('2026-12-13T07:00:00.000Z', NOW)).toBe('3h ago')
		expect(formatRelativeTime('2026-12-08T10:00:00.000Z', NOW)).toBe('5d ago')
		expect(formatRelativeTime('2026-01-01T00:00:00.000Z', NOW)).toBe('2026-01-01')
	})
})
