import { describe, expect, test } from 'bun:test'

import type { AuditLogEntry, GatewayRoute, ProxyKeyRecord } from '@larky/shared'

import { SlidingWindowRateLimiter } from '../../src/gateway/auth-guard.ts'
import { ManagedIdentityTokenCache } from '../../src/gateway/token-cache.ts'
import {
	classifyInboundHttpKind,
	classifyResponseHttpKind,
	LiveTelemetryTracker,
	percentile,
	wrapResponseStreamForTelemetry,
} from '../../src/telemetry.ts'

const ROUTE_A: GatewayRoute = {
	id: 'mai',
	name: 'MAI Transcribe',
	modelName: 'MAI-Transcribe-2.5',
	prefix: '/mai',
	upstreamHost: 'example.cognitiveservices.azure.com',
	stripPrefix: true,
	auth: { kind: 'entra_mi', scope: 'https://cognitiveservices.azure.com/.default' },
	allowedPathPrefixes: [],
	protocols: ['rest', 'websocket'],
	modelMappings: {},
	allowedModels: [],
	enabled: true,
	description: '',
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
}

const KEY_A: ProxyKeyRecord = {
	id: 'k1',
	name: 'Speedo Desktop',
	owner: 'speedo',
	keyPrefix: 'lky_12345678...',
	keyHash: 'abc',
	allowedRoutes: ['*'],
	allowedModels: [],
	allowedCidrs: [],
	rpmLimit: 60,
	enabled: true,
	expiresAt: null,
	lastUsedAt: '2026-01-01T00:05:00.000Z',
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
}

