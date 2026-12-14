import type {
	ActiveConnectionKind,
	ActiveConnectionSnapshot,
	ActiveConnectionState,
	AdminLiveTelemetryResponse,
} from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { Code } from '@nocoo/basalt/components/code'
import { DataTable, type DataTableColumn } from '@nocoo/basalt/components/data-table'
import { DescriptionList } from '@nocoo/basalt/components/description-list'
import { Empty } from '@nocoo/basalt/components/empty'
import { LayerCard } from '@nocoo/basalt/components/layer-card'
import { Meter } from '@nocoo/basalt/components/meter'
import { PageHeader } from '@nocoo/basalt/components/page-header'
import { SectionRule } from '@nocoo/basalt/components/section-rule'
import { SegmentControl } from '@nocoo/basalt/components/segment-control'
import { StatCard, StatGrid } from '@nocoo/basalt/components/stat-card'
import { TagBadge, type TagColor } from '@nocoo/basalt/components/tag-badge'
import { Activity, Gauge, Pause, Play, Radio, RefreshCw, ShieldCheck } from '@nocoo/basalt/icons'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
	LiveTopologyMap,
	ProtocolMixDonut,
	StatusMixBar,
	TrafficTimelineChart,
} from '../components/LiveCharts.tsx'
import {
	type LiveStreamStatus,
	fetchLiveTelemetry,
	subscribeLiveTelemetry,
} from '../services/admin-api.ts'
import {
	type ConnectionFilter,
	type TimelineChartMode,
	computeCallerQuota,
	computeModelWorkload,
	computeRouteWorkload,
	filterActiveConnections,
	formatBytes,
	formatDurationMs,
	formatResolvedModel,
	protocolLabel,
} from '../viewmodels/live.state.ts'
import { formatUptime } from '../viewmodels/overview.state.ts'

const PROTOCOL_TAG_COLOR: Record<ActiveConnectionKind, TagColor> = {
	websocket: 'violet',
	sse: 'teal',
	multipart: 'amber',
	rest: 'blue',
}

function stateBadgeTone(state: ActiveConnectionState): 'success' | 'info' | 'warning' {
	if (state === 'open') return 'success'
	if (state === 'streaming') return 'info'
	return 'warning'
}

function streamBadgeProps(status: LiveStreamStatus): {
	tone: 'success' | 'info' | 'warning' | 'neutral'
	label: string
} {
	switch (status) {
		case 'live':
			return { tone: 'success', label: 'Live · SSE' }
		case 'connecting':
			return { tone: 'info', label: 'Connecting' }
		case 'reconnecting':
			return { tone: 'warning', label: 'Reconnecting' }
		case 'paused':
			return { tone: 'neutral', label: 'Paused' }
	}
}

