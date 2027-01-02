import type { AuditLogEntry, GatewaySettings } from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { Code } from '@nocoo/basalt/components/code'
import { DataTable, type DataTableColumn } from '@nocoo/basalt/components/data-table'
import { Empty } from '@nocoo/basalt/components/empty'
import { Field } from '@nocoo/basalt/components/field'
import { Input } from '@nocoo/basalt/components/input'
import { InputGroup } from '@nocoo/basalt/components/input-group'
import { LayerCard } from '@nocoo/basalt/components/layer-card'
import { PageHeader } from '@nocoo/basalt/components/page-header'
import { SectionRule } from '@nocoo/basalt/components/section-rule'
import { SegmentControl } from '@nocoo/basalt/components/segment-control'
import { TagBadge } from '@nocoo/basalt/components/tag-badge'
import { toast } from '@nocoo/basalt/components/toast'
import { RefreshCw, Search, X } from '@nocoo/basalt/icons'
import { useCallback, useEffect, useState } from 'react'

import { CallerBadge } from '../components/CallerIdentity.tsx'
import { fetchAuditLogs, updateSettings } from '../services/admin-api.ts'
import { formatResolvedModel } from '../viewmodels/live.state.ts'

function statusTone(code: number): 'success' | 'warning' | 'danger' | 'neutral' {
	if (code >= 500) return 'danger'
	if (code >= 400) return 'warning'
	if (code >= 100 && code < 400) return 'success'
	return 'neutral'
}

