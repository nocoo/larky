import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { SqliteStore } from '../../src/db/store.ts'
import { hashApiKey } from '../../src/gateway/auth-guard.ts'

describe('SqliteStore', () => {
	let store: SqliteStore

	beforeEach(() => {
		store = new SqliteStore(':memory:')
	})

	afterEach(() => {
		store.close()
	})

	test('pings healthy database and returns default settings', () => {
		expect(store.ping()).toBe(true)
		const deleteModeStore = new SqliteStore(':memory:', { journalMode: 'DELETE' })
		expect(deleteModeStore.ping()).toBe(true)
		deleteModeStore.close()
		expect(store.getSettings()).toEqual({
			enforceIpAllowlist: false,
			trustProxyHeaders: true,
			auditLogRetention: 1000,
		})

		const updated = store.updateSettings({
			enforceIpAllowlist: true,
			auditLogRetention: 250,
		})
		expect(updated).toEqual({
			enforceIpAllowlist: true,
			trustProxyHeaders: true,
			auditLogRetention: 250,
		})
	})

	test('performs full CRUD on routes/models with unique prefix enforcement', () => {
		const created = store.createRoute({
			id: 'mai',
			name: 'Foundry MAI',
			modelName: 'mai-transcribe-1',
			prefix: '/mai',
			upstreamHost: 'my-foundry.services.ai.azure.com',
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/speechtotext', '/mai/v1/realtime'],
			protocols: ['multipart', 'websocket'],
			description: 'MAI speech transcription',
		})

		expect(created.id).toBe('mai')
		expect(created.prefix).toBe('/mai')
		expect(created.enabled).toBe(true)
		expect(store.listRoutes()).toHaveLength(1)

		// Duplicate prefix fails cleanly
		expect(() =>
			store.createRoute({
				name: 'Duplicate Prefix',
				prefix: '/mai',
				upstreamHost: 'other.services.ai.azure.com',
				auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			}),
		).toThrow()

		const updated = store.updateRoute('mai', {
			name: 'Foundry MAI Updated',
			enabled: false,
			stripPrefix: false,
		})
		expect(updated?.name).toBe('Foundry MAI Updated')
		expect(updated?.enabled).toBe(false)
		expect(updated?.stripPrefix).toBe(false)

		expect(store.deleteRoute('mai')).toBe(true)
		expect(store.deleteRoute('mai')).toBe(false)
		expect(store.listRoutes()).toHaveLength(0)
	})

	test('creates, rotates, updates, and deletes proxy API keys without storing plaintext', () => {
		const { key, plaintextKey } = store.createKey({
			name: 'Speedo Local',
			owner: 'speedo-dev',
			allowedRoutes: ['mai', 'openai'],
			allowedCidrs: ['127.0.0.1/32'],
			rpmLimit: 60,
		})

		expect(plaintextKey.startsWith('lky_')).toBe(true)
		expect(key.keyHash).toBe(hashApiKey(plaintextKey))
		expect(key.keyPrefix.startsWith('lky_')).toBe(true)
		expect(key.keyPrefix.length).toBeLessThan(plaintextKey.length)
		expect(key.lastUsedAt).toBeNull()

		store.touchKeyLastUsed(key.id, '2026-12-13T10:00:00.000Z')
		expect(store.getKey(key.id)?.lastUsedAt).toBe('2026-12-13T10:00:00.000Z')

		const updated = store.updateKey(key.id, {
			name: 'Speedo Prod',
			rpmLimit: 120,
			enabled: false,
		})
		expect(updated?.name).toBe('Speedo Prod')
		expect(updated?.rpmLimit).toBe(120)
		expect(updated?.enabled).toBe(false)

		const rotated = store.rotateKey(key.id)
		expect(rotated).not.toBeNull()
		expect(rotated?.plaintextKey).not.toBe(plaintextKey)
		expect(rotated?.key.keyHash).toBe(hashApiKey(rotated?.plaintextKey ?? ''))
		expect(rotated?.key.keyHash).not.toBe(key.keyHash)

		expect(store.deleteKey(key.id)).toBe(true)
		expect(store.listKeys()).toHaveLength(0)
	})

	test('performs full CRUD on IP allow/deny rules', () => {
		const rule = store.createIpRule({
			cidr: '203.0.113.42',
			label: 'Home Static IP',
			mode: 'allow',
			note: 'Primary residential egress',
		})
		expect(rule.cidr).toBe('203.0.113.42/32')
		expect(rule.mode).toBe('allow')

		const updated = store.updateIpRule(rule.id, {
			mode: 'deny',
			enabled: false,
			label: 'Revoked IP',
		})
		expect(updated?.mode).toBe('deny')
		expect(updated?.enabled).toBe(false)
		expect(updated?.label).toBe('Revoked IP')

		expect(store.deleteIpRule(rule.id)).toBe(true)
		expect(store.listIpRules()).toHaveLength(0)
	})

	test('records audit logs, computes 24h stats, and prunes beyond retention', () => {
		store.updateSettings({ auditLogRetention: 3 })

		for (let i = 0; i < 5; i++) {
			store.recordAuditLog({
				timestamp: new Date(Date.now() - (5 - i) * 1000).toISOString(),
				requestId: `req-${i}`,
				owner: i % 2 === 0 ? 'speedo-dev' : 'roso-prod',
				routeId: 'mai',
				requestedModel: i === 3 ? 'mai-transcribe-2-streaming' : 'MAI-Transcribe-2.5',
				responseModel: i === 3 ? 'mai-transcribe-2-streaming' : 'MAI-Transcribe-2.5',
				method: 'POST',
				path: '/mai/speechtotext',
				sourceIp: '127.0.0.1',
				statusCode: i === 4 ? 502 : 200,
				upstreamLatencyMs: 20 + i * 10,
				totalMs: 25 + i * 10,
				isWebSocket: i === 3,
				errorCode: i === 4 ? 'upstream_error' : null,
			})
		}

		const logs = store.listAuditLogs({ limit: 10 })
		expect(logs).toHaveLength(3)
		expect(logs[0]?.requestId).toBe('req-4')

		const wsOnly = store.listAuditLogs({ isWebSocket: true })
		expect(wsOnly).toHaveLength(1)
		expect(wsOnly[0]?.requestId).toBe('req-3')

		const stats = store.get24hStats()
		expect(stats.requests24h).toBe(3)
		expect(stats.errors24h).toBe(1)
		expect(stats.wsSessions24h).toBe(1)
		expect(stats.avgLatencyMs).toBeGreaterThan(0)

		const observed = store.get24hObservedModels()
		expect(observed).toHaveLength(2)
		expect(observed[0]?.model).toBe('MAI-Transcribe-2.5')
		expect(observed[0]?.requests24h).toBe(2)
		expect(observed[0]?.errors24h).toBe(1)
		expect(observed[0]?.httpRequests24h).toBe(2)
		expect(observed[1]?.model).toBe('MAI-Transcribe-2-Streaming')
		expect(observed[1]?.wsRequests24h).toBe(1)
	})

	test('seeds initial config from env only when tables are empty', () => {
		const sampleHash = hashApiKey('lky_seed_secret_key')
		store.seedFromEnv({
			ROUTES_JSON: JSON.stringify([
				{
					id: 'openai',
					name: 'Azure OpenAI',
					prefix: '/openai',
					upstreamHost: 'demo.openai.azure.com',
					stripPrefix: false,
					auth: { kind: 'entra_mi', scope: 'https://cognitiveservices.azure.com/.default' },
				},
			]),
			PROXY_KEYS_JSON: JSON.stringify([
				{
					owner: 'ci-runner',
					keyHash: sampleHash,
					allowedRoutes: ['openai'],
				},
			]),
			ALLOWED_CIDRS: '10.0.0.0/8, 203.0.113.10',
		})

		expect(store.listRoutes()).toHaveLength(1)
		expect(store.listKeys()).toHaveLength(1)
		expect(store.listKeys()[0]?.keyHash).toBe(sampleHash)
		expect(store.listIpRules()).toHaveLength(2)
		expect(store.getSettings().enforceIpAllowlist).toBe(true)

		// Calling seedFromEnv a second time must be idempotent and not duplicate rows
		store.seedFromEnv({
			ROUTES_JSON: JSON.stringify([
				{
					id: 'mai',
					name: 'MAI',
					prefix: '/mai',
					upstreamHost: 'demo.services.ai.azure.com',
					auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
				},
			]),
		})
		expect(store.listRoutes()).toHaveLength(1)
	})
})
