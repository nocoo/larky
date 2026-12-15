import {
	type ActiveConnectionKind,
	type ActiveConnectionSnapshot,
	type AdminLiveTelemetryResponse,
	type CallerTrafficStat,
	type ModelTrafficStat,
	type RouteTrafficStat,
	type StatusTrafficStat,
	type TelemetryTimeBucket,
	formatModelDisplayName,
} from '@larky/shared'

export type ConnectionFilter = 'all' | 'websocket' | 'http'
export type TimelineChartMode = 'connections' | 'inbound' | 'outbound'

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
	if (bytes < 1024) return `${Math.round(bytes)} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatDurationMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return '0 ms'
	if (ms < 1000) return `${Math.round(ms)} ms`
	const totalSec = ms / 1000
	if (totalSec < 60) return `${totalSec.toFixed(1)} s`
	const mins = Math.floor(totalSec / 60)
	const remSec = Math.floor(totalSec % 60)
	if (mins < 60) return `${mins}m ${String(remSec).padStart(2, '0')}s`
	const hours = Math.floor(mins / 60)
	const remMins = mins % 60
	return `${hours}h ${String(remMins).padStart(2, '0')}m`
}

export function formatBucketClock(iso: string): string {
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) return '--:--'
	const hh = String(d.getHours()).padStart(2, '0')
	const mm = String(d.getMinutes()).padStart(2, '0')
	const ss = String(d.getSeconds()).padStart(2, '0')
	return `${hh}:${mm}:${ss}`
}

export function protocolLabel(kind: ActiveConnectionKind): string {
	switch (kind) {
		case 'websocket':
			return 'WS'
		case 'sse':
			return 'SSE'
		case 'multipart':
			return 'MULTI'
		case 'rest':
			return 'REST'
	}
}

export function formatResolvedModel(
	requestedModel?: string | null,
	responseModel?: string | null,
): string | null {
	const req = formatModelDisplayName(requestedModel) || null
	const res = formatModelDisplayName(responseModel) || null
	if (req && res && req.toLowerCase() !== res.toLowerCase()) return `${req} → ${res}`
	return res ?? req
}

export function filterActiveConnections(
	connections: readonly ActiveConnectionSnapshot[],
	filter: ConnectionFilter,
): ActiveConnectionSnapshot[] {
	if (filter === 'all') return [...connections]
	if (filter === 'websocket') {
		return connections.filter((c) => c.kind === 'websocket')
	}
	return connections.filter((c) => c.kind !== 'websocket')
}

export interface TimelineBarGeometry {
	index: number
	x: number
	width: number
	centerX: number
	okHeight: number
	okY: number
	errHeight: number
	errY: number
	latencyY: number
	bucket: TelemetryTimeBucket
}

export interface TimelineChartGeometry {
	plotLeft: number
	plotTop: number
	plotWidth: number
	plotHeight: number
	plotBottom: number
	maxRequests: number
	maxLatencyMs: number
	requestTicks: number[]
	latencyTicks: number[]
	xLabels: Array<{ index: number; x: number; label: string }>
	bars: TimelineBarGeometry[]
	latencyLinePath: string
	latencyAreaPath: string
}

export function computeTimelineChartGeometry(
	series: readonly TelemetryTimeBucket[],
	width = 640,
	height = 200,
): TimelineChartGeometry {
	const plotLeft = 36
	const plotRight = 46
	const plotTop = 12
	const plotBottomPad = 24
	const plotWidth = Math.max(100, width - plotLeft - plotRight)
	const plotHeight = Math.max(60, height - plotTop - plotBottomPad)
	const plotBottom = plotTop + plotHeight

	const rawMaxReq = series.reduce((m, b) => Math.max(m, b.requests), 0)
	const maxRequests = Math.max(4, Math.ceil(rawMaxReq / 4) * 4)

	const rawMaxLat = series.reduce((m, b) => Math.max(m, b.p95LatencyMs), 0)
	const maxLatencyMs = Math.max(100, Math.ceil(rawMaxLat / 100) * 100)

	const requestTicks = [0, Math.round(maxRequests / 2), maxRequests]
	const latencyTicks = [0, Math.round(maxLatencyMs / 2), maxLatencyMs]

	const count = Math.max(1, series.length)
	const slotW = plotWidth / count
	const barW = Math.max(4, Math.min(18, slotW * 0.62))

	const bars: TimelineBarGeometry[] = series.map((bucket, index) => {
		const centerX = plotLeft + index * slotW + slotW / 2
		const x = centerX - barW / 2
		const okCount = Math.max(0, bucket.requests - bucket.errors)
		const totalH = (bucket.requests / maxRequests) * plotHeight
		const errH = (bucket.errors / maxRequests) * plotHeight
		const okH = Math.max(0, totalH - errH)
		const okY = plotBottom - okH
		const errY = okY - errH
		const latencyY = plotBottom - (bucket.p95LatencyMs / maxLatencyMs) * plotHeight

		return {
			index,
			x,
			width: barW,
			centerX,
			okHeight: okH,
			okY,
			errHeight: errH,
			errY,
			latencyY,
			bucket,
		}
	})

	let latencyLinePath = ''
	let latencyAreaPath = ''
	const firstBar = bars[0]
	const lastBar = bars[bars.length - 1]
	if (firstBar && lastBar) {
		const points = bars.map((b) => `${b.centerX.toFixed(1)},${b.latencyY.toFixed(1)}`)
		latencyLinePath = `M ${points.join(' L ')}`
		latencyAreaPath = `${latencyLinePath} L ${lastBar.centerX.toFixed(1)},${plotBottom.toFixed(1)} L ${firstBar.centerX.toFixed(1)},${plotBottom.toFixed(1)} Z`
	}

	const labelIndices = new Set<number>()
	if (series.length > 0) {
		labelIndices.add(0)
		labelIndices.add(Math.floor((series.length - 1) * 0.33))
		labelIndices.add(Math.floor((series.length - 1) * 0.66))
		labelIndices.add(series.length - 1)
	}
	const xLabels = Array.from(labelIndices)
		.sort((a, b) => a - b)
		.map((idx) => ({
			index: idx,
			x: bars[idx]?.centerX ?? plotLeft,
			label: formatBucketClock(series[idx]?.timestamp ?? ''),
		}))

	return {
		plotLeft,
		plotTop,
		plotWidth,
		plotHeight,
		plotBottom,
		maxRequests,
		maxLatencyMs,
		requestTicks,
		latencyTicks,
		xLabels,
		bars,
		latencyLinePath,
		latencyAreaPath,
	}
}

export interface BandwidthBarGeometry {
	index: number
	x: number
	width: number
	centerX: number
	bytes: number
	frames: number
	barHeight: number
	barY: number
	framesY: number
	bucket: TelemetryTimeBucket
}

export interface BandwidthChartGeometry {
	plotLeft: number
	plotTop: number
	plotWidth: number
	plotHeight: number
	plotBottom: number
	maxBytes: number
	maxFrames: number
	byteTicks: number[]
	frameTicks: number[]
	xLabels: Array<{ index: number; x: number; label: string }>
	bars: BandwidthBarGeometry[]
	framesLinePath: string
	framesAreaPath: string
}

function niceByteCeil(rawBytes: number): number {
	if (rawBytes <= 1024) return 1024
	const pow = 2 ** Math.ceil(Math.log2(rawBytes))
	return Math.max(1024, pow)
}

export function computeBandwidthChartGeometry(
	series: readonly TelemetryTimeBucket[],
	direction: 'inbound' | 'outbound',
	width = 640,
	height = 200,
): BandwidthChartGeometry {
	const plotLeft = 56
	const plotRight = 46
	const plotTop = 12
	const plotBottomPad = 24
	const plotWidth = Math.max(100, width - plotLeft - plotRight)
	const plotHeight = Math.max(60, height - plotTop - plotBottomPad)
	const plotBottom = plotTop + plotHeight

	const rawMaxBytes = series.reduce(
		(m, b) => Math.max(m, direction === 'inbound' ? b.bytesIn : b.bytesOut),
		0,
	)
	const maxBytes = niceByteCeil(rawMaxBytes)

	const rawMaxFrames = series.reduce(
		(m, b) => Math.max(m, direction === 'inbound' ? b.framesIn : b.framesOut),
		0,
	)
	const maxFrames = Math.max(4, Math.ceil(rawMaxFrames / 4) * 4)

	const byteTicks = [0, Math.round(maxBytes / 2), maxBytes]
	const frameTicks = [0, Math.round(maxFrames / 2), maxFrames]

	const count = Math.max(1, series.length)
	const slotW = plotWidth / count
	const barW = Math.max(4, Math.min(18, slotW * 0.62))

	const bars: BandwidthBarGeometry[] = series.map((bucket, index) => {
		const centerX = plotLeft + index * slotW + slotW / 2
		const x = centerX - barW / 2
		const bytes = direction === 'inbound' ? bucket.bytesIn : bucket.bytesOut
		const frames = direction === 'inbound' ? bucket.framesIn : bucket.framesOut
		const barHeight = (bytes / maxBytes) * plotHeight
		const barY = plotBottom - barHeight
		const framesY = plotBottom - (frames / maxFrames) * plotHeight
		return {
			index,
			x,
			width: barW,
			centerX,
			bytes,
			frames,
			barHeight,
			barY,
			framesY,
			bucket,
		}
	})

	let framesLinePath = ''
	let framesAreaPath = ''
	const firstBar = bars[0]
	const lastBar = bars[bars.length - 1]
	if (firstBar && lastBar) {
		const points = bars.map((b) => `${b.centerX.toFixed(1)},${b.framesY.toFixed(1)}`)
		framesLinePath = `M ${points.join(' L ')}`
		framesAreaPath = `${framesLinePath} L ${lastBar.centerX.toFixed(1)},${plotBottom.toFixed(1)} L ${firstBar.centerX.toFixed(1)},${plotBottom.toFixed(1)} Z`
	}

	const labelIndices = new Set<number>()
	if (series.length > 0) {
		labelIndices.add(0)
		labelIndices.add(Math.floor((series.length - 1) * 0.33))
		labelIndices.add(Math.floor((series.length - 1) * 0.66))
		labelIndices.add(series.length - 1)
	}
	const xLabels = Array.from(labelIndices)
		.sort((a, b) => a - b)
		.map((idx) => ({
			index: idx,
			x: bars[idx]?.centerX ?? plotLeft,
			label: formatBucketClock(series[idx]?.timestamp ?? ''),
		}))

	return {
		plotLeft,
		plotTop,
		plotWidth,
		plotHeight,
		plotBottom,
		maxBytes,
		maxFrames,
		byteTicks,
		frameTicks,
		xLabels,
		bars,
		framesLinePath,
		framesAreaPath,
	}
}

export interface DonutSegment {
	id: string
	label: string
	value: number
	active: number
	percent: number
	color: string
	dashArray: string
	dashOffset: number
}

export function computeDonutSegments(
	items: readonly { id: string; label: string; value: number; active: number; color: string }[],
	radius = 44,
): { total: number; circumference: number; segments: DonutSegment[] } {
	const circumference = 2 * Math.PI * radius
	const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0)
	let consumed = 0

	const segments: DonutSegment[] = items.map((item) => {
		const safeVal = Math.max(0, item.value)
		const ratio = total > 0 ? safeVal / total : 0
		const arcLen = ratio * circumference
		const dashOffset = -consumed
		consumed += arcLen
		return {
			id: item.id,
			label: item.label,
			value: safeVal,
			active: item.active,
			percent: total > 0 ? Math.round(ratio * 100) : 0,
			color: item.color,
			dashArray: `${arcLen.toFixed(2)} ${(circumference - arcLen).toFixed(2)}`,
			dashOffset,
		}
	})

	return { total, circumference, segments }
}

export interface StatusBarItem {
	bucket: StatusTrafficStat['bucket']
	label: string
	count: number
	percent: number
}

export function computeStatusDistribution(statuses: readonly StatusTrafficStat[]): {
	total: number
	items: StatusBarItem[]
} {
	const labels: Record<StatusTrafficStat['bucket'], string> = {
		'2xx': '2xx OK',
		ws: 'WS 101',
		'4xx': '4xx Client',
		'5xx': '5xx Upstream',
	}
	const total = statuses.reduce((sum, s) => sum + Math.max(0, s.count), 0)
	const items: StatusBarItem[] = statuses.map((s) => ({
		bucket: s.bucket,
		label: labels[s.bucket],
		count: s.count,
		percent: total > 0 ? Math.round((s.count / total) * 1000) / 10 : 0,
	}))
	return { total, items }
}

export interface RouteWorkloadRow extends RouteTrafficStat {
	sharePercent: number
	errorRatePercent: number
	meterTone: 'default' | 'warning' | 'danger'
}

export function computeRouteWorkload(routes: readonly RouteTrafficStat[]): RouteWorkloadRow[] {
	const maxReqs = routes.reduce((m, r) => Math.max(m, r.requests), 0)
	return routes.map((route) => {
		const sharePercent =
			maxReqs > 0 ? Math.round((route.requests / maxReqs) * 100) : route.active > 0 ? 100 : 0
		const errorRatePercent =
			route.requests > 0 ? Math.round((route.errors / route.requests) * 100) : 0
		const meterTone =
			errorRatePercent >= 25 ? 'danger' : errorRatePercent >= 5 ? 'warning' : 'default'
		return {
			...route,
			sharePercent,
			errorRatePercent,
			meterTone,
		}
	})
}

export interface ModelWorkloadRow extends ModelTrafficStat {
	sharePercent: number
	errorRatePercent: number
	meterTone: 'default' | 'warning' | 'danger'
}

export function computeModelWorkload(models: readonly ModelTrafficStat[]): ModelWorkloadRow[] {
	const maxReqs = models.reduce((m, r) => Math.max(m, r.requests), 0)
	return models.map((item) => {
		const sharePercent =
			maxReqs > 0 ? Math.round((item.requests / maxReqs) * 100) : item.active > 0 ? 100 : 0
		const errorRatePercent = item.requests > 0 ? Math.round((item.errors / item.requests) * 100) : 0
		const meterTone =
			errorRatePercent >= 25 ? 'danger' : errorRatePercent >= 5 ? 'warning' : 'default'
		return {
			...item,
			sharePercent,
			errorRatePercent,
			meterTone,
		}
	})
}

export interface CallerQuotaRow extends CallerTrafficStat {
	utilizationPercent: number
	meterTone: 'default' | 'auto'
	quotaLabel: string
}

export function computeCallerQuota(callers: readonly CallerTrafficStat[]): CallerQuotaRow[] {
	const maxUnbounded = callers.reduce((m, c) => Math.max(m, c.requestsLastMinute), 0)
	return callers.map((caller) => {
		if (caller.rpmLimit !== null && caller.rpmLimit > 0) {
			const pct = Math.min(100, Math.round((caller.requestsLastMinute / caller.rpmLimit) * 100))
			return {
				...caller,
				utilizationPercent: pct,
				meterTone: 'auto',
				quotaLabel: `${caller.requestsLastMinute} / ${caller.rpmLimit} RPM`,
			}
		}
		const pct =
			maxUnbounded > 0
				? Math.round((caller.requestsLastMinute / maxUnbounded) * 100)
				: caller.active > 0
					? 100
					: 0
		return {
			...caller,
			utilizationPercent: pct,
			meterTone: 'default',
			quotaLabel: `${caller.requestsLastMinute} req/m`,
		}
	})
}

export interface TopologyLane {
	id: string
	label: string
	sublabel: string
	active: number
	requests: number
	isLive: boolean
}

export function computeTopologyModel(snapshot: AdminLiveTelemetryResponse): {
	callers: TopologyLane[]
	routes: TopologyLane[]
	targetKind: 'models' | 'routes'
	activeLinks: Array<{ owner: string; targetId: string; count: number; hasWs: boolean }>
} {
	const callers: TopologyLane[] = snapshot.callers.slice(0, 5).map((c) => ({
		id: c.owner,
		label: c.owner,
		sublabel: c.rpmLimit ? `${c.requestsLastMinute}/${c.rpmLimit} RPM` : `${c.requestsWindow} req`,
		active: c.active,
		requests: c.requestsWindow,
		isLive: c.active > 0,
	}))

	const useModels = snapshot.models.length > 0
	const routes: TopologyLane[] = useModels
		? snapshot.models.slice(0, 5).map((m) => ({
				id: m.model,
				label: m.model,
				sublabel: m.routeId ? `/${m.routeId}` : 'model',
				active: m.active,
				requests: m.requests,
				isLive: m.active > 0,
			}))
		: snapshot.routes.slice(0, 5).map((r) => ({
				id: r.routeId,
				label: r.name,
				sublabel: r.prefix,
				active: r.active,
				requests: r.requests,
				isLive: r.active > 0,
			}))

	const linkMap = new Map<
		string,
		{ owner: string; targetId: string; count: number; hasWs: boolean }
	>()
	for (const conn of snapshot.activeConnections) {
		const targetId = useModels
			? formatModelDisplayName(conn.responseModel || conn.requestedModel) || conn.routeId
			: conn.routeId
		const key = `${conn.owner}::${targetId}`
		const prev = linkMap.get(key) ?? {
			owner: conn.owner,
			targetId,
			count: 0,
			hasWs: false,
		}
		prev.count++
		if (conn.kind === 'websocket') prev.hasWs = true
		linkMap.set(key, prev)
	}

	return {
		callers,
		routes,
		targetKind: useModels ? 'models' : 'routes',
		activeLinks: Array.from(linkMap.values()),
	}
}