describe('LiveTelemetryTracker', () => {
	test('classifies inbound and response HTTP kinds and computes percentiles', () => {
		expect(
			classifyInboundHttpKind(new Headers({ 'content-type': 'multipart/form-data; boundary=x' })),
		).toBe('multipart')
		expect(classifyInboundHttpKind(new Headers({ accept: 'text/event-stream' }))).toBe('sse')
		expect(classifyInboundHttpKind(new Headers({ 'content-type': 'application/json' }))).toBe(
			'rest',
		)

		expect(
			classifyResponseHttpKind(
				'rest',
				new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
			),
		).toBe('sse')
		expect(
			classifyResponseHttpKind('multipart', new Headers({ 'content-type': 'application/json' })),
		).toBe('multipart')

		expect(percentile([], 0.95)).toBe(0)
		expect(percentile([10, 20, 30, 40, 100], 0.5)).toBe(30)
		expect(percentile([10, 20, 30, 40, 100], 0.95)).toBe(100)
	})

	test('tracks active connections, frames/bytes, rolling series, routes, and callers', async () => {
		let nowMs = 1_700_000_000_000
		const tracker = new LiveTelemetryTracker({
			windowSeconds: 60,
			bucketSeconds: 10,
			now: () => nowMs,
		})
		const rateLimiter = new SlidingWindowRateLimiter(() => nowMs)
		const tokenCache = new ManagedIdentityTokenCache({
			now: () => nowMs,
			fetcher: async () => ({ token: 'tok', expiresOnTimestamp: nowMs + 600_000 }),
		})
		await tokenCache.getToken('https://cognitiveservices.azure.com/.default')
		rateLimiter.consume(KEY_A.id, 60)

		const auditSeed: AuditLogEntry[] = [
			{
				id: 'a1',
				timestamp: new Date(nowMs - 25_000).toISOString(),
				requestId: 'r1',
				owner: 'speedo',
				routeId: 'mai',
				method: 'POST',
				path: '/mai/transcribe',
				sourceIp: '127.0.0.1',
				statusCode: 200,
				upstreamLatencyMs: 80,
				totalMs: 120,
				isWebSocket: false,
				errorCode: null,
			},
			{
				id: 'a2',
				timestamp: new Date(nowMs - 120_000).toISOString(),
				requestId: 'r-old',
				owner: 'speedo',
				routeId: 'mai',
				method: 'POST',
				path: '/mai/old',
				sourceIp: '127.0.0.1',
				statusCode: 500,
				upstreamLatencyMs: 20,
				totalMs: 40,
				isWebSocket: false,
				errorCode: 'old',
			},
		]
		tracker.hydrateFromAuditLogs(auditSeed)

		tracker.openConnection({
			id: 'c-ws',
			kind: 'websocket',
			state: 'connecting',
			owner: 'speedo',
			routeId: 'mai',
			method: 'GET',
			path: '/mai/realtime',
			sourceIp: '127.0.0.1',
		})
		tracker.updateConnection('c-ws', { state: 'open', upstreamLatencyMs: 42 })
		tracker.recordTraffic('c-ws', { framesIn: 3, bytesIn: 900, framesOut: 2, bytesOut: 400 })

		tracker.openConnection({
			id: 'c-sse',
			kind: 'rest',
			owner: 'mico',
			routeId: 'mai',
			method: 'POST',
			path: '/mai/stream',
			sourceIp: '10.0.0.5',
			bytesIn: 256,
		})
		tracker.updateConnection('c-sse', { kind: 'sse', state: 'streaming', upstreamLatencyMs: 55 })

		tracker.recordImmediateEvent({
			kind: 'rest',
			owner: 'speedo',
			routeId: 'mai',
			statusCode: 429,
			upstreamLatencyMs: 0,
			totalMs: 5,
		})
		tracker.recordImmediateEvent({
			kind: 'rest',
			owner: null,
			routeId: 'deleted-route',
			statusCode: 502,
			upstreamLatencyMs: 0,
			totalMs: 15,
		})

		nowMs += 5_000
		const snap = tracker.getSnapshot({
			routes: [ROUTE_A],
			keys: [KEY_A],
			rateLimiter,
			tokenCache,
			startedAtMs: nowMs - 45_000,
		})

		expect(snap.series).toHaveLength(6)
		expect(snap.summary.activeTotal).toBe(2)
		expect(snap.summary.activeWs).toBe(1)
		expect(snap.summary.activeSse).toBe(1)
		expect(snap.summary.peakActive).toBe(2)
		expect(snap.summary.requestsWindow).toBe(3)
		expect(snap.summary.errorsWindow).toBe(2)
		expect(snap.summary.totalFramesIn).toBe(4)
		expect(snap.summary.totalFramesOut).toBe(2)
		expect(snap.summary.totalBytesIn).toBe(1156)
		expect(snap.summary.totalBytesOut).toBe(400)
		const seriesBytesIn = snap.series.reduce((sum, b) => sum + b.bytesIn, 0)
		const seriesBytesOut = snap.series.reduce((sum, b) => sum + b.bytesOut, 0)
		const seriesFramesIn = snap.series.reduce((sum, b) => sum + b.framesIn, 0)
		const seriesFramesOut = snap.series.reduce((sum, b) => sum + b.framesOut, 0)
		expect(seriesBytesIn).toBe(1156)
		expect(seriesBytesOut).toBe(400)
		expect(seriesFramesIn).toBe(4)
		expect(seriesFramesOut).toBe(2)
		expect(snap.runtime.tokenCacheEntries).toBe(1)
		expect(snap.runtime.uptimeSeconds).toBe(45)
		expect(snap.activeConnections[0]?.durationMs).toBe(5000)

		const maiRoute = snap.routes.find((r) => r.routeId === 'mai')
		expect(maiRoute?.active).toBe(2)
		expect(maiRoute?.requests).toBe(2)
		expect(snap.routes.find((r) => r.routeId === 'deleted-route')?.enabled).toBe(false)

		const speedoCaller = snap.callers.find((c) => c.owner === 'speedo')
		expect(speedoCaller?.active).toBe(1)
		expect(speedoCaller?.rpmLimit).toBe(60)
		expect(speedoCaller?.requestsLastMinute).toBeGreaterThanOrEqual(2)

		tracker.closeConnection('c-ws', { statusCode: 101, upstreamLatencyMs: 42, totalMs: 5000 })
		const afterClose = tracker.getSnapshot({
			routes: [ROUTE_A],
			keys: [KEY_A],
			rateLimiter,
			tokenCache,
			startedAtMs: nowMs - 45_000,
		})
		expect(afterClose.summary.activeTotal).toBe(1)
		expect(afterClose.statuses.find((s) => s.bucket === 'ws')?.count).toBe(1)
		expect(afterClose.statuses.find((s) => s.bucket === '2xx')?.count).toBe(1)
		expect(afterClose.statuses.find((s) => s.bucket === '4xx')?.count).toBe(1)
		expect(afterClose.statuses.find((s) => s.bucket === '5xx')?.count).toBe(1)
	})

	test('aggregates active and completed model telemetry and multi-key owner limits', () => {
		let nowMs = 1_700_000_000_000
		const tracker = new LiveTelemetryTracker({
			windowSeconds: 60,
			bucketSeconds: 10,
			now: () => nowMs,
		})
		const rateLimiter = new SlidingWindowRateLimiter(() => nowMs)
		const tokenCache = new ManagedIdentityTokenCache({ now: () => nowMs })

		const secondKey: ProxyKeyRecord = {
			...KEY_A,
			id: 'k2',
			name: 'Speedo Backup',
			rpmLimit: 30,
			lastUsedAt: '2026-01-02T00:00:00.000Z',
		}

		tracker.openConnection({
			id: 'c-active-model',
			kind: 'sse',
			owner: 'speedo',
			routeId: 'mai',
			requestedModel: 'mai-transcribe-2-streaming',
			method: 'POST',
			path: '/mai/realtime',
			sourceIp: '127.0.0.1',
		})

		tracker.recordImmediateEvent({
			kind: 'rest',
			owner: 'speedo',
			routeId: 'mai',
			requestedModel: 'MAI-Voice-2.1',
			responseModel: 'MAI-Voice-2.1',
			statusCode: 200,
			upstreamLatencyMs: 60,
			totalMs: 75,
		})
		tracker.recordImmediateEvent({
			kind: 'rest',
			owner: 'speedo',
			routeId: 'mai',
			requestedModel: 'MAI-Voice-2.1',
			statusCode: 502,
			upstreamLatencyMs: 15,
			totalMs: 20,
		})

		nowMs += 1_000
		const snap = tracker.getSnapshot({
			routes: [ROUTE_A],
			keys: [KEY_A, secondKey],
			rateLimiter,
			tokenCache,
			startedAtMs: nowMs - 10_000,
		})

		const completedModel = snap.models.find((m) => m.model === 'MAI-Voice-2.1')
		expect(completedModel?.requests).toBe(2)
		expect(completedModel?.errors).toBe(1)
		expect(completedModel?.active).toBe(0)
		expect(completedModel?.avgLatencyMs).toBe(48)

		const activeOnlyModel = snap.models.find((m) => m.model === 'MAI-Transcribe-2-Streaming')
		expect(activeOnlyModel?.active).toBe(1)
		expect(activeOnlyModel?.requests).toBe(0)

		const speedoCaller = snap.callers.find((c) => c.owner === 'speedo')
		expect(speedoCaller?.rpmLimit).toBe(90)
		expect(speedoCaller?.lastUsedAt).toBe('2026-01-02T00:00:00.000Z')
	})

	test('wraps streaming responses without buffering and fires onChunk/onComplete', async () => {
		const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]
		const upstream = new Response(
			new ReadableStream({
				start(controller) {
					for (const chunk of chunks) controller.enqueue(chunk)
					controller.close()
				},
			}),
			{ status: 200, headers: { 'content-type': 'text/event-stream' } },
		)

		let bytesSeen = 0
		let completed = 0
		const wrapped = wrapResponseStreamForTelemetry(upstream, {
			onChunk: (n) => {
				bytesSeen += n
			},
			onComplete: () => {
				completed++
			},
		})
		const buf = new Uint8Array(await wrapped.arrayBuffer())
		expect(buf.byteLength).toBe(5)
		expect(bytesSeen).toBe(5)
		expect(completed).toBe(1)

		let emptyDone = 0
		const emptyWrapped = wrapResponseStreamForTelemetry(new Response(null, { status: 204 }), {
			onChunk: () => {},
			onComplete: () => {
				emptyDone++
			},
		})
		expect(emptyWrapped.status).toBe(204)
		expect(emptyDone).toBe(1)
	})

	test('notifies coalesced subscribers and cleans up on unsubscribe/closeAll', async () => {
		const tracker = new LiveTelemetryTracker()
		let count = 0
		const unsub = tracker.subscribe(() => {
			count++
		})
		expect(tracker.getSubscriberCount()).toBe(1)
		tracker.recordImmediateEvent({
			kind: 'rest',
			owner: 'a',
			routeId: 'r',
			statusCode: 200,
			upstreamLatencyMs: 10,
			totalMs: 12,
		})
		await Bun.sleep(250)
		expect(count).toBe(1)
		unsub()
		expect(tracker.getSubscriberCount()).toBe(0)
		tracker.closeAllSubscribers()
	})
})