export function AuditLogsView({
	settings,
	onSettingsChanged,
}: {
	settings: GatewaySettings
	onSettingsChanged: () => void
}) {
	const [logs, setLogs] = useState<AuditLogEntry[]>([])
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [ownerQuery, setOwnerQuery] = useState('')
	const [debouncedOwner, setDebouncedOwner] = useState('')
	const [protocolFilter, setProtocolFilter] = useState<'all' | 'http' | 'ws'>('all')
	const [statusFilter, setStatusFilter] = useState<'all' | 'errors'>('all')

	const [retentionText, setRetentionText] = useState(String(settings.auditLogRetention))
	const [savingSettings, setSavingSettings] = useState(false)

	useEffect(() => {
		setRetentionText(String(settings.auditLogRetention))
	}, [settings.auditLogRetention])

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedOwner(ownerQuery.trim()), 300)
		return () => clearTimeout(timer)
	}, [ownerQuery])

	const load = useCallback(async () => {
		setLoading(true)
		setError('')
		try {
			const res = await fetchAuditLogs({
				owner: debouncedOwner || undefined,
				isWebSocket: protocolFilter === 'all' ? undefined : protocolFilter === 'ws',
				statusMin: statusFilter === 'errors' ? 400 : undefined,
				limit: 150,
			})
			setLogs(res.logs)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to load audit logs')
		} finally {
			setLoading(false)
		}
	}, [debouncedOwner, protocolFilter, statusFilter])

	useEffect(() => {
		void load()
	}, [load])

	const handleSaveRetention = async () => {
		const parsed = Number(retentionText.trim())
		if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50_000) {
			toast.danger('Retention must be an integer between 1 and 50000')
			return
		}
		setSavingSettings(true)
		try {
			await updateSettings({ auditLogRetention: parsed })
			toast.success(`Updated SQLite audit retention to ${parsed} rows`)
			onSettingsChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to save retention')
		} finally {
			setSavingSettings(false)
		}
	}

	const columns: DataTableColumn<AuditLogEntry>[] = [
		{
			id: 'timestamp',
			header: 'Timestamp',
			accessor: (row) => (
				<span
					className="whitespace-nowrap tabular-nums text-basalt-muted-foreground"
					title={new Date(row.timestamp).toLocaleString()}
				>
					{new Date(row.timestamp).toLocaleString(undefined, {
						month: 'short',
						day: 'numeric',
						hour: '2-digit',
						minute: '2-digit',
						second: '2-digit',
					})}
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
				<span className="flex items-center gap-basalt-space-sm">
					<TagBadge
						name={row.isWebSocket ? 'WS' : row.method}
						color={row.isWebSocket ? 'violet' : 'slate'}
					/>
					<Code className="max-w-48 truncate" title={row.path}>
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
			accessor: (row) => (
				<div className="flex flex-col items-start gap-basalt-space-sm">
					<Badge tone={statusTone(row.statusCode)}>{row.statusCode}</Badge>
					{row.errorCode ? (
						<span
							className="max-w-28 truncate text-basalt-xs text-basalt-muted-foreground"
							title={row.errorCode}
						>
							{row.errorCode}
						</span>
					) : null}
				</div>
			),
			sortValue: (row) => row.statusCode,
		},
		{
			id: 'latency',
			header: 'Upstream / Total',
			textAlign: 'end',
			accessor: (row) => (
				<span className="tabular-nums text-basalt-muted-foreground">
					{row.upstreamLatencyMs} / {row.totalMs} ms
				</span>
			),
			sortValue: (row) => row.totalMs,
		},
	]

	return (
		<div className="flex flex-col gap-basalt-layout-lg">
			<PageHeader
				title="Audit & Settings"
				description="Sanitized metadata-only request logs (zero keys, tokens, prompts, or audio bytes persisted)."
				actions={
					<Button
						variant="outline"
						size="sm"
						icon={<RefreshCw />}
						onClick={() => void load()}
						loading={loading}
					>
						Refresh
					</Button>
				}
				filters={
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-basalt-space-sm">
						<InputGroup className="w-full sm:w-56">
							<InputGroup.Addon align="start">
								<Search />
							</InputGroup.Addon>
							<InputGroup.Input
								aria-label="Filter by owner"
								placeholder="Filter exact owner..."
								value={ownerQuery}
								onChange={(e) => setOwnerQuery(e.target.value)}
							/>
							{ownerQuery ? (
								<InputGroup.Button
									size="icon-sm"
									aria-label="Clear owner filter"
									onClick={() => setOwnerQuery('')}
								>
									<X />
								</InputGroup.Button>
							) : null}
						</InputGroup>
						<SegmentControl
							className="max-w-full"
							aria-label="Filter by protocol"
							value={protocolFilter}
							onValueChange={(v) => setProtocolFilter(v as 'all' | 'http' | 'ws')}
							allOption={{ value: 'all', label: 'All' }}
							options={[
								{ value: 'http', label: 'HTTP' },
								{ value: 'ws', label: 'WebSocket' },
							]}
						/>
						<SegmentControl
							className="max-w-full"
							aria-label="Filter by status"
							value={statusFilter}
							onValueChange={(v) => setStatusFilter(v as 'all' | 'errors')}
							allOption={{ value: 'all', label: 'All' }}
							options={[{ value: 'errors', label: 'Errors (4xx/5xx)' }]}
						/>
					</div>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Could not load audit logs"
					description={error}
					action={<Banner.Action onClick={() => void load()}>Retry</Banner.Action>}
				/>
			) : null}

			<LayerCard>
				<LayerCard.Header divided>
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>Requests</LayerCard.Title>
						<Badge>{logs.length}</Badge>
					</div>
				</LayerCard.Header>
				<DataTable
					edge="attached"
					density="compact"
					pageSize={25}
					aria-label="Gateway audit logs"
					data={logs}
					columns={columns}
					loading={loading}
					empty={
						<Empty
							size="sm"
							title="No matching audit entries"
							description="Try clearing owner, protocol, or status filters."
						/>
					}
				/>
			</LayerCard>

			<SectionRule title="Settings" />

			<LayerCard>
				<LayerCard.Header divided>
					<div className="flex min-w-0 flex-col gap-basalt-space-sm">
						<LayerCard.Title>Audit retention</LayerCard.Title>
						<LayerCard.Description>
							Caps SQLite audit_logs row count automatically after each write; stdout JSON logs
							remain unaffected.
						</LayerCard.Description>
					</div>
				</LayerCard.Header>
				<LayerCard.Body className="flex flex-wrap items-end gap-basalt-layout-sm">
					<Field label="Max Stored Audit Rows" hint="1 – 50,000 rows" className="w-full sm:w-56">
						<Input
							inputMode="numeric"
							value={retentionText}
							onChange={(e) => setRetentionText(e.target.value)}
						/>
					</Field>
					<Button loading={savingSettings} onClick={() => void handleSaveRetention()}>
						Save Retention
					</Button>
				</LayerCard.Body>
			</LayerCard>
		</div>
	)
}
