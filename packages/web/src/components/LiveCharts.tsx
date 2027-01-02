import type {
	ActiveConnectionKind,
	AdminLiveTelemetryResponse,
	ProtocolTrafficStat,
	StatusTrafficStat,
	TelemetryTimeBucket,
} from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import {
	chart,
	CHART_TYPE,
	chartAxis,
	ChartFrame,
	ChartLegend,
	ChartTooltip,
	ChartTooltipDivider,
	ChartTooltipRow,
	withAlpha,
} from '@nocoo/basalt/components/chart'
import { Code } from '@nocoo/basalt/components/code'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import {
	computeBandwidthChartGeometry,
	computeDonutSegments,
	computeStatusDistribution,
	computeTimelineChartGeometry,
	computeTopologyModel,
	formatBucketClock,
	formatBytes,
	protocolLabel,
	type TimelineChartMode,
} from '../viewmodels/live.state.ts'
import { CallerRichIdentity } from './CallerIdentity.tsx'
import { LarkyLogo } from './LarkyLogo.tsx'

const PROTOCOL_COLORS: Record<ActiveConnectionKind, string> = {
	rest: chart.primary,
	sse: chart.teal,
	multipart: chart.amber,
	websocket: chart.purple,
}

const STATUS_COLORS: Record<StatusTrafficStat['bucket'], string> = {
	'2xx': chart.green,
	ws: chart.purple,
	'4xx': chart.amber,
	'5xx': chart.rose,
}

