import { describe, expect, test } from 'bun:test'

import {
	formatModelDisplayName,
	isModelAllowed,
	matchesModelPattern,
	normalizeRoutePrefix,
	validateAllowedModels,
	validateIpRuleInput,
	validateModelMappings,
	validateProxyKeyInput,
	validateRouteInput,
	validateUpstreamHost,
} from '../src/validation.ts'

describe('route validation', () => {
	test('normalizes route prefixes and blocks reserved control plane prefixes', () => {
		expect(normalizeRoutePrefix('mai/')).toBe('/mai')
		expect(normalizeRoutePrefix('/openai///')).toBe('/openai')
		expect(normalizeRoutePrefix('/models/v1')).toBe('/models/v1')

		for (const reserved of ['/admin', '/admin/keys', '/api/admin', '/api/live', '/healthz']) {
			const res = validateRouteInput({
				name: 'Bad',
				prefix: reserved,
				upstreamHost: 'foundry.services.ai.azure.com',
				auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			})
			expect(res.ok).toBe(false)
		}
	})

	test('validates upstreamHost with anti-SSRF rules', () => {
		expect(validateUpstreamHost('my-foundry.services.ai.azure.com').ok).toBe(true)
		expect(validateUpstreamHost('my-aoai.openai.azure.com:443').ok).toBe(true)

		// Reject schemes, paths, userinfo, metadata IP, and loopback by default
		expect(validateUpstreamHost('https://my-foundry.services.ai.azure.com').ok).toBe(false)
		expect(validateUpstreamHost('my-foundry.services.ai.azure.com/v1').ok).toBe(false)
		expect(validateUpstreamHost('user@my-foundry.services.ai.azure.com').ok).toBe(false)
		expect(validateUpstreamHost('169.254.169.254').ok).toBe(false)
		expect(validateUpstreamHost('127.0.0.1:8080').ok).toBe(false)
		expect(validateUpstreamHost('localhost:8080').ok).toBe(false)

		// Loopback allowed ONLY when explicitly permitted (e.g. test/dev mode)
		expect(validateUpstreamHost('127.0.0.1:18080', { allowLoopback: true }).ok).toBe(true)
		expect(validateUpstreamHost('localhost:18080', { allowLoopback: true }).ok).toBe(true)
		// Metadata endpoint is ALWAYS rejected even in allowLoopback mode
		expect(validateUpstreamHost('169.254.169.254', { allowLoopback: true }).ok).toBe(false)
	})

	test('validates full route inputs for entra_mi and upstream_key profiles', () => {
		const entra = validateRouteInput({
			name: 'Foundry MAI',
			modelName: 'mai-transcribe-1',
			prefix: '/mai',
			upstreamHost: 'foundry.services.ai.azure.com',
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/speechtotext', '/mai/v1/realtime'],
			protocols: ['multipart', 'websocket'],
		})
		expect(entra.ok).toBe(true)

		const missingScope = validateRouteInput({
			name: 'Broken Entra',
			prefix: '/mai',
			upstreamHost: 'foundry.services.ai.azure.com',
			auth: { kind: 'entra_mi', scope: '' },
		})
		expect(missingScope.ok).toBe(false)

		const maas = validateRouteInput({
			name: 'DeepSeek MaaS',
			prefix: '/maas',
			upstreamHost: 'api.deepseek.com',
			auth: {
				kind: 'upstream_key',
				secretEnv: 'DEEPSEEK_API_KEY',
				headerMode: 'authorization_bearer',
			},
		})
		expect(maas.ok).toBe(true)

		const badEnvName = validateRouteInput({
			name: 'Bad Env',
			prefix: '/maas',
			upstreamHost: 'api.deepseek.com',
			auth: {
				kind: 'upstream_key',
				secretEnv: 'not a valid env!',
				headerMode: 'api-key',
			},
		})
		expect(badEnvName.ok).toBe(false)
	})
})

