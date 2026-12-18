import { describe, expect, test } from 'bun:test'

import type { GatewayRoute } from '@larky/shared'

import {
	buildRouteInputFromDraft,
	createEmptyRouteDraft,
	describeAuthSummary,
	filterRoutes,
	formatProtocolShortLabel,
	routeToDraft,
} from '../../src/viewmodels/models.state.ts'

const ROUTES: GatewayRoute[] = [
	{
		id: 'mai',
		name: 'Foundry MAI',
		modelName: 'mai-transcribe-1',
		prefix: '/mai',
		upstreamHost: 'foundry.services.ai.azure.com',
		stripPrefix: true,
		auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
		allowedPathPrefixes: ['/speechtotext'],
		protocols: ['multipart', 'websocket'],
		modelMappings: {
			multipart: 'MAI-Transcribe-2.5',
			websocket: 'mai-transcribe-2-streaming',
		},
		allowedModels: ['MAI-Transcribe-2*'],
		enabled: true,
		description: 'Realtime transcription',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
	{
		id: 'maas',
		name: 'DeepSeek MaaS',
		modelName: 'deepseek-r1',
		prefix: '/maas',
		upstreamHost: 'api.deepseek.com',
		stripPrefix: true,
		auth: {
			kind: 'upstream_key',
			secretEnv: 'DEEPSEEK_API_KEY',
			headerMode: 'authorization_bearer',
		},
		allowedPathPrefixes: [],
		protocols: ['rest', 'sse'],
		modelMappings: {},
		allowedModels: [],
		enabled: false,
		description: 'External reasoning model',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
]

describe('models ViewModel', () => {
	test('filters routes by search query and auth/status filter', () => {
		expect(filterRoutes(ROUTES, 'deepseek', 'all').map((r) => r.id)).toEqual(['maas'])
		expect(filterRoutes(ROUTES, '', 'entra_mi').map((r) => r.id)).toEqual(['mai'])
		expect(filterRoutes(ROUTES, '', 'upstream_key').map((r) => r.id)).toEqual(['maas'])
		expect(filterRoutes(ROUTES, '', 'disabled').map((r) => r.id)).toEqual(['maas'])
	})

	test('converts between GatewayRoute and editable draft and builds validated payload', () => {
		const empty = createEmptyRouteDraft()
		expect(empty.authKind).toBe('entra_mi')
		expect(empty.stripPrefix).toBe(true)

		const draft = routeToDraft(ROUTES[0] as GatewayRoute)
		expect(draft.allowedPathPrefixesText).toBe('/speechtotext')
		expect(draft.modelMappings.multipart).toBe('MAI-Transcribe-2.5')
		expect(draft.modelMappings.websocket).toBe('mai-transcribe-2-streaming')
		expect(draft.allowedModelsText).toBe('MAI-Transcribe-2*')
		const built = buildRouteInputFromDraft(draft)
		expect(built.ok).toBe(true)
		if (built.ok) {
			expect(built.value.prefix).toBe('/mai')
			expect(built.value.allowedPathPrefixes).toEqual(['/speechtotext'])
			expect(built.value.modelMappings).toEqual({
				multipart: 'MAI-Transcribe-2.5',
				websocket: 'mai-transcribe-2-streaming',
			})
			expect(built.value.allowedModels).toEqual(['MAI-Transcribe-2*'])
		}

		expect(formatProtocolShortLabel('websocket')).toBe('WS')
		expect(formatProtocolShortLabel('multipart')).toBe('MULTI')
		expect(formatProtocolShortLabel('sse')).toBe('SSE')
		expect(formatProtocolShortLabel('rest')).toBe('REST')

		const bad = buildRouteInputFromDraft({ ...empty, name: '', prefix: '/admin' })
		expect(bad.ok).toBe(false)
	})

	test('describes auth profile status clearly for Entra MI and Key Vault env refs', () => {
		const entraSummary = describeAuthSummary(ROUTES[0] as GatewayRoute, {})
		expect(entraSummary.label).toContain('Entra MI')
		expect(entraSummary.tone).toBe('info')

		const okMaas = describeAuthSummary(ROUTES[1] as GatewayRoute, { DEEPSEEK_API_KEY: true })
		expect(okMaas.tone).toBe('success')

		const missingMaas = describeAuthSummary(ROUTES[1] as GatewayRoute, { DEEPSEEK_API_KEY: false })
		expect(missingMaas.tone).toBe('warning')
	})
})
