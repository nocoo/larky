import {
	type ActiveConnectionKind,
	type ActiveConnectionSnapshot,
	type ActiveConnectionState,
	type AdminLiveTelemetryResponse,
	type AuditLogEntry,
	type CallerTrafficStat,
	formatModelDisplayName,
	type GatewayRoute,
	type ModelTrafficStat,
	type ProtocolTrafficStat,
	type ProxyKeyRecord,
	type RouteTrafficStat,
	type StatusTrafficStat,
	type TelemetryTimeBucket,
} from '@larky/shared'

import type { SlidingWindowRateLimiter } from './gateway/auth-guard.ts'
import { createChunkModelSniffer } from './gateway/model-inspector.ts'
import type { ManagedIdentityTokenCache } from './gateway/token-cache.ts'

const MAX_RETAINED_EVENTS = 5000
const NOTIFY_COALESCE_MS = 200

interface InternalActiveConnection {
	id: string
	kind: ActiveConnectionKind
	state: ActiveConnectionState
	owner: string
	routeId: string
	requestedModel: string | null
	responseModel: string | null
	method: string
	path: string
	sourceIp: string
	startedAtMs: number
	upstreamLatencyMs: number
	framesIn: number
	framesOut: number
	bytesIn: number
	bytesOut: number
}

interface CompletedTelemetryEvent {
	timestampMs: number
	kind: ActiveConnectionKind
	owner: string | null
	routeId: string | null
	requestedModel: string | null
	responseModel: string | null
	statusCode: number
	upstreamLatencyMs: number
	totalMs: number
	isWebSocket: boolean
}

export interface LiveTelemetryOptions {
	windowSeconds?: number
	bucketSeconds?: number
	now?: () => number
}

export interface TelemetrySnapshotDeps {
	routes: readonly GatewayRoute[]
	keys: readonly ProxyKeyRecord[]
	rateLimiter: SlidingWindowRateLimiter
	tokenCache: ManagedIdentityTokenCache
	startedAtMs: number
}

export function classifyInboundHttpKind(headers: Headers): ActiveConnectionKind {
	const contentType = headers.get('content-type')?.toLowerCase() ?? ''
	if (contentType.startsWith('multipart/')) return 'multipart'
	const accept = headers.get('accept')?.toLowerCase() ?? ''
	if (accept.includes('text/event-stream')) return 'sse'
	return 'rest'
}

export function classifyResponseHttpKind(
	initialKind: ActiveConnectionKind,
	responseHeaders: Headers,
): ActiveConnectionKind {
	const contentType = responseHeaders.get('content-type')?.toLowerCase() ?? ''
	if (contentType.startsWith('text/event-stream')) return 'sse'
	return initialKind
}

export function percentile(sortedValues: readonly number[], ratio: number): number {
	if (sortedValues.length === 0) return 0
	const idx = Math.min(
		sortedValues.length - 1,
		Math.max(0, Math.ceil(sortedValues.length * ratio) - 1),
	)
	return Math.round(sortedValues[idx] ?? 0)
}

export function wrapResponseStreamForTelemetry(
	response: Response,
	hooks: {
		onChunk: (byteLength: number) => void
		onComplete: () => void
		onResponseModel?: (model: string) => void
	},
): Response {
	if (!response.body) {
		hooks.onComplete()
		return response
	}

	const sniffer = hooks.onResponseModel
		? createChunkModelSniffer(response.headers.get('content-type') ?? '', hooks.onResponseModel)
		: null

	const reader = response.body.getReader()
	let finished = false
	const finishOnce = () => {
		if (finished) return
		finished = true
		hooks.onComplete()
	}

	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read()
				if (done) {
					finishOnce()
					controller.close()
					return
				}
				if (value) {
					sniffer?.(value)
					hooks.onChunk(value.byteLength)
					controller.enqueue(value)
				}
			} catch (err) {
				finishOnce()
				controller.error(err)
			}
		},
		cancel(reason) {
			finishOnce()
			return reader.cancel(reason).catch(() => {})
		},
	})

	return new Response(stream, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	})
}