export function LiveTrafficView() {
	const [snapshot, setSnapshot] = useState<AdminLiveTelemetryResponse | null>(null)
	const [streamStatus, setStreamStatus] = useState<LiveStreamStatus>('connecting')
	const [paused, setPaused] = useState(false)
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [filter, setFilter] = useState<ConnectionFilter>('all')
	const [timelineMode, setTimelineMode] = useState<TimelineChartMode>('connections')
	const [workloadView, setWorkloadView] = useState<'models' | 'routes'>('models')

	const refreshNow = useCallback(async () => {
		setLoading(true)
		setError('')
		try {
			const data = await fetchLiveTelemetry()
			setSnapshot(data)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to fetch live telemetry')
		} finally {
			setLoading(false)
		}
	}, [])

	useEffect(() => {
		void refreshNow()
	}, [refreshNow])

	useEffect(() => {
		if (paused) {
			setStreamStatus('paused')
			return
		}
		return subscribeLiveTelemetry({
			onSnapshot(next) {
				setSnapshot(next)
				setError('')
				setLoading(false)
			},
			onStatusChange(status) {
				setStreamStatus(status)
			},
		})
	}, [paused])

	const filteredConnections = useMemo(
		() => filterActiveConnections(snapshot?.activeConnections ?? [], filter),
		[snapshot?.activeConnections, filter],
	)
	const routeRows = useMemo(() => computeRouteWorkload(snapshot?.routes ?? []), [snapshot?.routes])
	const modelRows = useMemo(() => computeModelWorkload(snapshot?.models ?? []), [snapshot?.models])
	const callerRows = useMemo(() => computeCallerQuota(snapshot?.callers ?? []), [snapshot?.callers])

	const streamBadge = streamBadgeProps(streamStatus)

	const connectionColumns: DataTableColumn<ActiveConnectionSnapshot>[] = [
		{
			id: 'protocol',
			header: 'Protocol',
			accessor: (row) => (
				<TagBadge name={protocolLabel(row.kind)} color={PROTOCOL_TAG_COLOR[row.kind]} />
			),
			sortValue: (row) => row.kind,
		},
		{
			id: 'state',
			header: 'State',
			accessor: (row) => (
				<Badge tone={stateBadgeTone(row.state)} dot>
					{row.state}
				</Badge>
			),
			sortValue: (row) => row.state,
		},
		{
			id: 'owner',
			header: 'Caller',
			accessor: (row) => <span className="font-medium text-basalt-foreground">{row.owner}</span>,
			sortValue: (row) => row.owner,
		},
		{
			id: 'model',
			header: 'Model',
			accessor: (row) => {
				const model = formatResolvedModel(row.requestedModel, row.responseModel)
				return model ? (
					<TagBadge name={model} />
				) : (
					<span className="text-basalt-muted-foreground">—</span>
				)
			},
			sortValue: (row) => formatResolvedModel(row.requestedModel, row.responseModel) ?? '',
		},
		{
			id: 'route',
			header: 'Route & Path',
			accessor: (row) => (
				<span className="flex items-center gap-basalt-space-xs">
					<Code>{row.routeId}</Code>
					<span className="text-basalt-xs text-basalt-muted-foreground">{row.method}</span>
					<Code className="max-w-48 truncate" title={row.path}>
						{row.path}
					</Code>
				</span>
			),
			sortValue: (row) => `${row.routeId}${row.path}`,
		},
		{
			id: 'sourceIp',
			header: 'Source IP',
			accessor: (row) => <span className="tabular-nums">{row.sourceIp}</span>,
			sortValue: (row) => row.sourceIp,
		},
		{
			id: 'duration',
			header: 'Duration',
			textAlign: 'end',
			accessor: (row) => (
				<div className="flex flex-col items-end tabular-nums">
					<span className="font-medium text-basalt-foreground">
						{formatDurationMs(row.durationMs)}
					</span>
					<span className="text-basalt-xs text-basalt-muted-foreground">
						ttfb {row.upstreamLatencyMs} ms
					</span>
				</div>
			),
			sortValue: (row) => row.durationMs,
		},
		{
			id: 'transfer',
			header: 'Frames / I/O',
			textAlign: 'end',
			accessor: (row) => (
				<div className="flex flex-col items-end tabular-nums text-basalt-xs">
					<span className="text-basalt-foreground">
						↑ {row.framesIn} ({formatBytes(row.bytesIn)})
					</span>
					<span className="text-basalt-muted-foreground">
						↓ {row.framesOut} ({formatBytes(row.bytesOut)})
					</span>
				</div>
			),
			sortValue: (row) => row.bytesIn + row.bytesOut,
		},
	]

	const summary = snapshot?.summary

	return (
		<div className="flex flex-col gap-basalt-layout-lg">
			<PageHeader
				title="Live Traffic"
				description="Real-time active connections, streaming throughput, and gateway workload."
				actions={
					<div className="flex flex-wrap items-center gap-basalt-space-sm">
						<Badge tone={streamBadge.tone} dot>
							{streamBadge.label}
						</Badge>
						<Button
							variant="outline"
							size="sm"
							icon={paused ? <Play /> : <Pause />}
							onClick={() => setPaused((p) => !p)}
						>
							{paused ? 'Resume' : 'Pause'}
						</Button>
						<Button
							variant="outline"
							size="sm"
							icon={<RefreshCw />}
							onClick={() => void refreshNow()}
							loading={loading && !snapshot}
						>
							Refresh
						</Button>
					</div>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Live telemetry unavailable"
					description={error}
					action={<Banner.Action onClick={() => void refreshNow()}>Retry</Banner.Action>}
				/>
			) : null}

			<StatGrid>
				{summary ? (
					<>
						<StatCard
							title="Active Connections"
							value={summary.activeTotal}
							subtitle={`WS ${summary.activeWs} · SSE ${summary.activeSse} · HTTP ${summary.activeRest + summary.activeMultipart} · Peak ${summary.peakActive}`}
							icon={<Radio className="size-basalt-icon-lg" />}
						/>
						<StatCard
							title="Throughput"
							value={`${summary.requestsPerMinute} req/m`}
							subtitle={`${summary.requestsWindow} requests in last 5m`}
							icon={<Activity className="size-basalt-icon-lg" />}
						/>
						<StatCard
							title="Latency (P95)"
							value={`${summary.p95LatencyMs} ms`}
							subtitle={`P50 ${summary.p50LatencyMs} ms · Avg ${summary.avgLatencyMs} ms`}
							icon={<Gauge className="size-basalt-icon-lg" />}
						/>
						<StatCard
							title="Success Rate"
							value={`${summary.successRate}%`}
							subtitle={`${summary.errorsWindow} errors · ${formatBytes(summary.totalBytesIn + summary.totalBytesOut)} I/O`}
							icon={<ShieldCheck className="size-basalt-icon-lg" />}
						/>
					</>
				) : (
					<>
						<StatCard title="Active Connections" loading />
						<StatCard title="Throughput" loading />
						<StatCard title="Latency (P95)" loading />
						<StatCard title="Success Rate" loading />
					</>
				)}
			</StatGrid>

			{snapshot ? (
				<>
					{/* Primary Visual Analytics Row */}
					<div className="grid gap-basalt-layout xl:grid-cols-12">
						<LayerCard className="xl:col-span-8">
							<LayerCard.Header
								divided
								className="flex flex-wrap items-center justify-between gap-basalt-space-md"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<LayerCard.Title>
										{timelineMode === 'connections'
											? 'Throughput & Latency Timeline'
											: timelineMode === 'inbound'
												? 'Inbound Traffic Timeline'
												: 'Outbound Traffic Timeline'}
									</LayerCard.Title>
									<LayerCard.Description>
										{timelineMode === 'connections'
											? `5-minute rolling stream in ${snapshot.bucketSeconds}s intervals.`
											: timelineMode === 'inbound'
												? `Client → Larky bytes & frames per ${snapshot.bucketSeconds}s interval.`
												: `Larky → Client bytes & frames per ${snapshot.bucketSeconds}s interval.`}
									</LayerCard.Description>
								</div>
								<div className="flex flex-wrap items-center gap-basalt-space-sm">
									{timelineMode === 'connections' ? (
										<Badge tone="neutral">Peak {snapshot.summary.peakActive} conc.</Badge>
									) : timelineMode === 'inbound' ? (
										<Badge tone="info">
											IN {formatBytes(snapshot.summary.totalBytesIn)} ·{' '}
											{snapshot.summary.totalFramesIn.toLocaleString()}f
										</Badge>
									) : (
										<Badge tone="info">
											OUT {formatBytes(snapshot.summary.totalBytesOut)} ·{' '}
											{snapshot.summary.totalFramesOut.toLocaleString()}f
										</Badge>
									)}
									<SegmentControl
										value={timelineMode}
										onValueChange={(next) => setTimelineMode(next as TimelineChartMode)}
										options={[
											{ value: 'connections', label: 'Connections' },
											{ value: 'inbound', label: 'Inbound' },
											{ value: 'outbound', label: 'Outbound' },
										]}
									/>
								</div>
							</LayerCard.Header>
							<LayerCard.Body>
								<TrafficTimelineChart series={snapshot.series} mode={timelineMode} />
							</LayerCard.Body>
						</LayerCard>

						<LayerCard className="xl:col-span-4">
							<LayerCard.Header divided>
								<div className="flex min-w-0 flex-col gap-0.5">
									<LayerCard.Title>Protocol &amp; Status Mix</LayerCard.Title>
									<LayerCard.Description>
										Active sockets &amp; 5-minute traffic split.
									</LayerCard.Description>
								</div>
							</LayerCard.Header>
							<LayerCard.Body className="flex flex-col gap-basalt-layout">
								<ProtocolMixDonut protocols={snapshot.protocols} />
								<div className="h-px w-full bg-basalt-border" />
								<StatusMixBar statuses={snapshot.statuses} />
							</LayerCard.Body>
						</LayerCard>
					</div>

					{/* Live Connection Topology Flow */}
					<LayerCard>
						<LayerCard.Header
							divided
							className="flex flex-wrap items-center justify-between gap-basalt-space-md"
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<LayerCard.Title>Live Connection Flow</LayerCard.Title>
								<LayerCard.Description>
									Callers → Larky identity translation → upstream model routes.
								</LayerCard.Description>
							</div>
							<Badge tone={snapshot.summary.activeTotal > 0 ? 'success' : 'neutral'} dot>
								{snapshot.summary.activeTotal} live pipes
							</Badge>
						</LayerCard.Header>
						<LayerCard.Body>
							<LiveTopologyMap snapshot={snapshot} />
						</LayerCard.Body>
					</LayerCard>

					{/* Route Workload + Caller Quotas & Runtime Health */}
					<div className="grid gap-basalt-layout xl:grid-cols-2">
						<LayerCard>
							<LayerCard.Header
								divided
								className="flex flex-wrap items-center justify-between gap-basalt-space-md"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<LayerCard.Title>
										{workloadView === 'models' ? 'Model Workload' : 'Route Workload'}
									</LayerCard.Title>
									<LayerCard.Description>
										{workloadView === 'models'
											? 'Actual requested & returned models separated per request.'
											: 'Traffic share, active sockets, and average latency per route.'}
									</LayerCard.Description>
								</div>
								<SegmentControl
									value={workloadView}
									onValueChange={(next) => setWorkloadView(next as 'models' | 'routes')}
									options={[
										{ value: 'models', label: `Models (${modelRows.length})` },
										{ value: 'routes', label: `Routes (${routeRows.length})` },
									]}
								/>
							</LayerCard.Header>
							<LayerCard.Body>
								{workloadView === 'models' ? (
									modelRows.length === 0 ? (
										<Empty
											size="sm"
											title="No models observed in the last 5m"
											description="Actual model names (e.g. MAI-Transcribe-2.5, MAI-Transcribe-2-Streaming) are extracted automatically from requests and responses."
										/>
									) : (
										<div className="flex flex-col gap-basalt-space-lg">
											{modelRows.map((item) => (
												<div key={item.model} className="flex flex-col gap-basalt-space-xs">
													<div className="flex items-center justify-between gap-basalt-space-sm">
														<div className="flex min-w-0 items-center gap-basalt-space-sm">
															<TagBadge name={item.model} />
															{item.routeId ? (
																<Code className="shrink-0">/{item.routeId}</Code>
															) : null}
															{item.active > 0 ? (
																<Badge tone="success" dot className="shrink-0">
																	{item.active} live
																</Badge>
															) : null}
														</div>
														<div className="flex shrink-0 items-center gap-basalt-space-sm text-basalt-xs tabular-nums text-basalt-muted-foreground">
															<span>{item.avgLatencyMs} ms</span>
															{item.errors > 0 ? (
																<Badge tone="danger">{item.errors} err</Badge>
															) : null}
														</div>
													</div>
													<Meter
														size="sm"
														value={item.sharePercent}
														tone={item.meterTone}
														aria-label={`${item.model} traffic share`}
														customValue={`${item.requests} req`}
													/>
												</div>
											))}
										</div>
									)
								) : routeRows.length === 0 ? (
									<Empty
										size="sm"
										title="No model routes configured"
										description="Add a route in Models & Routes to monitor live traffic."
									/>
								) : (
									<div className="flex flex-col gap-basalt-space-lg">
										{routeRows.map((route) => (
											<div key={route.routeId} className="flex flex-col gap-basalt-space-xs">
												<div className="flex items-center justify-between gap-basalt-space-sm">
													<div className="flex min-w-0 items-center gap-basalt-space-sm">
														<span className="truncate text-basalt-sm font-medium text-basalt-foreground">
															{route.name}
														</span>
														<Code className="shrink-0">{route.prefix}</Code>
														{route.active > 0 ? (
															<Badge tone="success" dot className="shrink-0">
																{route.active} live
															</Badge>
														) : null}
													</div>
													<div className="flex shrink-0 items-center gap-basalt-space-sm text-basalt-xs tabular-nums text-basalt-muted-foreground">
														<span>{route.avgLatencyMs} ms</span>
														{route.errors > 0 ? (
															<Badge tone="danger">{route.errors} err</Badge>
														) : null}
													</div>
												</div>
												<Meter
													size="sm"
													value={route.sharePercent}
													tone={route.meterTone}
													aria-label={`${route.name} traffic share`}
													customValue={`${route.requests} req`}
												/>
											</div>
										))}
									</div>
								)}
							</LayerCard.Body>
						</LayerCard>

						<LayerCard>
							<LayerCard.Header
								divided
								className="flex items-center justify-between gap-basalt-space-md"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<LayerCard.Title>Caller RPM &amp; Runtime Health</LayerCard.Title>
									<LayerCard.Description>
										Live per-caller rate utilization and gateway process posture.
									</LayerCard.Description>
								</div>
								<Badge>{callerRows.length}</Badge>
							</LayerCard.Header>
							<LayerCard.Body className="flex flex-col gap-basalt-layout">
								{callerRows.length === 0 ? (
									<Empty
										size="sm"
										title="No API keys configured"
										description="Create an API key to monitor caller utilization."
									/>
								) : (
									<div className="flex flex-col gap-basalt-space-md">
										{callerRows.map((caller) => (
											<div key={caller.owner} className="flex flex-col gap-basalt-space-xs">
												<div className="flex items-center justify-between gap-basalt-space-sm">
													<div className="flex min-w-0 items-center gap-basalt-space-sm">
														<span className="truncate text-basalt-sm font-medium text-basalt-foreground">
															{caller.owner}
														</span>
														{caller.active > 0 ? (
															<Badge tone="success" dot className="shrink-0">
																{caller.active} live
															</Badge>
														) : null}
													</div>
													<span className="shrink-0 text-basalt-xs tabular-nums text-basalt-muted-foreground">
														{caller.requestsWindow} req / 5m
													</span>
												</div>
												<Meter
													size="sm"
													value={caller.utilizationPercent}
													tone={caller.meterTone}
													aria-label={`${caller.owner} RPM utilization`}
													customValue={caller.quotaLabel}
												/>
											</div>
										))}
									</div>
								)}

								<div className="h-px w-full bg-basalt-border" />

								<DescriptionList columns={2}>
									<DescriptionList.Item term="Uptime">
										<span className="tabular-nums">
											{formatUptime(snapshot.runtime.uptimeSeconds)}
										</span>
									</DescriptionList.Item>
									<DescriptionList.Item term="Memory RSS">
										<span className="tabular-nums">{snapshot.runtime.rssMb} MB</span>
									</DescriptionList.Item>
									<DescriptionList.Item term="MI Tokens">
										<span className="tabular-nums">
											{snapshot.runtime.tokenCacheEntries} cached
										</span>
									</DescriptionList.Item>
									<DescriptionList.Item term="Live Viewers">
										<span className="tabular-nums">{snapshot.runtime.sseSubscribers} SSE</span>
									</DescriptionList.Item>
								</DescriptionList>
							</LayerCard.Body>
						</LayerCard>
					</div>
				</>
			) : null}

			{/* Live In-Flight Connections Table */}
			<SectionRule
				title="Active Connections"
				actions={
					<SegmentControl
						value={filter}
						onValueChange={(next) => setFilter(next as ConnectionFilter)}
						allOption={{ value: 'all', label: 'All' }}
						options={[
							{ value: 'websocket', label: 'WebSocket' },
							{ value: 'http', label: 'HTTP / SSE' },
						]}
					/>
				}
			/>

			<LayerCard>
				<LayerCard.Header
					divided
					className="flex flex-wrap items-center justify-between gap-basalt-space-md"
				>
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>In-flight connections</LayerCard.Title>
						<Badge
							tone={filteredConnections.length > 0 ? 'success' : 'neutral'}
							dot={filteredConnections.length > 0}
						>
							{filteredConnections.length}
						</Badge>
					</div>
					{snapshot ? (
						<span className="text-basalt-xs tabular-nums text-basalt-muted-foreground">
							Updated {new Date(snapshot.generatedAt).toLocaleTimeString()}
						</span>
					) : null}
				</LayerCard.Header>
				<DataTable
					edge="attached"
					density="compact"
					aria-label="Active live connections"
					data={filteredConnections}
					columns={connectionColumns}
					loading={loading && !snapshot}
					empty={
						<Empty
							size="sm"
							title="No active connections right now"
							description="Open WebSocket sessions, SSE streams, and in-flight HTTP proxy requests appear here in real time."
						/>
					}
				/>
			</LayerCard>
		</div>
	)
}