export function TrafficTimelineChart({
	series,
	mode = 'connections',
}: {
	series: readonly TelemetryTimeBucket[]
	mode?: TimelineChartMode
}) {
	const containerRef = useRef<HTMLDivElement | null>(null)
	const [width, setWidth] = useState(640)
	const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
	const gradientId = useId().replace(/:/g, '')

	useEffect(() => {
		const el = containerRef.current
		if (!el || typeof ResizeObserver === 'undefined') return
		const update = () => {
			const rect = el.getBoundingClientRect()
			if (rect.width > 120) setWidth(Math.round(rect.width))
		}
		update()
		const observer = new ResizeObserver(update)
		observer.observe(el)
		return () => observer.disconnect()
	}, [])

	const height = 196
	const connGeom = useMemo(
		() => computeTimelineChartGeometry(series, width, height),
		[series, width],
	)
	const bwGeom = useMemo(
		() =>
			mode === 'connections' ? null : computeBandwidthChartGeometry(series, mode, width, height),
		[series, mode, width],
	)

	if (bwGeom && mode !== 'connections') {
		const isInbound = mode === 'inbound'
		const barColor = isInbound ? chart.primary : chart.teal
		const lineColor = isInbound ? chart.amber : chart.purple
		const areaToken = isInbound ? 'chart-7' : 'chart-4'
		const hoveredBar = hoveredIdx !== null ? (bwGeom.bars[hoveredIdx] ?? null) : null
		const tooltipLeft = hoveredBar
			? hoveredBar.centerX > width * 0.62
				? Math.max(8, hoveredBar.centerX - 196)
				: Math.min(width - 196, hoveredBar.centerX + 14)
			: 0

		return (
			<ChartFrame
				size="md"
				ariaLabel={
					isInbound
						? 'Inbound bytes and frames per 10 seconds over the last 5 minutes'
						: 'Outbound bytes and frames per 10 seconds over the last 5 minutes'
				}
				legend={
					<ChartLegend
						shape="bar"
						items={[
							{
								key: 'bytes',
								label: isInbound ? 'Inbound volume' : 'Outbound volume',
								color: barColor,
							},
							{
								key: 'frames',
								label: isInbound ? 'Inbound frames' : 'Outbound frames',
								color: lineColor,
							},
						]}
					/>
				}
			>
				<div
					ref={containerRef}
					className="relative h-full w-full select-none"
					onMouseLeave={() => setHoveredIdx(null)}
				>
					<svg
						width={width}
						height={height}
						viewBox={`0 0 ${width} ${height}`}
						className="h-full w-full overflow-visible"
						role="img"
						aria-label={isInbound ? 'Inbound traffic chart' : 'Outbound traffic chart'}
					>
						<defs>
							<linearGradient id={`bw-area-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
								<stop offset="0%" stopColor={withAlpha(areaToken, 0.22)} />
								<stop offset="100%" stopColor={withAlpha(areaToken, 0.01)} />
							</linearGradient>
						</defs>

						{bwGeom.byteTicks.map((tick, idx) => {
							const ratio = bwGeom.maxBytes > 0 ? tick / bwGeom.maxBytes : 0
							const y = bwGeom.plotBottom - ratio * bwGeom.plotHeight
							const frameTick = bwGeom.frameTicks[idx] ?? 0
							return (
								<g key={tick}>
									<line
										x1={bwGeom.plotLeft}
										y1={y}
										x2={bwGeom.plotLeft + bwGeom.plotWidth}
										y2={y}
										stroke={chartAxis}
										strokeOpacity={CHART_TYPE.gridOpacity}
										strokeDasharray={CHART_TYPE.gridDash}
									/>
									<text
										x={bwGeom.plotLeft - 8}
										y={y + 4}
										textAnchor="end"
										fill={chartAxis}
										fontSize="11"
										className="tabular-nums"
									>
										{formatBytes(tick)}
									</text>
									<text
										x={bwGeom.plotLeft + bwGeom.plotWidth + 8}
										y={y + 4}
										textAnchor="start"
										fill={lineColor}
										fillOpacity={0.85}
										fontSize="11"
										className="tabular-nums"
									>
										{frameTick}f
									</text>
								</g>
							)
						})}

						{bwGeom.framesAreaPath ? (
							<path d={bwGeom.framesAreaPath} fill={`url(#bw-area-${gradientId})`} />
						) : null}

						{bwGeom.bars.map((bar) => {
							const isHovered = hoveredIdx === bar.index
							const slotW = bwGeom.plotWidth / Math.max(1, bwGeom.bars.length)
							return (
								<g key={bar.bucket.timestamp}>
									{isHovered ? (
										<rect
											x={bar.centerX - slotW / 2}
											y={bwGeom.plotTop}
											width={slotW}
											height={bwGeom.plotHeight}
											rx={4}
											fill={withAlpha('foreground', 0.05)}
										/>
									) : null}
									{bar.barHeight > 0 ? (
										<rect
											x={bar.x}
											y={bar.barY}
											width={bar.width}
											height={bar.barHeight}
											rx={3}
											fill={barColor}
											fillOpacity={isHovered ? 1 : 0.86}
										/>
									) : null}
									<rect
										x={bar.centerX - slotW / 2}
										y={bwGeom.plotTop}
										width={slotW}
										height={bwGeom.plotHeight}
										fill="transparent"
										className="cursor-crosshair"
										onMouseEnter={() => setHoveredIdx(bar.index)}
									/>
								</g>
							)
						})}

						{bwGeom.framesLinePath ? (
							<path
								d={bwGeom.framesLinePath}
								fill="none"
								stroke={lineColor}
								strokeWidth={2}
								strokeLinecap="round"
								strokeLinejoin="round"
								className="pointer-events-none"
							/>
						) : null}

						{hoveredBar ? (
							<g className="pointer-events-none">
								<line
									x1={hoveredBar.centerX}
									y1={bwGeom.plotTop}
									x2={hoveredBar.centerX}
									y2={bwGeom.plotBottom}
									stroke={chartAxis}
									strokeOpacity={0.35}
									strokeWidth={1}
								/>
								<circle
									cx={hoveredBar.centerX}
									cy={hoveredBar.framesY}
									r={4}
									fill={lineColor}
									stroke="hsl(var(--basalt-card))"
									strokeWidth={2}
								/>
							</g>
						) : null}

						{bwGeom.xLabels.map((lbl) => (
							<text
								key={lbl.index}
								x={lbl.x}
								y={height - 4}
								textAnchor={
									lbl.index === 0 ? 'start' : lbl.index === series.length - 1 ? 'end' : 'middle'
								}
								fill={chartAxis}
								fontSize="11"
								className="tabular-nums"
							>
								{lbl.label}
							</text>
						))}
					</svg>

					{hoveredBar ? (
						<div
							className="pointer-events-none absolute top-2 z-20"
							style={{ left: `${tooltipLeft}px` }}
						>
							<ChartTooltip>
								<p className="mb-2 font-mono text-basalt-xs font-semibold text-basalt-popover-foreground">
									{formatBucketClock(hoveredBar.bucket.timestamp)}
								</p>
								<div className="flex flex-col gap-1">
									<ChartTooltipRow
										label={isInbound ? 'Inbound' : 'Outbound'}
										value={formatBytes(hoveredBar.bytes)}
										color={barColor}
									/>
									<ChartTooltipRow label="Frames" value={hoveredBar.frames} color={lineColor} />
									<ChartTooltipDivider />
									<ChartTooltipRow
										label="Requests"
										value={hoveredBar.bucket.requests}
										color={chart.primary}
									/>
									<ChartTooltipRow
										label="Peak active"
										value={hoveredBar.bucket.peakActive}
										color={chart.green}
									/>
								</div>
							</ChartTooltip>
						</div>
					) : null}
				</div>
			</ChartFrame>
		)
	}

	const geom = connGeom

	const hoveredBar = hoveredIdx !== null ? (geom.bars[hoveredIdx] ?? null) : null
	const tooltipLeft = hoveredBar
		? hoveredBar.centerX > width * 0.62
			? Math.max(8, hoveredBar.centerX - 196)
			: Math.min(width - 196, hoveredBar.centerX + 14)
		: 0

	return (
		<ChartFrame
			size="md"
			ariaLabel="Live gateway throughput and P95 latency over the last 5 minutes"
			legend={
				<ChartLegend
					shape="bar"
					items={[
						{ key: 'ok', label: 'Successful reqs', color: chart.primary },
						{ key: 'err', label: 'Errors (4xx/5xx)', color: chart.rose },
						{ key: 'p95', label: 'P95 latency (ms)', color: chart.teal },
					]}
				/>
			}
		>
			<div
				ref={containerRef}
				className="relative h-full w-full select-none"
				onMouseLeave={() => setHoveredIdx(null)}
			>
				<svg
					width={width}
					height={height}
					viewBox={`0 0 ${width} ${height}`}
					className="h-full w-full overflow-visible"
					role="img"
					aria-label="Throughput and latency timeline chart"
				>
					<defs>
						<linearGradient id={`lat-area-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0%" stopColor={withAlpha('chart-3', 0.22)} />
							<stop offset="100%" stopColor={withAlpha('chart-3', 0.01)} />
						</linearGradient>
					</defs>

					{geom.requestTicks.map((tick, idx) => {
						const ratio = geom.maxRequests > 0 ? tick / geom.maxRequests : 0
						const y = geom.plotBottom - ratio * geom.plotHeight
						const latTick = geom.latencyTicks[idx] ?? 0
						return (
							<g key={tick}>
								<line
									x1={geom.plotLeft}
									y1={y}
									x2={geom.plotLeft + geom.plotWidth}
									y2={y}
									stroke={chartAxis}
									strokeOpacity={CHART_TYPE.gridOpacity}
									strokeDasharray={CHART_TYPE.gridDash}
								/>
								<text
									x={geom.plotLeft - 8}
									y={y + 4}
									textAnchor="end"
									fill={chartAxis}
									fontSize="11"
									className="tabular-nums"
								>
									{tick}
								</text>
								<text
									x={geom.plotLeft + geom.plotWidth + 8}
									y={y + 4}
									textAnchor="start"
									fill={chart.teal}
									fillOpacity={0.85}
									fontSize="11"
									className="tabular-nums"
								>
									{latTick}ms
								</text>
							</g>
						)
					})}

					{geom.latencyAreaPath ? (
						<path d={geom.latencyAreaPath} fill={`url(#lat-area-${gradientId})`} />
					) : null}

					{geom.bars.map((bar) => {
						const isHovered = hoveredIdx === bar.index
						const slotW = geom.plotWidth / Math.max(1, geom.bars.length)
						return (
							<g key={bar.bucket.timestamp}>
								{isHovered ? (
									<rect
										x={bar.centerX - slotW / 2}
										y={geom.plotTop}
										width={slotW}
										height={geom.plotHeight}
										rx={4}
										fill={withAlpha('foreground', 0.05)}
									/>
								) : null}
								{bar.okHeight > 0 ? (
									<rect
										x={bar.x}
										y={bar.okY}
										width={bar.width}
										height={bar.okHeight}
										rx={bar.errHeight > 0 ? 1 : 3}
										fill={chart.primary}
										fillOpacity={isHovered ? 1 : 0.86}
									/>
								) : null}
								{bar.errHeight > 0 ? (
									<rect
										x={bar.x}
										y={bar.errY}
										width={bar.width}
										height={bar.errHeight}
										rx={2}
										fill={chart.rose}
										fillOpacity={isHovered ? 1 : 0.92}
									/>
								) : null}
								<rect
									x={bar.centerX - slotW / 2}
									y={geom.plotTop}
									width={slotW}
									height={geom.plotHeight}
									fill="transparent"
									className="cursor-crosshair"
									onMouseEnter={() => setHoveredIdx(bar.index)}
								/>
							</g>
						)
					})}

					{geom.latencyLinePath ? (
						<path
							d={geom.latencyLinePath}
							fill="none"
							stroke={chart.teal}
							strokeWidth={2}
							strokeLinecap="round"
							strokeLinejoin="round"
							className="pointer-events-none"
						/>
					) : null}

					{hoveredBar ? (
						<g className="pointer-events-none">
							<line
								x1={hoveredBar.centerX}
								y1={geom.plotTop}
								x2={hoveredBar.centerX}
								y2={geom.plotBottom}
								stroke={chartAxis}
								strokeOpacity={0.35}
								strokeWidth={1}
							/>
							<circle
								cx={hoveredBar.centerX}
								cy={hoveredBar.latencyY}
								r={4}
								fill={chart.teal}
								stroke="hsl(var(--basalt-card))"
								strokeWidth={2}
							/>
						</g>
					) : null}

					{geom.xLabels.map((lbl) => (
						<text
							key={lbl.index}
							x={lbl.x}
							y={height - 4}
							textAnchor={
								lbl.index === 0 ? 'start' : lbl.index === series.length - 1 ? 'end' : 'middle'
							}
							fill={chartAxis}
							fontSize="11"
							className="tabular-nums"
						>
							{lbl.label}
						</text>
					))}
				</svg>

				{hoveredBar ? (
					<div
						className="pointer-events-none absolute top-2 z-20"
						style={{ left: `${tooltipLeft}px` }}
					>
						<ChartTooltip>
							<p className="mb-2 font-mono text-basalt-xs font-semibold text-basalt-popover-foreground">
								{formatBucketClock(hoveredBar.bucket.timestamp)}
							</p>
							<div className="flex flex-col gap-1">
								<ChartTooltipRow
									label="Requests"
									value={hoveredBar.bucket.requests}
									color={chart.primary}
								/>
								<ChartTooltipRow
									label="Errors"
									value={hoveredBar.bucket.errors}
									color={chart.rose}
								/>
								<ChartTooltipRow
									label="WebSocket"
									value={hoveredBar.bucket.wsSessions}
									color={chart.purple}
								/>
								<ChartTooltipDivider />
								<ChartTooltipRow
									label="P95 latency"
									value={hoveredBar.bucket.p95LatencyMs}
									unit="ms"
									color={chart.teal}
								/>
								<ChartTooltipRow
									label="Peak active"
									value={hoveredBar.bucket.peakActive}
									color={chart.amber}
								/>
							</div>
						</ChartTooltip>
					</div>
				) : null}
			</div>
		</ChartFrame>
	)
}