export class LiveTelemetryTracker {
	private readonly windowSeconds: number
	private readonly bucketSeconds: number
	private readonly now: () => number
	private readonly active = new Map<string, InternalActiveConnection>()
	private readonly events: CompletedTelemetryEvent[] = []
	private readonly bucketPeakActive = new Map<number, number>()
	private readonly bucketTraffic = new Map<
		number,
		{ bytesIn: number; bytesOut: number; framesIn: number; framesOut: number }
	>()
	private readonly subscribers = new Set<() => void>()
	private notifyTimer: ReturnType<typeof setTimeout> | null = null
	private totalFramesIn = 0
	private totalFramesOut = 0
	private totalBytesIn = 0
	private totalBytesOut = 0

	constructor(options?: LiveTelemetryOptions) {
		this.windowSeconds = options?.windowSeconds ?? 300
		this.bucketSeconds = options?.bucketSeconds ?? 10
		this.now = options?.now ?? Date.now
	}

	private bucketStartMs(tsMs: number): number {
		const stepMs = this.bucketSeconds * 1000
		return Math.floor(tsMs / stepMs) * stepMs
	}

	private prune(nowMs: number): void {
		const cutoff = nowMs - this.windowSeconds * 1000
		while (this.events.length > 0 && (this.events[0]?.timestampMs ?? 0) < cutoff) {
			this.events.shift()
		}
		if (this.events.length > MAX_RETAINED_EVENTS) {
			this.events.splice(0, this.events.length - MAX_RETAINED_EVENTS)
		}
		const oldestBucket = this.bucketStartMs(cutoff)
		for (const bucketTs of this.bucketPeakActive.keys()) {
			if (bucketTs < oldestBucket) {
				this.bucketPeakActive.delete(bucketTs)
			}
		}
		for (const bucketTs of this.bucketTraffic.keys()) {
			if (bucketTs < oldestBucket) {
				this.bucketTraffic.delete(bucketTs)
			}
		}
	}

	private addBucketTraffic(
		nowMs: number,
		delta: { bytesIn: number; bytesOut: number; framesIn: number; framesOut: number },
	): void {
		if (
			delta.bytesIn === 0 &&
			delta.bytesOut === 0 &&
			delta.framesIn === 0 &&
			delta.framesOut === 0
		) {
			return
		}
		const bucketTs = this.bucketStartMs(nowMs)
		const prev = this.bucketTraffic.get(bucketTs) ?? {
			bytesIn: 0,
			bytesOut: 0,
			framesIn: 0,
			framesOut: 0,
		}
		prev.bytesIn += delta.bytesIn
		prev.bytesOut += delta.bytesOut
		prev.framesIn += delta.framesIn
		prev.framesOut += delta.framesOut
		this.bucketTraffic.set(bucketTs, prev)
	}

	private recordActiveWatermark(nowMs: number): void {
		const bucketTs = this.bucketStartMs(nowMs)
		const current = this.active.size
		const prev = this.bucketPeakActive.get(bucketTs) ?? 0
		if (current > prev) {
			this.bucketPeakActive.set(bucketTs, current)
		}
	}

	private scheduleNotify(): void {
		if (this.subscribers.size === 0 || this.notifyTimer !== null) return
		this.notifyTimer = setTimeout(() => {
			this.notifyTimer = null
			for (const listener of this.subscribers) {
				listener()
			}
		}, NOTIFY_COALESCE_MS)
	}

	hydrateFromAuditLogs(logs: readonly AuditLogEntry[]): void {
		const nowMs = this.now()
		const cutoff = nowMs - this.windowSeconds * 1000
		const hydrated: CompletedTelemetryEvent[] = []
		for (const log of logs) {
			const tsMs = Date.parse(log.timestamp)
			if (!Number.isFinite(tsMs) || tsMs < cutoff || tsMs > nowMs) continue
			hydrated.push({
				timestampMs: tsMs,
				kind: log.isWebSocket ? 'websocket' : 'rest',
				owner: log.owner,
				routeId: log.routeId,
				requestedModel: log.requestedModel ?? null,
				responseModel: log.responseModel ?? null,
				statusCode: log.statusCode,
				upstreamLatencyMs: log.upstreamLatencyMs,
				totalMs: log.totalMs,
				isWebSocket: log.isWebSocket,
			})
		}
		hydrated.sort((a, b) => a.timestampMs - b.timestampMs)
		this.events.push(...hydrated)
		this.prune(nowMs)
	}

