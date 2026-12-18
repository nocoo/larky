import { describe, expect, test } from 'bun:test'

import {
	evaluateIpAccess,
	isIpInCidr,
	isIpInCidrList,
	normalizeCidr,
	normalizeIp,
	parseCidr,
	parseIp,
} from '../src/cidr.ts'
import type { IpRule } from '../src/types.ts'

describe('CIDR and IP parsing', () => {
	test('parses valid IPv4 addresses and rejects invalid ones', () => {
		expect(parseIp('127.0.0.1')).toEqual({ version: 4, value: 0x7f000001n })
		expect(parseIp('203.0.113.42')).toEqual({ version: 4, value: 0xcb00712an })
		expect(parseIp('0.0.0.0')).toEqual({ version: 4, value: 0n })
		expect(parseIp('255.255.255.255')).toEqual({ version: 4, value: 0xffffffffn })

		expect(parseIp('256.0.0.1')).toBeNull()
		expect(parseIp('127.0.0')).toBeNull()
		expect(parseIp('127.0.0.1.2')).toBeNull()
		expect(parseIp('01.2.3.4')).toBeNull()
		expect(parseIp('not-an-ip')).toBeNull()
		expect(parseIp('')).toBeNull()
	})

	test('parses valid IPv6 addresses including compressed and IPv4-mapped forms', () => {
		expect(parseIp('::1')).toEqual({ version: 6, value: 1n })
		expect(parseIp('::')).toEqual({ version: 6, value: 0n })
		expect(parseIp('2001:db8::1')).toEqual({
			version: 6,
			value: 0x20010db8000000000000000000000001n,
		})
		expect(parseIp('fe80::1%en0')).toEqual({
			version: 6,
			value: 0xfe800000000000000000000000000001n,
		})
		// IPv4-mapped IPv6 unwraps cleanly to IPv4 for matching
		expect(parseIp('::ffff:127.0.0.1')).toEqual({ version: 4, value: 0x7f000001n })
		expect(parseIp('::FFFF:10.0.0.5')).toEqual({ version: 4, value: 0x0a000005n })
		expect(parseIp('[::1]')).toEqual({ version: 6, value: 1n })

		expect(parseIp('2001:db8:::1')).toBeNull()
		expect(parseIp('2001:db8::1::2')).toBeNull()
		expect(parseIp('1:2:3:4:5:6:7:8:9')).toBeNull()
		expect(parseIp('gggg::1')).toBeNull()
	})

	test('normalizes single IPs and CIDR blocks', () => {
		expect(normalizeIp(' ::ffff:192.168.1.5 ')).toBe('192.168.1.5')
		expect(normalizeIp('[::1]')).toBe('::1')
		expect(normalizeIp('invalid')).toBeNull()

		expect(normalizeCidr('203.0.113.42')).toBe('203.0.113.42/32')
		expect(normalizeCidr('10.0.0.0/8')).toBe('10.0.0.0/8')
		expect(normalizeCidr('::1')).toBe('::1/128')
		expect(normalizeCidr('2001:db8::/32')).toBe('2001:db8::/32')
		expect(normalizeCidr('::ffff:10.20.30.40')).toBe('10.20.30.40/32')

		expect(parseCidr('10.0.0.0/33')).toBeNull()
		expect(parseCidr('10.0.0.0/-1')).toBeNull()
		expect(parseCidr('2001:db8::/129')).toBeNull()
		expect(parseCidr('10.0.0.0/abc')).toBeNull()
		expect(parseCidr('10.0.0.0/8/16')).toBeNull()
	})

	test('matches IPs against IPv4 and IPv6 CIDRs accurately', () => {
		expect(isIpInCidr('10.12.34.56', '10.0.0.0/8')).toBe(true)
		expect(isIpInCidr('11.0.0.1', '10.0.0.0/8')).toBe(false)
		expect(isIpInCidr('192.168.1.42', '192.168.1.42/32')).toBe(true)
		expect(isIpInCidr('192.168.1.43', '192.168.1.42/32')).toBe(false)
		expect(isIpInCidr('1.2.3.4', '0.0.0.0/0')).toBe(true)
		expect(isIpInCidr('::ffff:10.1.2.3', '10.0.0.0/8')).toBe(true)

		expect(isIpInCidr('2001:db8:abcd::42', '2001:db8::/32')).toBe(true)
		expect(isIpInCidr('2001:db9::1', '2001:db8::/32')).toBe(false)
		expect(isIpInCidr('::1', '::1/128')).toBe(true)
		expect(isIpInCidr('::1', '0.0.0.0/0')).toBe(false)
		expect(isIpInCidr('127.0.0.1', '::/0')).toBe(false)

		expect(isIpInCidrList('192.168.1.10', ['10.0.0.0/8', '192.168.1.0/24'])).toBe(true)
		expect(isIpInCidrList('172.16.0.1', ['10.0.0.0/8', '192.168.1.0/24'])).toBe(false)
	})
})

describe('IP rule access evaluation', () => {
	const makeRule = (overrides: Partial<IpRule>): IpRule => ({
		id: 'rule-1',
		cidr: '10.0.0.0/8',
		label: 'Corp VPN',
		mode: 'allow',
		enabled: true,
		note: '',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	})

	test('explicit deny overrides allow regardless of allowlist enforcement', () => {
		const rules = [
			makeRule({ id: 'allow-net', cidr: '10.0.0.0/8', mode: 'allow' }),
			makeRule({ id: 'deny-bad', cidr: '10.0.0.99/32', mode: 'deny' }),
		]
		const denied = evaluateIpAccess('10.0.0.99', rules, false)
		expect(denied.allowed).toBe(false)
		expect(denied.reason).toBe('denied_by_rule')
		expect(denied.matchedRule?.id).toBe('deny-bad')

		const allowed = evaluateIpAccess('10.0.0.5', rules, true)
		expect(allowed.allowed).toBe(true)
		expect(allowed.reason).toBe('allowed_by_rule')
		expect(allowed.matchedRule?.id).toBe('allow-net')
	})

	test('ignores disabled rules and enforces allowlist only when enabled', () => {
		const rules = [
			makeRule({ id: 'disabled-deny', cidr: '10.0.0.5/32', mode: 'deny', enabled: false }),
			makeRule({ id: 'disabled-allow', cidr: '10.0.0.0/8', mode: 'allow', enabled: false }),
		]
		const openRes = evaluateIpAccess('10.0.0.5', rules, false)
		expect(openRes.allowed).toBe(true)
		expect(openRes.reason).toBe('allowlist_not_enforced')

		const strictRes = evaluateIpAccess('10.0.0.5', rules, true)
		expect(strictRes.allowed).toBe(false)
		expect(strictRes.reason).toBe('not_in_allowlist')
	})

	test('rejects unparseable IPs cleanly', () => {
		const res = evaluateIpAccess('garbage-ip', [], false)
		expect(res.allowed).toBe(false)
		expect(res.reason).toBe('invalid_ip')
	})
})