export function ProtocolMixDonut({ protocols }: { protocols: readonly ProtocolTrafficStat[] }) {
	const [hoveredId, setHoveredId] = useState<string | null>(null)
	const radius = 44

	const donut = useMemo(
		() =>
			computeDonutSegments(
				protocols.map((item) => ({
					id: item.protocol,
					label: protocolLabel(item.protocol),
					value: item.requests,
					active: item.active,
					color: PROTOCOL_COLORS[item.protocol],
				})),
				radius,
			),
		[protocols],
	)

	const focused = donut.segments.find((s) => s.id === hoveredId) ?? null

	return (
		<div className="flex flex-col items-center gap-basalt-space-lg sm:flex-row">
			<div className="relative flex size-28 shrink-0 items-center justify-center">
				<svg
					viewBox="0 0 112 112"
					className="size-full -rotate-90"
					role="img"
					aria-label="Protocol traffic distribution"
				>
					<circle
						cx="56"
						cy="56"
						r={radius}
						fill="none"
						stroke="hsl(var(--basalt-muted))"
						strokeWidth="12"
					/>
					{donut.segments.map((seg) =>
						seg.value > 0 ? (
							<circle
								key={seg.id}
								cx="56"
								cy="56"
								r={radius}
								fill="none"
								stroke={seg.color}
								strokeWidth={hoveredId === seg.id ? 14 : 12}
								strokeDasharray={seg.dashArray}
								strokeDashoffset={seg.dashOffset}
								className="cursor-pointer transition-[stroke-width] duration-150"
								onMouseEnter={() => setHoveredId(seg.id)}
								onMouseLeave={() => setHoveredId(null)}
							/>
						) : null,
					)}
				</svg>
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
					<span className="text-basalt-lg font-semibold tabular-nums leading-none text-basalt-foreground">
						{focused ? focused.value : donut.total}
					</span>
					<span className="mt-1 text-basalt-xs text-basalt-muted-foreground">
						{focused ? `${focused.label} ${focused.percent}%` : '5m reqs'}
					</span>
				</div>
			</div>

			<div className="flex w-full min-w-0 flex-1 flex-col gap-basalt-space-sm">
				{donut.segments.map((seg) => (
					<div
						key={seg.id}
						onMouseEnter={() => setHoveredId(seg.id)}
						onMouseLeave={() => setHoveredId(null)}
						className="flex items-center justify-between gap-basalt-space-sm rounded-basalt-sm p-basalt-space-sm text-basalt-sm transition-colors hover:bg-basalt-secondary/60"
					>
						<span className="flex min-w-0 items-center gap-basalt-space-sm">
							<span
								className="size-2 shrink-0 rounded-basalt-full"
								style={{ backgroundColor: seg.color }}
							/>
							<span className="truncate font-medium text-basalt-foreground">{seg.label}</span>
							{seg.active > 0 ? (
								<Badge tone="success" dot>
									{seg.active}
								</Badge>
							) : null}
						</span>
						<span className="shrink-0 tabular-nums text-basalt-muted-foreground">
							<strong className="font-semibold text-basalt-foreground">{seg.value}</strong>
							<span className="ml-1 text-basalt-xs">({seg.percent}%)</span>
						</span>
					</div>
				))}
			</div>
		</div>
	)
}