	openConnection(input: {
		id: string
		kind: ActiveConnectionKind
		owner: string
		routeId: string
		requestedModel?: string | null
		responseModel?: string | null
		method: string
		path: string
		sourceIp: string
		state?: ActiveConnectionState
		bytesIn?: number
	}): void {
		const nowMs = this.now()
		const bytesIn = Math.max(0, input.bytesIn ?? 0)
		this.active.set(input.id, {
			id: input.id,
			kind: input.kind,
			state: input.state ?? 'connecting',
			owner: input.owner,
			routeId: input.routeId,
			requestedModel: input.requestedModel ?? null,
			responseModel: input.responseModel ?? null,
			method: input.method,
			path: input.path,
			sourceIp: input.sourceIp,
			startedAtMs: nowMs,
			upstreamLatencyMs: 0,
			framesIn: bytesIn > 0 ? 1 : 0,
			framesOut: 0,
			bytesIn,
			bytesOut: 0,
		})
		if (bytesIn > 0) {
			this.totalFramesIn += 1
			this.totalBytesIn += bytesIn
			this.addBucketTraffic(nowMs, { bytesIn, bytesOut: 0, framesIn: 1, framesOut: 0 })
		}
		this.recordActiveWatermark(nowMs)
		this.scheduleNotify()
	}

	updateConnection(
		id: string,
		patch: {
			kind?: ActiveConnectionKind
			state?: ActiveConnectionState
			upstreamLatencyMs?: number
			requestedModel?: string | null
			responseModel?: string | null
		},
	): void {
		const conn = this.active.get(id)
		if (!conn) return
		if (patch.kind !== undefined) conn.kind = patch.kind
		if (patch.state !== undefined) conn.state = patch.state
		if (patch.upstreamLatencyMs !== undefined) {
			conn.upstreamLatencyMs = Math.max(0, Math.round(patch.upstreamLatencyMs))
		}
		if (patch.requestedModel) conn.requestedModel = patch.requestedModel
		if (patch.responseModel) conn.responseModel = patch.responseModel
		this.scheduleNotify()
	}

	recordTraffic(
		id: string,
		delta: {
			framesIn?: number
			framesOut?: number
			bytesIn?: number
			bytesOut?: number
		},
	): void {
		const framesIn = Math.max(0, delta.framesIn ?? 0)
		const framesOut = Math.max(0, delta.framesOut ?? 0)
		const bytesIn = Math.max(0, delta.bytesIn ?? 0)
		const bytesOut = Math.max(0, delta.bytesOut ?? 0)

		this.totalFramesIn += framesIn
		this.totalFramesOut += framesOut
		this.totalBytesIn += bytesIn
		this.totalBytesOut += bytesOut
		this.addBucketTraffic(this.now(), { bytesIn, bytesOut, framesIn, framesOut })

		const conn = this.active.get(id)
		if (conn) {
			conn.framesIn += framesIn
			conn.framesOut += framesOut
			conn.bytesIn += bytesIn
			conn.bytesOut += bytesOut
			this.scheduleNotify()
		}
	}