describe('proxy key and IP rule validation', () => {
	test('validates proxy key creation inputs', () => {
		expect(
			validateProxyKeyInput({
				name: 'Speedo Dev',
				owner: 'speedo-dev',
				allowedRoutes: ['mai', 'openai'],
				allowedCidrs: ['10.0.0.0/8', '203.0.113.5'],
				rpmLimit: 120,
			}).ok,
		).toBe(true)

		expect(
			validateProxyKeyInput({
				name: '',
				owner: 'speedo-dev',
				allowedRoutes: ['*'],
			}).ok,
		).toBe(false)

		expect(
			validateProxyKeyInput({
				name: 'Bad CIDR Key',
				owner: 'speedo-dev',
				allowedRoutes: ['*'],
				allowedCidrs: ['999.999.999.999'],
			}).ok,
		).toBe(false)

		expect(
			validateProxyKeyInput({
				name: 'Bad RPM Key',
				owner: 'speedo-dev',
				allowedRoutes: ['*'],
				rpmLimit: 0,
			}).ok,
		).toBe(false)

		expect(
			validateProxyKeyInput({
				name: 'No Routes Key',
				owner: 'speedo-dev',
				allowedRoutes: [],
			}).ok,
		).toBe(false)
	})

	test('validates IP rule inputs', () => {
		const valid = validateIpRuleInput({
			cidr: '203.0.113.10',
			label: 'Office VPN',
			mode: 'allow',
		})
		expect(valid.ok).toBe(true)
		if (valid.ok) {
			expect(valid.value.cidr).toBe('203.0.113.10/32')
		}

		expect(validateIpRuleInput({ cidr: 'not-a-cidr', label: 'Bad' }).ok).toBe(false)
		expect(validateIpRuleInput({ cidr: '10.0.0.0/8', label: '   ' }).ok).toBe(false)
	})

	test('validates protocol model mappings and wildcard model allowlists', () => {
		expect(matchesModelPattern('MAI-Transcribe-2.5', 'mai-transcribe-2.5')).toBe(true)
		expect(matchesModelPattern('MAI-Transcribe-2.5', 'MAI-Transcribe-2*')).toBe(true)
		expect(matchesModelPattern('MAI-Transcribe-3.0', 'MAI-Transcribe-2*')).toBe(false)
		expect(matchesModelPattern('mai-transcribe-2-streaming', '*-streaming')).toBe(true)
		expect(matchesModelPattern('mai-transcribe-2-streaming', 'mai-*-2-*')).toBe(true)
		expect(matchesModelPattern('mai-transcribe-3-batch', 'mai-*-2-*')).toBe(false)

		expect(isModelAllowed(null, [])).toBe(true)
		expect(isModelAllowed(null, ['MAI-Transcribe-2.5'])).toBe(false)
		expect(isModelAllowed('MAI-Transcribe-2.5', ['MAI-Transcribe-2*'])).toBe(true)
		expect(isModelAllowed('MAI-Transcribe-3', ['MAI-Transcribe-2*'])).toBe(false)

		const validMappings = validateModelMappings({
			multipart: ' MAI-Transcribe-2.5 ',
			websocket: 'mai-transcribe-2-streaming',
			rest: '   ',
		})
		expect(validMappings.ok).toBe(true)
		if (validMappings.ok) {
			expect(validMappings.value).toEqual({
				multipart: 'MAI-Transcribe-2.5',
				websocket: 'mai-transcribe-2-streaming',
			})
		}

		expect(validateModelMappings({ multipart: 'bad model name!' }).ok).toBe(false)

		const validAllowed = validateAllowedModels([
			'MAI-Transcribe-2.5',
			'mai-transcribe-2.5',
			'MAI-Transcribe-2*',
			'  ',
		])
		expect(validAllowed.ok).toBe(true)
		if (validAllowed.ok) {
			expect(validAllowed.value).toEqual(['MAI-Transcribe-2.5', 'MAI-Transcribe-2*'])
		}
		expect(validateAllowedModels(['bad model!']).ok).toBe(false)

		expect(formatModelDisplayName('mai-transcribe-2-streaming')).toBe('MAI-Transcribe-2-Streaming')
		expect(formatModelDisplayName('MAI-Transcribe-2.5')).toBe('MAI-Transcribe-2.5')
		expect(formatModelDisplayName('mai-transcribe-2.5-streaming')).toBe(
			'MAI-Transcribe-2.5-Streaming',
		)
		expect(formatModelDisplayName('mai-transcribe-3')).toBe('MAI-Transcribe-3')
		expect(formatModelDisplayName('mai-voice-1')).toBe('MAI-Voice-1')
		expect(formatModelDisplayName('mai-voice-2-flash')).toBe('MAI-Voice-2-Flash')
		expect(formatModelDisplayName('mai-voice-2.1')).toBe('MAI-Voice-2.1')
		expect(formatModelDisplayName('mai-voice-2.1-flash')).toBe('MAI-Voice-2.1-Flash')
		expect(formatModelDisplayName('gpt-4o-mini')).toBe('gpt-4o-mini')
	})
})