export function StatusMixBar({ statuses }: { statuses: readonly StatusTrafficStat[] }) {
	const dist = useMemo(() => computeStatusDistribution(statuses), [statuses])

	return (
		<div className="flex flex-col gap-basalt-space-sm">
			<div className="flex items-center justify-between text-basalt-xs text-basalt-muted-foreground">
				<span className="font-medium text-basalt-foreground">Response status mix</span>
				<span className="tabular-nums">{dist.total} completed</span>
			</div>
			<div
				className="flex h-2 w-full overflow-hidden rounded-basalt-full bg-basalt-muted"
				role="img"
				aria-label="Response status code distribution"
			>
				{dist.items.map((item) =>
					item.count > 0 ? (
						<div
							key={item.bucket}
							style={{
								width: `${Math.max(item.percent, 2)}%`,
								backgroundColor: STATUS_COLORS[item.bucket],
							}}
							title={`${item.label}: ${item.count} (${item.percent}%)`}
						/>
					) : null,
				)}
			</div>
			<div className="grid min-w-0 grid-cols-2 gap-x-basalt-layout gap-y-basalt-space-sm pt-1">
				{dist.items.map((item) => (
					<div
						key={item.bucket}
						className="flex min-w-0 items-center justify-between gap-basalt-space-sm text-basalt-xs"
					>
						<span className="flex min-w-0 items-center gap-basalt-space-sm text-basalt-muted-foreground">
							<span
								className="size-2 shrink-0 rounded-basalt-full"
								style={{ backgroundColor: STATUS_COLORS[item.bucket] }}
							/>
							{item.label}
						</span>
						<span className="shrink-0 font-medium tabular-nums text-basalt-foreground">
							{item.count}
						</span>
					</div>
				))}
			</div>
		</div>
	)
}