	closeConnection(
		id: string,
		outcome: {
			statusCode: number
			upstreamLatencyMs?: number
			totalMs?: number
			requestedModel?: string | null
			responseModel?: string | null
		},
	): void {
		const conn = this.active.get(id)
		if (!conn) return
		this.active.delete(id)
		const nowMs = this.now()
		const totalMs = Math.max(0, Math.round(outcome.totalMs ?? nowMs - conn.startedAtMs))
		const upstreamLatencyMs = Math.max(
			0,
			Math.round(outcome.upstreamLatencyMs ?? conn.upstreamLatencyMs),
		)

		this.events.push({
			timestampMs: nowMs,
			kind: conn.kind,
			owner: conn.owner,
			routeId: conn.routeId,
			requestedModel: outcome.requestedModel ?? conn.requestedModel,
			responseModel: outcome.responseModel ?? conn.responseModel,
			statusCode: outcome.statusCode,
			upstreamLatencyMs,
			totalMs,
			isWebSocket: conn.kind === 'websocket',
		})
		this.prune(nowMs)
		this.scheduleNotify()
	}

	recordImmediateEvent(event: {
		kind: ActiveConnectionKind
		owner: string | null
		routeId: string | null
		requestedModel?: string | null
		responseModel?: string | null
		statusCode: number
		upstreamLatencyMs: number
		totalMs: number
	}): void {
		const nowMs = this.now()
		this.events.push({
			timestampMs: nowMs,
			kind: event.kind,
			owner: event.owner,
			routeId: event.routeId,
			requestedModel: event.requestedModel ?? null,
			responseModel: event.responseModel ?? null,
			statusCode: event.statusCode,
			upstreamLatencyMs: Math.max(0, Math.round(event.upstreamLatencyMs)),
			totalMs: Math.max(0, Math.round(event.totalMs)),
			isWebSocket: event.kind === 'websocket',
		})
		this.prune(nowMs)
		this.scheduleNotify()
	}

	subscribe(listener: () => void): () => void {
		this.subscribers.add(listener)
		return () => {
			this.subscribers.delete(listener)
		}
	}

	closeAllSubscribers(): void {
		if (this.notifyTimer !== null) {
			clearTimeout(this.notifyTimer)
			this.notifyTimer = null
		}
		this.subscribers.clear()
	}

	getSubscriberCount(): number {
		return this.subscribers.size
	}

