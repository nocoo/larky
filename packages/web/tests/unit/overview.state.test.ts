import { describe, expect, test } from 'bun:test'
import type { AdminOverviewResponse } from '@larky/shared'
import {
	buildOverviewMetrics,
	computeErrorRatePct,
	formatUptime,
} from '../../src/viewmodels/overview.state.ts'

describe('overview ViewModel', () => {
	test('formats uptime durations cleanly', () => {
		expect(formatUptime(45)).toBe('45s')
		expect(formatUptime(125)).toBe('2m 5s')
		expect(formatUptime(3665)).toBe('1h 1m')
		expect(formatUptime(90061)).toBe('1d 1h')
	})

	test('computes error rate percentage safely when zero requests', () => {
		expect(computeErrorRatePct(0, 0)).toBe('0.0%')
		expect(computeErrorRatePct(200, 3)).toBe('1.5%')
	})

	test('derives KPI metrics from overview response', () => {
		const overview: AdminOverviewResponse = {
			version: '0.2.1',
			uptimeSeconds: 3720,
			clientIp: '127.0.0.1',
			settings: {
				enforceIpAllowlist: true,
				trustProxyHeaders: true,
				auditLogRetention: 1000,
			},
			counts: {
				routesTotal: 4,
				routesEnabled: 3,
				keysTotal: 5,
				keysEnabled: 4,
				ipRulesTotal: 3,
				ipAllowEnabled: 2,
				ipDenyEnabled: 1,
				requests24h: 120,
				errors24h: 6,
				wsSessions24h: 8,
				avgLatencyMs: 14,
			},
			envSecretStatus: {},
			recentLogs: [],
		}

		const metrics = buildOverviewMetrics(overview)
		expect(metrics).toHaveLength(4)
		expect(metrics[0]?.value).toBe('3 / 4')
		expect(metrics[1]?.value).toBe('4 / 5')
		expect(metrics[2]?.value).toBe('2 allow · 1 deny')
		expect(metrics[3]?.value).toBe('120')
		expect(metrics[3]?.subtitle).toContain('5.0% errors')
	})
})
