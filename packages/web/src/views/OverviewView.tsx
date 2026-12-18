import type { AdminOverviewResponse, AuditLogEntry } from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { Code } from '@nocoo/basalt/components/code'
import { DataTable, type DataTableColumn } from '@nocoo/basalt/components/data-table'
import { DescriptionList } from '@nocoo/basalt/components/description-list'
import { Empty } from '@nocoo/basalt/components/empty'
import { LayerCard } from '@nocoo/basalt/components/layer-card'
import { PageHeader } from '@nocoo/basalt/components/page-header'
import { SectionRule } from '@nocoo/basalt/components/section-rule'
import { StatCard, StatGrid } from '@nocoo/basalt/components/stat-card'
import { TagBadge } from '@nocoo/basalt/components/tag-badge'
import { Activity, AlertTriangle, Cpu, KeyRound, RefreshCw, ShieldCheck } from '@nocoo/basalt/icons'

import { CallerBadge } from '../components/CallerIdentity.tsx'
import { formatResolvedModel } from '../viewmodels/live.state.ts'
import type { AdminRoute } from '../viewmodels/navigation.state.ts'
import {
	buildObservedModelRows,
	buildOverviewMetrics,
	formatUptime,
} from '../viewmodels/overview.state.ts'

const METRIC_ICONS = {
	models: Cpu,
	keys: KeyRound,
	ips: ShieldCheck,
	traffic: Activity,
} as const

const LOADING_STAT_TITLES = [
	'Active Model Routes',
	'Active API Keys',
	'Global IP Rules',
	'Recent Requests',
] as const

function statusTone(status: number): 'success' | 'warning' | 'danger' | 'neutral' {
	if (status >= 500) return 'danger'
	if (status >= 400) return 'warning'
	if (status >= 100 && status < 400) return 'success'
	return 'neutral'
}

