import { describe, expect, test } from 'bun:test'

import type { AdminLiveTelemetryResponse } from '@larky/shared'

import {
	computeBandwidthChartGeometry,
	computeCallerQuota,
	computeDonutSegments,
	computeModelWorkload,
	computeRouteWorkload,
	computeStatusDistribution,
	computeTimelineChartGeometry,
	computeTopologyModel,
	filterActiveConnections,
	formatBucketClock,
	formatBytes,
	formatDurationMs,
	formatResolvedModel,
	protocolLabel,
} from '../../src/viewmodels/live.state.ts'

describe('live traffic ViewModel', () => {
	test('formats bytes, durations, clocks, and protocol badges cleanly', () => {
		expect(formatBytes(0)).toBe('0 B')
		expect(formatBytes(512)).toBe('512 B')
		expect(formatBytes(2048)).toBe('2.0 KB')
		expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
		expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB')

		expect(formatDurationMs(-5)).toBe('0 ms')
		expect(formatDurationMs(420)).toBe('420 ms')
		expect(formatDurationMs(2450)).toBe('2.5 s')
		expect(formatDurationMs(125_000)).toBe('2m 05s')
		expect(formatDurationMs(3_720_000)).toBe('1h 02m')

		expect(formatBucketClock('invalid')).toBe('--:--')
		expect(formatBucketClock('2026-01-01T12:34:56.000Z')).toMatch(/^\d{2}:\d{2}:\d{2}$/)

		expect(protocolLabel('websocket')).toBe('WS')
		expect(protocolLabel('sse')).toBe('SSE')
		expect(protocolLabel('multipart')).toBe('MULTI')
		expect(protocolLabel('rest')).toBe('REST')

		expect(formatResolvedModel('MAI-Transcribe-2.5', 'MAI-Transcribe-2.5')).toBe(
			'MAI-Transcribe-2.5',
		)
		expect(formatResolvedModel('gpt-4o', 'gpt-4o-2024-11-20')).toBe('gpt-4o → gpt-4o-2024-11-20')
		expect(formatResolvedModel(null, 'MAI-Transcribe-2-Streaming')).toBe(
			'MAI-Transcribe-2-Streaming',
		)
		expect(formatResolvedModel(null, null)).toBeNull()
	})

	test('filters active connections by protocol category', () => {
		const conns: AdminLiveTelemetryResponse['activeConnections'] = [
			{
				id: '1',
				kind: 'websocket',
				state: 'open',
				owner: 'speedo',
				routeId: 'mai',
				method: 'GET',
				path: '/mai/rt',
				sourceIp: '127.0.0.1',
				startedAt: '2026-01-01T00:00:00.000Z',
				durationMs: 1200,
				upstreamLatencyMs: 30,
				framesIn: 5,
				framesOut: 4,
				bytesIn: 500,
				bytesOut: 400,
			},
			{
				id: '2',
				kind: 'sse',
				state: 'streaming',
				owner: 'roso',
				routeId: 'openai',
				method: 'POST',
				path: '/openai/chat',
				sourceIp: '127.0.0.1',
				startedAt: '2026-01-01T00:00:01.000Z',
				durationMs: 400,
				upstreamLatencyMs: 60,
				framesIn: 1,
				framesOut: 8,
				bytesIn: 120,
				bytesOut: 2048,
			},
		]

		expect(filterActiveConnections(conns, 'all')).toHaveLength(2)
		expect(filterActiveConnections(conns, 'websocket').map((c) => c.id)).toEqual(['1'])
		expect(filterActiveConnections(conns, 'http').map((c) => c.id)).toEqual(['2'])
	})

	test('computes timeline geometry, donut segments, status distribution, workloads, and topology', () => {
		const series = [
			{
				timestamp: '2026-01-01T00:00:00.000Z',
				requests: 6,
				errors: 1,
				wsSessions: 2,
				avgLatencyMs: 90,
				p95LatencyMs: 180,
				peakActive: 2,
				bytesIn: 2400,
				bytesOut: 8200,
				framesIn: 6,
				framesOut: 14,
			},
			{
				timestamp: '2026-01-01T00:00:10.000Z',
				requests: 12,
				errors: 0,
				wsSessions: 1,
				avgLatencyMs: 65,
				p95LatencyMs: 120,
				peakActive: 3,
				bytesIn: 5120,
				bytesOut: 16400,
				framesIn: 12,
				framesOut: 28,
			},
		]

		const geom = computeTimelineChartGeometry(series, 600, 200)
		expect(geom.maxRequests).toBe(12)
		expect(geom.maxLatencyMs).toBe(200)
		expect(geom.bars).toHaveLength(2)
		expect(geom.latencyLinePath.startsWith('M ')).toBe(true)
		expect(geom.latencyAreaPath.endsWith('Z')).toBe(true)
		expect(geom.xLabels.length).toBeGreaterThanOrEqual(2)

		const inGeom = computeBandwidthChartGeometry(series, 'inbound', 600, 200)
		expect(inGeom.maxBytes).toBe(8192)
		expect(inGeom.maxFrames).toBe(12)
		expect(inGeom.bars[1]?.bytes).toBe(5120)
		expect(inGeom.bars[1]?.frames).toBe(12)
		expect(inGeom.framesLinePath.startsWith('M ')).toBe(true)

		const outGeom = computeBandwidthChartGeometry(series, 'outbound', 600, 200)
		expect(outGeom.maxBytes).toBe(32768)
		expect(outGeom.maxFrames).toBe(28)
		expect(outGeom.bars[0]?.bytes).toBe(8200)
		expect(outGeom.bars[1]?.frames).toBe(28)

		const donut = computeDonutSegments([
			{ id: 'rest', label: 'REST', value: 15, active: 0, color: 'c1' },
			{ id: 'ws', label: 'WS', value: 5, active: 1, color: 'c2' },
		])
		expect(donut.total).toBe(20)
		expect(donut.segments[0]?.percent).toBe(75)
		expect(donut.segments[1]?.percent).toBe(25)

		const emptyDonut = computeDonutSegments([
			{ id: 'rest', label: 'REST', value: 0, active: 0, color: 'c1' },
		])
		expect(emptyDonut.total).toBe(0)
		expect(emptyDonut.segments[0]?.percent).toBe(0)

		const statuses = computeStatusDistribution([
			{ bucket: '2xx', count: 8 },
			{ bucket: 'ws', count: 1 },
			{ bucket: '4xx', count: 1 },
			{ bucket: '5xx', count: 0 },
		])
		expect(statuses.total).toBe(10)
		expect(statuses.items[0]?.percent).toBe(80)

		const routes = computeRouteWorkload([
			{
				routeId: 'mai',
				name: 'MAI',
				prefix: '/mai',
				enabled: true,
				active: 1,
				requests: 10,
				errors: 3,
				avgLatencyMs: 120,
			},
			{
				routeId: 'oai',
				name: 'OpenAI',
				prefix: '/openai',
				enabled: true,
				active: 0,
				requests: 5,
				errors: 0,
				avgLatencyMs: 80,
			},
		])
		expect(routes[0]?.sharePercent).toBe(100)
		expect(routes[0]?.meterTone).toBe('danger')
		expect(routes[1]?.sharePercent).toBe(50)
		expect(routes[1]?.meterTone).toBe('default')

		const callers = computeCallerQuota([
			{
				owner: 'speedo',
				keyName: 'Speedo',
				active: 1,
				requestsLastMinute: 30,
				requestsWindow: 50,
				errorsWindow: 0,
				rpmLimit: 60,
				lastUsedAt: null,
			},
			{
				owner: 'mico',
				keyName: 'Mico',
				active: 0,
				requestsLastMinute: 15,
				requestsWindow: 20,
				errorsWindow: 0,
				rpmLimit: null,
				lastUsedAt: null,
			},
		])
		expect(callers[0]?.utilizationPercent).toBe(50)
		expect(callers[0]?.meterTone).toBe('auto')
		expect(callers[0]?.quotaLabel).toBe('30 / 60 RPM')
		expect(callers[1]?.quotaLabel).toBe('15 req/m')

		const snapshot: AdminLiveTelemetryResponse = {
			generatedAt: '2026-01-01T00:00:10.000Z',
			windowSeconds: 300,
			bucketSeconds: 10,
			summary: {
				activeTotal: 1,
				activeRest: 0,
				activeSse: 0,
				activeMultipart: 0,
				activeWs: 1,
				peakActive: 2,
				requestsPerMinute: 18,
				requestsWindow: 18,
				errorsWindow: 1,
				successRate: 94.4,
				avgLatencyMs: 80,
				p50LatencyMs: 70,
				p95LatencyMs: 180,
				totalFramesIn: 10,
				totalFramesOut: 12,
				totalBytesIn: 1024,
				totalBytesOut: 2048,
			},
			runtime: {
				uptimeSeconds: 120,
				rssMb: 64.5,
				heapUsedMb: 28.2,
				tokenCacheEntries: 1,
				sseSubscribers: 1,
			},
			activeConnections: [
				{
					id: 'c1',
					kind: 'websocket',
					state: 'open',
					owner: 'speedo',
					routeId: 'mai',
					method: 'GET',
					path: '/mai/rt',
					sourceIp: '127.0.0.1',
					startedAt: '2026-01-01T00:00:05.000Z',
					durationMs: 5000,
					upstreamLatencyMs: 35,
					framesIn: 10,
					framesOut: 12,
					bytesIn: 1024,
					bytesOut: 2048,
				},
			],
			series,
			protocols: [
				{ protocol: 'rest', requests: 15, active: 0 },
				{ protocol: 'sse', requests: 0, active: 0 },
				{ protocol: 'multipart', requests: 0, active: 0 },
				{ protocol: 'websocket', requests: 3, active: 1 },
			],
			statuses: [
				{ bucket: '2xx', count: 14 },
				{ bucket: 'ws', count: 3 },
				{ bucket: '4xx', count: 1 },
				{ bucket: '5xx', count: 0 },
			],
			routes: routes.map(({ sharePercent: _s, errorRatePercent: _e, meterTone: _m, ...r }) => r),
			models: [
				{
					model: 'MAI-Transcribe-2-Streaming',
					routeId: 'mai',
					active: 1,
					requests: 12,
					errors: 0,
					avgLatencyMs: 35,
				},
				{
					model: 'MAI-Transcribe-2.5',
					routeId: 'mai',
					active: 0,
					requests: 6,
					errors: 1,
					avgLatencyMs: 210,
				},
			],
			callers: callers.map(({ utilizationPercent: _u, meterTone: _m, quotaLabel: _q, ...c }) => c),
		}

		const modelRows = computeModelWorkload(snapshot.models)
		expect(modelRows[0]?.sharePercent).toBe(100)
		expect(modelRows[0]?.meterTone).toBe('default')
		expect(modelRows[1]?.sharePercent).toBe(50)
		expect(modelRows[1]?.meterTone).toBe('warning')

		const firstConn = snapshot.activeConnections[0]
		if (!firstConn) throw new Error('Expected active connection')
		const topo = computeTopologyModel({
			...snapshot,
			activeConnections: [
				{
					...firstConn,
					requestedModel: 'MAI-Transcribe-2-Streaming',
					responseModel: 'MAI-Transcribe-2-Streaming',
				},
			],
		})
		expect(topo.callers).toHaveLength(2)
		expect(topo.targetKind).toBe('models')
		expect(topo.routes.map((r) => r.label)).toEqual([
			'MAI-Transcribe-2-Streaming',
			'MAI-Transcribe-2.5',
		])
		expect(topo.activeLinks).toEqual([
			{ owner: 'speedo', targetId: 'MAI-Transcribe-2-Streaming', count: 1, hasWs: true },
		])
	})
})
