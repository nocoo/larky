import {
	type IpRule,
	type IpRuleInput,
	type IpRuleMode,
	validateIpRuleInput,
	type ValidationResult,
} from '@larky/shared'

export type IpModeFilter = 'all' | IpRuleMode

export interface IpRuleDraft {
	cidr: string
	label: string
	mode: IpRuleMode
	enabled: boolean
	note: string
}

export function createEmptyIpRuleDraft(defaultCidr = ''): IpRuleDraft {
	return {
		cidr: defaultCidr,
		label: '',
		mode: 'allow',
		enabled: true,
		note: '',
	}
}

export function ipRuleToDraft(rule: IpRule): IpRuleDraft {
	return {
		cidr: rule.cidr,
		label: rule.label,
		mode: rule.mode,
		enabled: rule.enabled,
		note: rule.note,
	}
}

export function buildIpRuleInputFromDraft(draft: IpRuleDraft): ValidationResult<IpRuleInput> {
	return validateIpRuleInput({
		cidr: draft.cidr,
		label: draft.label,
		mode: draft.mode,
		enabled: draft.enabled,
		note: draft.note,
	})
}

export function filterIpRules(
	rules: readonly IpRule[],
	query: string,
	modeFilter: IpModeFilter,
): IpRule[] {
	const needle = query.trim().toLowerCase()
	return rules.filter((rule) => {
		if (modeFilter !== 'all' && rule.mode !== modeFilter) return false
		if (!needle) return true
		const haystack = [rule.cidr, rule.label, rule.note].join(' ').toLowerCase()
		return haystack.includes(needle)
	})
}

function slugifyRuleName(label: string): string {
	const slug = label
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32)
	return slug || 'ip-rule'
}

export function exportAcaIngressRulesJson(rules: readonly IpRule[]): string {
	const restrictions = rules
		.filter((rule) => rule.enabled)
		.map((rule) => ({
			name: slugifyRuleName(rule.label),
			ipAddressRange: rule.cidr,
			action: rule.mode === 'allow' ? 'Allow' : 'Deny',
		}))
	return JSON.stringify(restrictions, null, 2)
}