export function LiveTopologyMap({ snapshot }: { snapshot: AdminLiveTelemetryResponse }) {
	const topo = useMemo(() => computeTopologyModel(snapshot), [snapshot])
	const callers = topo.callers
	const routes = topo.routes
	const rowCount = Math.max(callers.length, routes.length, 1)
	const svgHeight = Math.max(150, rowCount * 46)
	const centerY = svgHeight / 2

	const activeCallerWs = new Set(topo.activeLinks.filter((l) => l.hasWs).map((l) => l.owner))
	const activeRouteWs = new Set(topo.activeLinks.filter((l) => l.hasWs).map((l) => l.targetId))

	const laneY = (idx: number, total: number) => {
		if (total <= 1) return centerY
		const pad = 26
		const span = svgHeight - pad * 2
		return pad + (idx / (total - 1)) * span
	}

	return (
		<div className="grid min-w-0 grid-cols-1 items-center gap-basalt-layout-sm md:grid-cols-[minmax(0,1fr)_88px_minmax(196px,220px)_88px_minmax(0,1fr)]">
			{/* Left: Callers */}
			<div className="flex min-w-0 flex-col gap-basalt-space-sm">
				<span className="text-basalt-xs font-semibold uppercase tracking-wider text-basalt-muted-foreground">
					Callers ({callers.length})
				</span>
				{callers.length === 0 ? (
					<div className="rounded-basalt-md border border-dashed border-basalt-border p-basalt-card-sm text-basalt-xs text-basalt-muted-foreground">
						No API keys configured
					</div>
				) : (
					callers.map((caller) => (
						<div
							key={caller.id}
							className={`flex min-w-0 items-center justify-between gap-basalt-space-sm rounded-basalt-md border px-basalt-card-sm py-basalt-space-lg transition-colors ${
								caller.isLive
									? 'border-basalt-primary/50 bg-basalt-secondary/70'
									: 'border-basalt-border bg-basalt-secondary/30'
							}`}
						>
							<div className="min-w-0 flex-1">
								<CallerRichIdentity
									owner={caller.label}
									subtitle={caller.sublabel}
									size={24}
									showDescription={false}
									showLinks={false}
								/>
							</div>
							{caller.active > 0 ? (
								<Badge tone="success" dot className="shrink-0">
									{caller.active}
								</Badge>
							) : (
								<span className="shrink-0 text-basalt-xs tabular-nums text-basalt-muted-foreground">
									idle
								</span>
							)}
						</div>
					))
				)}
			</div>

			{/* Left Bezier Connectors (md+) */}
			<svg
				viewBox={`0 0 88 ${svgHeight}`}
				className="hidden h-full w-full overflow-visible md:block"
				style={{ height: `${svgHeight}px` }}
				aria-hidden="true"
			>
				{callers.map((caller, idx) => {
					const y = laneY(idx, callers.length)
					const d = `M 0 ${y} C 44 ${y}, 44 ${centerY}, 88 ${centerY}`
					const strokeColor = caller.isLive
						? activeCallerWs.has(caller.id)
							? chart.purple
							: chart.teal
						: 'hsl(var(--basalt-border))'
					return (
						<g key={caller.id}>
							<path
								d={d}
								fill="none"
								stroke={strokeColor}
								strokeWidth={caller.isLive ? 2.2 : 1.25}
								strokeOpacity={caller.isLive ? 0.35 : 0.8}
							/>
							{caller.isLive ? (
								<path
									d={d}
									fill="none"
									stroke={strokeColor}
									strokeWidth={2.5}
									strokeLinecap="round"
									className="larky-flow-active"
								/>
							) : null}
						</g>
					)
				})}
			</svg>

			{/* Center Hub: Larky Identity Gateway */}
			<div className="flex min-w-0 flex-col items-center gap-basalt-space-sm rounded-basalt-lg border border-basalt-border bg-basalt-secondary/60 px-basalt-space-lg py-basalt-space-lg text-center shadow-basalt-control">
				<div className="flex items-center gap-basalt-space-sm">
					<LarkyLogo size={22} />
					<span className="text-basalt-md font-semibold text-basalt-foreground">Larky Core</span>
				</div>
				<Badge tone={snapshot.summary.activeTotal > 0 ? 'success' : 'neutral'} dot>
					{snapshot.summary.activeTotal > 0
						? `${snapshot.summary.activeTotal} active live`
						: 'Standby · Ready'}
				</Badge>
				<div className="mt-1 grid min-w-0 w-full grid-cols-2 gap-basalt-space-sm border-t border-basalt-border pt-basalt-space-sm text-basalt-xs">
					<div className="flex min-w-0 flex-col">
						<span className="text-basalt-muted-foreground">Inbound</span>
						<span className="font-medium tabular-nums text-basalt-foreground">
							{formatBytes(snapshot.summary.totalBytesIn)}
						</span>
					</div>
					<div className="flex min-w-0 flex-col">
						<span className="text-basalt-muted-foreground">Outbound</span>
						<span className="font-medium tabular-nums text-basalt-foreground">
							{formatBytes(snapshot.summary.totalBytesOut)}
						</span>
					</div>
				</div>
				<p className="text-basalt-xs tabular-nums text-basalt-muted-foreground">
					MI Cache: {snapshot.runtime.tokenCacheEntries} · RSS {snapshot.runtime.rssMb} MB
				</p>
			</div>

			{/* Right Bezier Connectors (md+) */}
			<svg
				viewBox={`0 0 88 ${svgHeight}`}
				className="hidden h-full w-full overflow-visible md:block"
				style={{ height: `${svgHeight}px` }}
				aria-hidden="true"
			>
				{routes.map((route, idx) => {
					const y = laneY(idx, routes.length)
					const d = `M 0 ${centerY} C 44 ${centerY}, 44 ${y}, 88 ${y}`
					const strokeColor = route.isLive
						? activeRouteWs.has(route.id)
							? chart.purple
							: chart.primary
						: 'hsl(var(--basalt-border))'
					return (
						<g key={route.id}>
							<path
								d={d}
								fill="none"
								stroke={strokeColor}
								strokeWidth={route.isLive ? 2.2 : 1.25}
								strokeOpacity={route.isLive ? 0.35 : 0.8}
							/>
							{route.isLive ? (
								<path
									d={d}
									fill="none"
									stroke={strokeColor}
									strokeWidth={2.5}
									strokeLinecap="round"
									className="larky-flow-active"
								/>
							) : null}
						</g>
					)
				})}
			</svg>

			{/* Right: Upstream Models or Routes */}
			<div className="flex min-w-0 flex-col gap-basalt-space-sm">
				<span className="text-basalt-xs font-semibold uppercase tracking-wider text-basalt-muted-foreground">
					{topo.targetKind === 'models' ? 'Observed Models' : 'Upstream Routes'} ({routes.length})
				</span>
				{routes.length === 0 ? (
					<div className="rounded-basalt-md border border-dashed border-basalt-border p-basalt-card-sm text-basalt-xs text-basalt-muted-foreground">
						No model routes configured
					</div>
				) : (
					routes.map((route) => (
						<div
							key={route.id}
							className={`flex min-w-0 items-center justify-between gap-basalt-space-sm rounded-basalt-md border px-basalt-card-sm py-basalt-space-lg transition-colors ${
								route.isLive
									? 'border-basalt-primary/50 bg-basalt-secondary/70'
									: 'border-basalt-border bg-basalt-secondary/30'
							}`}
						>
							<div className="min-w-0 flex-1">
								<p className="truncate text-basalt-sm font-medium text-basalt-foreground">
									{route.label}
								</p>
								<div className="mt-1 flex min-w-0 items-center gap-basalt-space-sm">
									<Code className="min-w-0 max-w-full truncate">{route.sublabel}</Code>
								</div>
							</div>
							{route.active > 0 ? (
								<Badge tone="success" dot className="shrink-0">
									{route.active}
								</Badge>
							) : (
								<span className="shrink-0 text-basalt-xs tabular-nums text-basalt-muted-foreground">
									{route.requests} req
								</span>
							)}
						</div>
					))
				)}
			</div>
		</div>
	)
}