export function OverviewView({
	overview,
	loading,
	error,
	onRefresh,
	onNavigate,
}: {
	overview: AdminOverviewResponse | null
	loading: boolean
	error: string
	onRefresh: () => void
	onNavigate: (route: AdminRoute) => void
}) {
	const metrics = overview ? buildOverviewMetrics(overview) : []
	const observedModels = overview ? buildObservedModelRows(overview.observedModels ?? []) : []
	const secretEntries = overview ? Object.entries(overview.envSecretStatus) : []
	const missingEnvSecrets = secretEntries.filter(([, present]) => !present).map(([name]) => name)

	const logColumns: DataTableColumn<AuditLogEntry>[] = [
		{
			id: 'timestamp',
			header: 'Time',
			accessor: (row) => (
				<span className="tabular-nums text-basalt-muted-foreground">
					{new Date(row.timestamp).toLocaleTimeString()}
				</span>
			),
			sortValue: (row) => row.timestamp,
		},
		{
			id: 'owner',
			header: 'Owner',
			accessor: (row) =>
				row.owner ? (
					<CallerBadge owner={row.owner} />
				) : (
					<span className="text-basalt-muted-foreground">—</span>
				),
			sortValue: (row) => row.owner ?? '',
		},
		{
			id: 'route',
			header: 'Route',
			accessor: (row) =>
				row.routeId ? (
					<Code>{row.routeId}</Code>
				) : (
					<span className="text-basalt-muted-foreground">—</span>
				),
			sortValue: (row) => row.routeId ?? '',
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
			id: 'request',
			header: 'Request',
			accessor: (row) => (
				<span className="flex items-center gap-basalt-space-xs">
					<TagBadge
						name={row.isWebSocket ? 'WS' : row.method}
						color={row.isWebSocket ? 'violet' : 'slate'}
					/>
					<Code className="max-w-36 truncate" title={row.path}>
						{row.path}
					</Code>
				</span>
			),
			sortValue: (row) => row.path,
		},
		{
			id: 'sourceIp',
			header: 'Source IP',
			accessor: (row) => <span className="tabular-nums">{row.sourceIp}</span>,
			sortValue: (row) => row.sourceIp,
		},
		{
			id: 'status',
			header: 'Status',
			accessor: (row) => <Badge tone={statusTone(row.statusCode)}>{row.statusCode}</Badge>,
			sortValue: (row) => row.statusCode,
		},
		{
			id: 'latency',
			header: 'Total',
			textAlign: 'end',
			accessor: (row) => <span className="tabular-nums">{row.totalMs} ms</span>,
			sortValue: (row) => row.totalMs,
		},
	]

	return (
		<div className="flex flex-col gap-basalt-layout-lg">
			<PageHeader
				title="Overview"
				description="Azure AI identity-translating gateway backed by SQLite."
				actions={
					<Button
						variant="outline"
						size="sm"
						icon={<RefreshCw />}
						onClick={onRefresh}
						loading={loading}
					>
						Refresh
					</Button>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Failed to load gateway overview"
					description={error}
					action={<Banner.Action onClick={onRefresh}>Retry</Banner.Action>}
				/>
			) : null}

			{missingEnvSecrets.length > 0 ? (
				<Banner
					tone="warning"
					icon={<AlertTriangle className="size-basalt-icon-lg" />}
					title="Missing upstream environment secrets"
					description={`Routes reference unset environment variables: ${missingEnvSecrets.join(', ')}.`}
					action={
						<Banner.Action variant="secondary" onClick={() => onNavigate('models')}>
							Inspect Models
						</Banner.Action>
					}
				/>
			) : null}

			<StatGrid>
				{overview
					? metrics.map((item) => {
							const Icon = METRIC_ICONS[item.id as keyof typeof METRIC_ICONS] ?? Activity
							return (
								<StatCard
									key={item.id}
									title={item.title}
									value={item.value}
									subtitle={item.subtitle}
									icon={<Icon className="size-basalt-icon-lg" />}
								/>
							)
						})
					: LOADING_STAT_TITLES.map((title) => <StatCard key={title} title={title} loading />)}
			</StatGrid>

			{overview ? (
				<div className="grid gap-basalt-layout xl:grid-cols-3">
					<LayerCard className="xl:col-span-2">
						<LayerCard.Header
							divided
							className="flex flex-wrap items-center justify-between gap-basalt-space-md"
						>
							<div>
								<LayerCard.Title>Runtime</LayerCard.Title>
								<LayerCard.Description>
									Live gateway posture and control shortcuts.
								</LayerCard.Description>
							</div>
							<div className="flex flex-wrap gap-basalt-space-sm">
								<Button variant="outline" size="sm" onClick={() => onNavigate('live')}>
									Live Traffic
								</Button>
								<Button variant="outline" size="sm" onClick={() => onNavigate('models')}>
									Models
								</Button>
								<Button variant="outline" size="sm" onClick={() => onNavigate('keys')}>
									Keys
								</Button>
								<Button variant="outline" size="sm" onClick={() => onNavigate('ips')}>
									IP Rules
								</Button>
							</div>
						</LayerCard.Header>
						<LayerCard.Body>
							<DescriptionList columns={3}>
								<DescriptionList.Item term="Version">
									<span className="tabular-nums">v{overview.version}</span>
								</DescriptionList.Item>
								<DescriptionList.Item term="Uptime">
									<span className="tabular-nums">{formatUptime(overview.uptimeSeconds)}</span>
								</DescriptionList.Item>
								<DescriptionList.Item term="Detected IP">
									<Code>{overview.clientIp}</Code>
								</DescriptionList.Item>
								<DescriptionList.Item term="IP Policy">
									<Badge tone={overview.settings.enforceIpAllowlist ? 'success' : 'warning'} dot>
										{overview.settings.enforceIpAllowlist ? 'Enforced' : 'Relaxed'}
									</Badge>
								</DescriptionList.Item>
								<DescriptionList.Item term="Proxy Headers">
									{overview.settings.trustProxyHeaders ? 'Trusted' : 'Direct socket'}
								</DescriptionList.Item>
								<DescriptionList.Item term="Audit Retention">
									<span className="tabular-nums">
										{overview.settings.auditLogRetention.toLocaleString()} rows
									</span>
								</DescriptionList.Item>
							</DescriptionList>
						</LayerCard.Body>
					</LayerCard>

					<LayerCard>
						<LayerCard.Header divided>
							<div className="flex min-w-0 flex-col gap-0.5">
								<LayerCard.Title>Upstream Secrets</LayerCard.Title>
								<LayerCard.Description>Environment bindings for MaaS routes.</LayerCard.Description>
							</div>
						</LayerCard.Header>
						<LayerCard.Body>
							{secretEntries.length === 0 ? (
								<Empty
									size="sm"
									title="No env secrets bound"
									description="Configured routes use Entra Managed Identity."
								/>
							) : (
								<div className="flex flex-col gap-basalt-space-sm">
									{secretEntries.map(([name, present]) => (
										<div
											key={name}
											className="flex items-center justify-between gap-basalt-space-sm"
										>
											<Code className="min-w-0 truncate" title={name}>
												{name}
											</Code>
											<Badge className="shrink-0" tone={present ? 'success' : 'danger'} dot>
												{present ? 'Set' : 'Missing'}
											</Badge>
										</div>
									))}
								</div>
							)}
						</LayerCard.Body>
					</LayerCard>
				</div>
			) : null}

			{overview ? (
				<>
					<SectionRule
						title="Requested & Executed Models (24h)"
						actions={
							<Button variant="ghost" size="sm" onClick={() => onNavigate('models')}>
								Manage mappings
							</Button>
						}
					/>
					<LayerCard>
						<LayerCard.Header
							divided
							className="flex items-center justify-between gap-basalt-space-md"
						>
							<div className="flex items-center gap-basalt-space-sm">
								<LayerCard.Title>Model Breakdown</LayerCard.Title>
								<Badge>{observedModels.length}</Badge>
							</div>
							<span className="text-basalt-xs text-basalt-muted-foreground">
								Resolved from mapped &amp; upstream model telemetry
							</span>
						</LayerCard.Header>
						<LayerCard.Body>
							{observedModels.length === 0 ? (
								<Empty
									size="sm"
									title="No model activity in the last 24h"
									description="Actual models (e.g. MAI-Transcribe-2.5, mai-transcribe-2-streaming) appear here as traffic flows."
								/>
							) : (
								<div className="grid gap-basalt-space-md md:grid-cols-2">
									{observedModels.map((item) => (
										<div
											key={`${item.routeId ?? 'unknown'}-${item.model}`}
											className="flex flex-col gap-basalt-space-xs rounded-basalt-md border border-basalt-border p-basalt-space-sm"
										>
											<div className="flex items-center justify-between gap-basalt-space-sm">
												<div className="flex min-w-0 items-center gap-1.5">
													<TagBadge name={item.model} color="blue" />
													{item.routeId ? <Code>{item.routeId}</Code> : null}
												</div>
												<span className="shrink-0 text-basalt-sm font-medium text-basalt-foreground tabular-nums">
													{item.requests24h} req ({item.sharePct}%)
												</span>
											</div>
											<div className="h-1.5 w-full overflow-hidden rounded-full bg-basalt-muted">
												<div
													className="h-full rounded-full bg-basalt-primary transition-all"
													style={{ width: `${Math.max(4, Math.min(100, item.sharePct))}%` }}
												/>
											</div>
											<div className="flex flex-wrap items-center justify-between gap-basalt-space-xs text-basalt-xs text-basalt-muted-foreground tabular-nums">
												<div className="flex items-center gap-1.5">
													{item.wsRequests24h > 0 ? (
														<TagBadge name={`WS ${item.wsRequests24h}`} color="violet" />
													) : null}
													{item.httpRequests24h > 0 ? (
														<TagBadge name={`HTTP ${item.httpRequests24h}`} color="slate" />
													) : null}
												</div>
												<span>
													{item.avgLatencyMs}ms avg · {item.errorRatePct} err
												</span>
											</div>
										</div>
									))}
								</div>
							)}
						</LayerCard.Body>
					</LayerCard>
				</>
			) : null}

			<SectionRule
				title="Recent Gateway Traffic"
				actions={
					<Button variant="ghost" size="sm" onClick={() => onNavigate('logs')}>
						View all logs
					</Button>
				}
			/>

			<LayerCard>
				<LayerCard.Header divided className="flex items-center justify-between gap-basalt-space-md">
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>Recent requests</LayerCard.Title>
						<Badge>{overview?.recentLogs.length ?? 0}</Badge>
					</div>
				</LayerCard.Header>
				<DataTable
					edge="attached"
					density="compact"
					aria-label="Recent audit logs"
					data={overview?.recentLogs ?? []}
					columns={logColumns}
					loading={loading && !overview}
					empty={
						<Empty
							size="sm"
							title="No gateway requests yet"
							description="Proxy requests through configured routes will appear here."
						/>
					}
				/>
			</LayerCard>
		</div>
	)
}
