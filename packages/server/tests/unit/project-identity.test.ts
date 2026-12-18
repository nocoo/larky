import { describe, expect, test } from 'bun:test'

import {
	HexlyProjectIdentityCache,
	parseHexlyProjectIdentity,
	resolveCallerProjectKey,
	resolveHexlyApiBase,
} from '../../src/admin/project-identity.ts'

const SAMPLE_PAYLOAD = {
	schemaVersion: 1,
	owner: 'nocoo',
	repo: 'roso',
	title: 'Rosō',
	description: { en: 'Meeting intelligence workspace', zh: '本地个人会议智能基座' },
	archived: false,
	github: 'https://github.com/nocoo/roso',
	website: 'https://roso.hexly.ai',
	url: 'https://hexly.ai/projects/roso',
	icons: {
		small: 'https://h.no.mt/projects/roso/64.webp',
		large: 'https://h.no.mt/projects/roso/512.webp',
	},
	logos: [
		{
			url: 'https://h.no.mt/projects/roso/nav-64.png',
			width: 64,
			height: 64,
			format: 'png',
			role: 'project-identity',
			background: 'transparent',
			usage: 'navigation',
			theme: 'any',
		},
	],
}

describe('Hexly project identity service', () => {
	test('resolves caller slugs and owner/repo keys safely', () => {
		expect(resolveCallerProjectKey('roso')).toBe('nocoo/roso')
		expect(resolveCallerProjectKey('NOCOO/Speedo')).toBe('nocoo/speedo')
		expect(resolveCallerProjectKey('mico', 'team')).toBe('team/mico')
		expect(resolveCallerProjectKey('')).toBeNull()
		expect(resolveCallerProjectKey('a/b/c')).toBeNull()
		expect(resolveCallerProjectKey('..')).toBeNull()
		expect(resolveCallerProjectKey('nocoo/..')).toBeNull()
	})

	test('parses valid Hexly project payload and rejects mismatched or non-https fields', () => {
		const parsed = parseHexlyProjectIdentity(SAMPLE_PAYLOAD, 'nocoo/roso')
		expect(parsed).toEqual({
			owner: 'nocoo',
			repo: 'roso',
			title: 'Rosō',
			description: '本地个人会议智能基座',
			archived: false,
			github: 'https://github.com/nocoo/roso',
			website: 'https://roso.hexly.ai',
			url: 'https://hexly.ai/projects/roso',
			icons: {
				small: 'https://h.no.mt/projects/roso/64.webp',
				large: 'https://h.no.mt/projects/roso/512.webp',
			},
			navigationIcon: 'https://h.no.mt/projects/roso/nav-64.png',
		})

		expect(parseHexlyProjectIdentity(SAMPLE_PAYLOAD, 'nocoo/mico')).toBeNull()
		expect(
			parseHexlyProjectIdentity({ ...SAMPLE_PAYLOAD, schemaVersion: 2 }, 'nocoo/roso'),
		).toBeNull()
		expect(
			parseHexlyProjectIdentity(
				{ ...SAMPLE_PAYLOAD, github: 'http://github.com/nocoo/roso' },
				'nocoo/roso',
			),
		).toBeNull()
	})

	test('validates HEXLY_API_BASE override strictly for loopback only', () => {
		expect(resolveHexlyApiBase({}, false)).toBe('https://hexly.ai/api/projects')
		expect(resolveHexlyApiBase({ HEXLY_API_BASE: 'http://127.0.0.1:17071/hexly/' }, true)).toBe(
			'http://127.0.0.1:17071/hexly',
		)
		expect(() => resolveHexlyApiBase({ HEXLY_API_BASE: 'https://evil.example' }, true)).toThrow()
	})

	test('caches hits and misses and deduplicates concurrent lookups', async () => {
		let calls = 0
		const cache = new HexlyProjectIdentityCache({
			fetchImpl: (async (url: string | URL | Request) => {
				calls++
				if (String(url).endsWith('/nocoo/roso')) {
					return Response.json(SAMPLE_PAYLOAD)
				}
				return new Response('not found', { status: 404 })
			}) as unknown as typeof fetch,
		})

		const [a, b] = await Promise.all([cache.lookup('roso'), cache.lookup('nocoo/roso')])
		expect(a?.title).toBe('Rosō')
		expect(b?.title).toBe('Rosō')
		expect(calls).toBe(1)

		expect(await cache.lookup('unknown-project')).toBeNull()
		expect(await cache.lookup('unknown-project')).toBeNull()
		expect(calls).toBe(2)
	})
})
