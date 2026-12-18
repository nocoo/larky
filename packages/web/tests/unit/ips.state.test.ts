import { describe, expect, test } from 'bun:test'

import type { IpRule } from '@larky/shared'

import {
	buildIpRuleInputFromDraft,
	createEmptyIpRuleDraft,
	exportAcaIngressRulesJson,
	filterIpRules,
	ipRuleToDraft,
} from '../../src/viewmodels/ips.state.ts'

const RULES: IpRule[] = [
	{
		id: 'r1',
		cidr: '203.0.113.42/32',
		label: 'Office VPN',
		mode: 'allow',
		enabled: true,
		note: 'Main office egress',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
	{
		id: 'r2',
		cidr: '198.51.100.0/24',
		label: 'Blocked Range',
		mode: 'deny',
		enabled: true,
		note: 'Abuse source',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
	{
		id: 'r3',
		cidr: '10.0.0.0/8',
		label: 'Disabled Rule',
		mode: 'allow',
		enabled: false,
		note: '',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	},
]

describe('IP rules ViewModel', () => {
	test('filters IP rules by query and mode', () => {
		expect(filterIpRules(RULES, 'vpn', 'all').map((r) => r.id)).toEqual(['r1'])
		expect(filterIpRules(RULES, '', 'allow').map((r) => r.id)).toEqual(['r1', 'r3'])
		expect(filterIpRules(RULES, '', 'deny').map((r) => r.id)).toEqual(['r2'])
	})

	test('validates IP rule draft and converts to normalized input', () => {
		const empty = createEmptyIpRuleDraft('127.0.0.1')
		expect(empty.cidr).toBe('127.0.0.1')

		const draft = ipRuleToDraft(RULES[0] as IpRule)
		const built = buildIpRuleInputFromDraft(draft)
		expect(built.ok).toBe(true)

		const invalid = buildIpRuleInputFromDraft({ ...empty, cidr: 'bad-ip', label: 'Bad' })
		expect(invalid.ok).toBe(false)
	})

	test('exports enabled rules to Azure Container Apps ipSecurityRestrictions JSON', () => {
		const json = exportAcaIngressRulesJson(RULES)
		const parsed = JSON.parse(json) as Array<{
			name: string
			ipAddressRange: string
			action: string
		}>
		expect(parsed).toHaveLength(2)
		expect(parsed[0]).toEqual({
			name: 'office-vpn',
			ipAddressRange: '203.0.113.42/32',
			action: 'Allow',
		})
		expect(parsed[1]?.action).toBe('Deny')
	})
})
