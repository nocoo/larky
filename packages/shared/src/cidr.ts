import type { IpCheckResult, IpRule } from './types.ts'

export interface ParsedIp {
	version: 4 | 6
	value: bigint
}

export interface ParsedCidr {
	version: 4 | 6
	network: bigint
	prefix: number
	normalized: string
}

const IPV4_PART = /^(0|[1-9]\d{0,2})$/
const IPV6_PART = /^[0-9a-fA-F]{1,4}$/
const PREFIX_INT = /^(0|[1-9]\d{0,2})$/

function parseIpv4(input: string): bigint | null {
	const parts = input.split('.')
	if (parts.length !== 4) return null
	let value = 0n
	for (const part of parts) {
		if (!IPV4_PART.test(part)) return null
		const num = Number(part)
		if (num > 255) return null
		value = (value << 8n) | BigInt(num)
	}
	return value
}

function formatIpv4(value: bigint): string {
	return [
		Number((value >> 24n) & 0xffn),
		Number((value >> 16n) & 0xffn),
		Number((value >> 8n) & 0xffn),
		Number(value & 0xffn),
	].join('.')
}

function parseIpv6(raw: string): ParsedIp | null {
	// Strip optional brackets and zone id (e.g. [fe80::1%en0])
	let input = raw
	if (input.startsWith('[') && input.endsWith(']')) {
		input = input.slice(1, -1)
	}
	const zoneIdx = input.indexOf('%')
	if (zoneIdx !== -1) {
		input = input.slice(0, zoneIdx)
	}
	if (!input.includes(':')) return null

	// Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) to canonical IPv4
	const lower = input.toLowerCase()
	if (lower.startsWith('::ffff:')) {
		const v4Part = lower.slice('::ffff:'.length)
		if (v4Part.includes('.')) {
			const v4 = parseIpv4(v4Part)
			return v4 === null ? null : { version: 4, value: v4 }
		}
	}

	const doubleColonParts = input.split('::')
	if (doubleColonParts.length > 2) return null

	let groups: string[]
	if (doubleColonParts.length === 2) {
		const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : []
		const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : []
		const missing = 8 - (left.length + right.length)
		if (missing < 1) return null
		groups = [...left, ...Array<string>(missing).fill('0'), ...right]
	} else {
		groups = input.split(':')
		if (groups.length !== 8) return null
	}

	let value = 0n
	for (const g of groups) {
		if (!IPV6_PART.test(g)) return null
		value = (value << 16n) | BigInt(Number.parseInt(g, 16))
	}

	// Also unwrap hex form of IPv4-mapped IPv6 (::ffff:xxxx:xxxx)
	if (
		value >= 0x0000_0000_0000_0000_0000_ffff_0000_0000n &&
		value <= 0x0000_0000_0000_0000_0000_ffff_ffff_ffffn
	) {
		return { version: 4, value: value & 0xffff_ffffn }
	}

	return { version: 6, value }
}

export function parseIp(raw: string): ParsedIp | null {
	const trimmed = raw.trim()
	if (!trimmed) return null

	if (trimmed.includes(':')) {
		return parseIpv6(trimmed)
	}
	const v4 = parseIpv4(trimmed)
	return v4 === null ? null : { version: 4, value: v4 }
}

export function normalizeIp(raw: string): string | null {
	const parsed = parseIp(raw)
	if (!parsed) return null
	if (parsed.version === 4) {
		return formatIpv4(parsed.value)
	}
	let cleaned = raw.trim().toLowerCase()
	if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
		cleaned = cleaned.slice(1, -1)
	}
	const zoneIdx = cleaned.indexOf('%')
	if (zoneIdx !== -1) {
		cleaned = cleaned.slice(0, zoneIdx)
	}
	return cleaned
}

export function parseCidr(raw: string): ParsedCidr | null {
	const trimmed = raw.trim()
	if (!trimmed) return null

	const slashParts = trimmed.split('/')
	if (slashParts.length > 2) return null

	const ipPart = slashParts[0] ?? ''
	const parsedIp = parseIp(ipPart)
	if (!parsedIp) return null

	const maxBits = parsedIp.version === 4 ? 32 : 128
	let prefix = maxBits
	if (slashParts.length === 2) {
		const prefixPart = slashParts[1] ?? ''
		if (!PREFIX_INT.test(prefixPart)) return null
		prefix = Number(prefixPart)
		if (prefix < 0 || prefix > maxBits) return null
	}

	const hostBits = BigInt(maxBits - prefix)
	const network = prefix === 0 ? 0n : (parsedIp.value >> hostBits) << hostBits
	const canonicalIp = normalizeIp(ipPart)
	if (!canonicalIp) return null

	return {
		version: parsedIp.version,
		network,
		prefix,
		normalized: `${canonicalIp}/${prefix}`,
	}
}

export function normalizeCidr(raw: string): string | null {
	return parseCidr(raw)?.normalized ?? null
}

export function isIpInCidr(ip: string, cidr: string): boolean {
	const parsedIp = parseIp(ip)
	const parsedCidr = parseCidr(cidr)
	if (!parsedIp || !parsedCidr) return false
	if (parsedIp.version !== parsedCidr.version) return false
	if (parsedCidr.prefix === 0) return true

	const totalBits = parsedIp.version === 4 ? 32 : 128
	const shift = BigInt(totalBits - parsedCidr.prefix)
	return parsedIp.value >> shift === parsedCidr.network >> shift
}

export function isIpInCidrList(ip: string, cidrs: readonly string[]): boolean {
	for (const cidr of cidrs) {
		if (isIpInCidr(ip, cidr)) return true
	}
	return false
}

export function evaluateIpAccess(
	ip: string,
	rules: readonly IpRule[],
	enforceAllowlist: boolean,
): IpCheckResult {
	const normalized = normalizeIp(ip)
	if (!normalized) {
		return {
			ip,
			allowed: false,
			reason: 'invalid_ip',
			matchedRule: null,
		}
	}

	const enabledRules = rules.filter((r) => r.enabled)

	// Explicit deny rules always take precedence
	for (const rule of enabledRules) {
		if (rule.mode === 'deny' && isIpInCidr(normalized, rule.cidr)) {
			return {
				ip: normalized,
				allowed: false,
				reason: 'denied_by_rule',
				matchedRule: rule,
			}
		}
	}

	for (const rule of enabledRules) {
		if (rule.mode === 'allow' && isIpInCidr(normalized, rule.cidr)) {
			return {
				ip: normalized,
				allowed: true,
				reason: 'allowed_by_rule',
				matchedRule: rule,
			}
		}
	}

	if (!enforceAllowlist) {
		return {
			ip: normalized,
			allowed: true,
			reason: 'allowlist_not_enforced',
			matchedRule: null,
		}
	}

	return {
		ip: normalized,
		allowed: false,
		reason: 'not_in_allowlist',
		matchedRule: null,
	}
}