	getSnapshot(deps: TelemetrySnapshotDeps): AdminLiveTelemetryResponse {
		const nowMs = this.now()
		this.prune(nowMs)
		this.recordActiveWatermark(nowMs)

		const activeList: ActiveConnectionSnapshot[] = []
		let activeRest = 0
		let activeSse = 0
		let activeMultipart = 0
		let activeWs = 0
		const activeByRoute = new Map<string, number>()
		const activeByOwner = new Map<string, number>()
		const activeByModel = new Map<string, { count: number; routeId: string | null }>()

		for (const conn of this.active.values()) {
			if (conn.kind === 'rest') activeRest++
			else if (conn.kind === 'sse') activeSse++
			else if (conn.kind === 'multipart') activeMultipart++
			else if (conn.kind === 'websocket') activeWs++

			activeByRoute.set(conn.routeId, (activeByRoute.get(conn.routeId) ?? 0) + 1)
			activeByOwner.set(conn.owner, (activeByOwner.get(conn.owner) ?? 0) + 1)
			const rawModel = conn.responseModel || conn.requestedModel
			const resolvedModel = rawModel ? formatModelDisplayName(rawModel) : null
			if (resolvedModel) {
				const prev = activeByModel.get(resolvedModel) ?? { count: 0, routeId: conn.routeId }
				prev.count++
				activeByModel.set(resolvedModel, prev)
			}

			activeList.push({
				id: conn.id,
				kind: conn.kind,
				state: conn.state,
				owner: conn.owner,
				routeId: conn.routeId,
				requestedModel: conn.requestedModel,
				responseModel: conn.responseModel,
				method: conn.method,
				path: conn.path,
				sourceIp: conn.sourceIp,
				startedAt: new Date(conn.startedAtMs).toISOString(),
				durationMs: Math.max(0, Math.round(nowMs - conn.startedAtMs)),
				upstreamLatencyMs: conn.upstreamLatencyMs,
				framesIn: conn.framesIn,
				framesOut: conn.framesOut,
				bytesIn: conn.bytesIn,
				bytesOut: conn.bytesOut,
			})
		}
		activeList.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))

		const bucketCount = Math.max(1, Math.floor(this.windowSeconds / this.bucketSeconds))
		const stepMs = this.bucketSeconds * 1000
		const currentBucketMs = this.bucketStartMs(nowMs)
		const firstBucketMs = currentBucketMs - (bucketCount - 1) * stepMs

		const bucketData = Array.from({ length: bucketCount }, (_, idx) => {
			const tsMs = firstBucketMs + idx * stepMs
			const io = this.bucketTraffic.get(tsMs)
			return {
				tsMs,
				requests: 0,
				errors: 0,
				wsSessions: 0,
				latencies: [] as number[],
				peakActive: this.bucketPeakActive.get(tsMs) ?? 0,
				bytesIn: io?.bytesIn ?? 0,
				bytesOut: io?.bytesOut ?? 0,
				framesIn: io?.framesIn ?? 0,
				framesOut: io?.framesOut ?? 0,
			}
		})

		const protocolCounts: Record<ActiveConnectionKind, number> = {
			rest: 0,
			sse: 0,
			multipart: 0,
			websocket: 0,
		}
		const statusCounts: Record<'2xx' | '4xx' | '5xx' | 'ws', number> = {
			'2xx': 0,
			'4xx': 0,
			'5xx': 0,
			ws: 0,
		}
		const routeAgg = new Map<string, { requests: number; errors: number; latencySum: number }>()
		const modelAgg = new Map<
			string,
			{ routeId: string | null; requests: number; errors: number; latencySum: number }
		>()
		const ownerAgg = new Map<
			string,
			{ requestsWindow: number; errorsWindow: number; lastMin: number }
		>()
		const allLatencies: number[] = []

		const oneMinuteCutoff = nowMs - 60_000
		let requestsLastMinute = 0
		let errorsWindow = 0
		let totalLatencySum = 0

		for (const ev of this.events) {
			protocolCounts[ev.kind]++
			const isError = ev.statusCode >= 400
			if (isError) errorsWindow++

			if (ev.isWebSocket && ev.statusCode === 101) {
				statusCounts.ws++
			} else if (ev.statusCode >= 500) {
				statusCounts['5xx']++
			} else if (ev.statusCode >= 400) {
				statusCounts['4xx']++
			} else {
				statusCounts['2xx']++
			}

			const latencyMetric = ev.isWebSocket ? ev.upstreamLatencyMs : ev.totalMs
			allLatencies.push(latencyMetric)
			totalLatencySum += latencyMetric

			if (ev.timestampMs >= oneMinuteCutoff) {
				requestsLastMinute++
			}

			const bucketIdx = Math.floor((ev.timestampMs - firstBucketMs) / stepMs)
			if (bucketIdx >= 0 && bucketIdx < bucketData.length) {
				const bucket = bucketData[bucketIdx]
				if (bucket) {
					bucket.requests++
					if (isError) bucket.errors++
					if (ev.isWebSocket) bucket.wsSessions++
					bucket.latencies.push(latencyMetric)
				}
			}

			if (ev.routeId) {
				const prev = routeAgg.get(ev.routeId) ?? { requests: 0, errors: 0, latencySum: 0 }
				prev.requests++
				if (isError) prev.errors++
				prev.latencySum += latencyMetric
				routeAgg.set(ev.routeId, prev)
			}

			const rawModel = ev.responseModel || ev.requestedModel
			const resolvedModel = rawModel ? formatModelDisplayName(rawModel) : null
			if (resolvedModel) {
				const prev = modelAgg.get(resolvedModel) ?? {
					routeId: ev.routeId,
					requests: 0,
					errors: 0,
					latencySum: 0,
				}
				prev.requests++
				if (isError) prev.errors++
				prev.latencySum += latencyMetric
				if (!prev.routeId && ev.routeId) prev.routeId = ev.routeId
				modelAgg.set(resolvedModel, prev)
			}

			if (ev.owner) {
				const prev = ownerAgg.get(ev.owner) ?? { requestsWindow: 0, errorsWindow: 0, lastMin: 0 }
				prev.requestsWindow++
				if (isError) prev.errorsWindow++
				if (ev.timestampMs >= oneMinuteCutoff) prev.lastMin++
				ownerAgg.set(ev.owner, prev)
			}
		}

		// Include currently open connections started within the last minute in live RPM
		for (const conn of this.active.values()) {
			if (conn.startedAtMs >= oneMinuteCutoff) {
				requestsLastMinute++
				const prev = ownerAgg.get(conn.owner) ?? { requestsWindow: 0, errorsWindow: 0, lastMin: 0 }
				prev.lastMin++
				ownerAgg.set(conn.owner, prev)
			}
		}

		allLatencies.sort((a, b) => a - b)
		const requestsWindow = this.events.length
		const successRate =
			requestsWindow === 0
				? 100
				: Math.round(((requestsWindow - errorsWindow) / requestsWindow) * 1000) / 10

		let peakActive = activeList.length
		const series: TelemetryTimeBucket[] = bucketData.map((b) => {
			if (b.peakActive > peakActive) peakActive = b.peakActive
			b.latencies.sort((x, y) => x - y)
			const avgLatencyMs =
				b.latencies.length === 0
					? 0
					: Math.round(b.latencies.reduce((acc, v) => acc + v, 0) / b.latencies.length)
			return {
				timestamp: new Date(b.tsMs).toISOString(),
				requests: b.requests,
				errors: b.errors,
				wsSessions: b.wsSessions,
				avgLatencyMs,
				p95LatencyMs: percentile(b.latencies, 0.95),
				peakActive: b.peakActive,
				bytesIn: b.bytesIn,
				bytesOut: b.bytesOut,
				framesIn: b.framesIn,
				framesOut: b.framesOut,
			}
		})

		const protocols: ProtocolTrafficStat[] = [
			{ protocol: 'rest', requests: protocolCounts.rest, active: activeRest },
			{ protocol: 'sse', requests: protocolCounts.sse, active: activeSse },
			{ protocol: 'multipart', requests: protocolCounts.multipart, active: activeMultipart },
			{ protocol: 'websocket', requests: protocolCounts.websocket, active: activeWs },
		]

		const statuses: StatusTrafficStat[] = [
			{ bucket: '2xx', count: statusCounts['2xx'] },
			{ bucket: 'ws', count: statusCounts.ws },
			{ bucket: '4xx', count: statusCounts['4xx'] },
			{ bucket: '5xx', count: statusCounts['5xx'] },
		]

		const seenRoutes = new Set<string>()
		const routeStats: RouteTrafficStat[] = []
		for (const route of deps.routes) {
			seenRoutes.add(route.id)
			const agg = routeAgg.get(route.id)
			const reqCount = agg?.requests ?? 0
			routeStats.push({
				routeId: route.id,
				name: route.name,
				prefix: route.prefix,
				enabled: route.enabled,
				active: activeByRoute.get(route.id) ?? 0,
				requests: reqCount,
				errors: agg?.errors ?? 0,
				avgLatencyMs: reqCount > 0 ? Math.round((agg?.latencySum ?? 0) / reqCount) : 0,
			})
		}
		for (const [routeId, agg] of routeAgg.entries()) {
			if (seenRoutes.has(routeId)) continue
			routeStats.push({
				routeId,
				name: routeId,
				prefix: `/${routeId}`,
				enabled: false,
				active: activeByRoute.get(routeId) ?? 0,
				requests: agg.requests,
				errors: agg.errors,
				avgLatencyMs: agg.requests > 0 ? Math.round(agg.latencySum / agg.requests) : 0,
			})
		}
		routeStats.sort(
			(a, b) => b.active - a.active || b.requests - a.requests || a.name.localeCompare(b.name),
		)

		const seenModels = new Set<string>()
		const modelStats: ModelTrafficStat[] = []
		for (const [model, agg] of modelAgg.entries()) {
			seenModels.add(model)
			modelStats.push({
				model,
				routeId: agg.routeId,
				active: activeByModel.get(model)?.count ?? 0,
				requests: agg.requests,
				errors: agg.errors,
				avgLatencyMs: agg.requests > 0 ? Math.round(agg.latencySum / agg.requests) : 0,
			})
		}
		for (const [model, activeInfo] of activeByModel.entries()) {
			if (seenModels.has(model)) continue
			modelStats.push({
				model,
				routeId: activeInfo.routeId,
				active: activeInfo.count,
				requests: 0,
				errors: 0,
				avgLatencyMs: 0,
			})
		}
		modelStats.sort(
			(a, b) => b.active - a.active || b.requests - a.requests || a.model.localeCompare(b.model),
		)

		const callerByOwner = new Map<string, CallerTrafficStat>()
		for (const key of deps.keys) {
			const agg = ownerAgg.get(key.owner)
			const rateCount = deps.rateLimiter.getCount(key.id)
			const existing = callerByOwner.get(key.owner)
			if (!existing) {
				callerByOwner.set(key.owner, {
					owner: key.owner,
					keyName: key.name,
					active: activeByOwner.get(key.owner) ?? 0,
					requestsLastMinute: Math.max(rateCount, agg?.lastMin ?? 0),
					requestsWindow: agg?.requestsWindow ?? 0,
					errorsWindow: agg?.errorsWindow ?? 0,
					rpmLimit: key.rpmLimit,
					lastUsedAt: key.lastUsedAt,
				})
			} else {
				existing.requestsLastMinute = Math.max(existing.requestsLastMinute, rateCount)
				if (key.rpmLimit !== null) {
					existing.rpmLimit =
						existing.rpmLimit === null ? key.rpmLimit : existing.rpmLimit + key.rpmLimit
				}
				if (key.lastUsedAt && (!existing.lastUsedAt || key.lastUsedAt > existing.lastUsedAt)) {
					existing.lastUsedAt = key.lastUsedAt
				}
			}
		}
		for (const [owner, agg] of ownerAgg.entries()) {
			if (callerByOwner.has(owner)) continue
			callerByOwner.set(owner, {
				owner,
				keyName: owner,
				active: activeByOwner.get(owner) ?? 0,
				requestsLastMinute: agg.lastMin,
				requestsWindow: agg.requestsWindow,
				errorsWindow: agg.errorsWindow,
				rpmLimit: null,
				lastUsedAt: null,
			})
		}
		const callers = Array.from(callerByOwner.values()).sort(
			(a, b) =>
				b.active - a.active ||
				b.requestsLastMinute - a.requestsLastMinute ||
				b.requestsWindow - a.requestsWindow ||
				a.owner.localeCompare(b.owner),
		)

		const mem = process.memoryUsage()

		return {
			generatedAt: new Date(nowMs).toISOString(),
			windowSeconds: this.windowSeconds,
			bucketSeconds: this.bucketSeconds,
			summary: {
				activeTotal: activeList.length,
				activeRest,
				activeSse,
				activeMultipart,
				activeWs,
				peakActive,
				requestsPerMinute: requestsLastMinute,
				requestsWindow,
				errorsWindow,
				successRate,
				avgLatencyMs: requestsWindow > 0 ? Math.round(totalLatencySum / requestsWindow) : 0,
				p50LatencyMs: percentile(allLatencies, 0.5),
				p95LatencyMs: percentile(allLatencies, 0.95),
				totalFramesIn: this.totalFramesIn,
				totalFramesOut: this.totalFramesOut,
				totalBytesIn: this.totalBytesIn,
				totalBytesOut: this.totalBytesOut,
			},
			runtime: {
				uptimeSeconds: Math.max(0, Math.floor((nowMs - deps.startedAtMs) / 1000)),
				rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
				heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
				tokenCacheEntries: deps.tokenCache.getActiveEntryCount(),
				sseSubscribers: this.subscribers.size,
			},
			activeConnections: activeList,
			series,
			protocols,
			statuses,
			routes: routeStats,
			models: modelStats,
			callers,
		}
	}
}
