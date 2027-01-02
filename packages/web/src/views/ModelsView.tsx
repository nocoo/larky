import {
	formatModelDisplayName,
	type GatewayProtocol,
	type GatewayRoute,
	type ObservedModelStat,
} from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { Checkbox } from '@nocoo/basalt/components/checkbox'
import { Code } from '@nocoo/basalt/components/code'
import { ConfirmDialog } from '@nocoo/basalt/components/confirm-dialog'
import { DataTable, type DataTableColumn } from '@nocoo/basalt/components/data-table'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@nocoo/basalt/components/dialog'
import { Empty } from '@nocoo/basalt/components/empty'
import { Field } from '@nocoo/basalt/components/field'
import { Input } from '@nocoo/basalt/components/input'
import { InputGroup } from '@nocoo/basalt/components/input-group'
import { Label } from '@nocoo/basalt/components/label'
import { LayerCard } from '@nocoo/basalt/components/layer-card'
import { PageHeader } from '@nocoo/basalt/components/page-header'
import { SectionRule } from '@nocoo/basalt/components/section-rule'
import { SegmentControl } from '@nocoo/basalt/components/segment-control'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@nocoo/basalt/components/select'
import { Switch } from '@nocoo/basalt/components/switch'
import { TagBadge } from '@nocoo/basalt/components/tag-badge'
import { Textarea } from '@nocoo/basalt/components/textarea'
import { toast } from '@nocoo/basalt/components/toast'
import { Pencil, Plus, Search, Trash2, X } from '@nocoo/basalt/icons'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { RowActions } from '../components/RowActions.tsx'
import { createRoute, deleteRoute, fetchRoutes, updateRoute } from '../services/admin-api.ts'
import {
	buildRouteInputFromDraft,
	createEmptyRouteDraft,
	describeAuthSummary,
	filterRoutes,
	formatProtocolShortLabel,
	type RouteAuthFilter,
	type RouteDraft,
	routeToDraft,
} from '../viewmodels/models.state.ts'

const ALL_PROTOCOLS: Array<{ id: GatewayProtocol; label: string }> = [
	{ id: 'rest', label: 'JSON REST' },
	{ id: 'sse', label: 'SSE Stream' },
	{ id: 'multipart', label: 'Multipart' },
	{ id: 'websocket', label: 'WebSocket' },
]

export function ModelsView({ onChanged }: { onChanged: () => void }) {
	const [routes, setRoutes] = useState<GatewayRoute[]>([])
	const [envSecretStatus, setEnvSecretStatus] = useState<Record<string, boolean>>({})
	const [observedModels, setObservedModels] = useState<ObservedModelStat[]>([])
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [query, setQuery] = useState('')
	const [authFilter, setAuthFilter] = useState<RouteAuthFilter>('all')

	const [editorOpen, setEditorOpen] = useState(false)
	const [editingId, setEditingId] = useState<string | null>(null)
	const [draft, setDraft] = useState<RouteDraft>(createEmptyRouteDraft)
	const [formError, setFormError] = useState('')
	const [saving, setSaving] = useState(false)

	const [deleteTarget, setDeleteTarget] = useState<GatewayRoute | null>(null)
	const [deleting, setDeleting] = useState(false)
	const [togglingId, setTogglingId] = useState<string | null>(null)

	const load = useCallback(async () => {
		setLoading(true)
		setError('')
		try {
			const res = await fetchRoutes()
			setRoutes(res.routes)
			setEnvSecretStatus(res.envSecretStatus)
			setObservedModels(res.observedModels ?? [])
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to load routes')
		} finally {
			setLoading(false)
		}
	}, [])

	useEffect(() => {
		void load()
	}, [load])

	const filtered = useMemo(
		() => filterRoutes(routes, query, authFilter),
		[routes, query, authFilter],
	)

	const observedByRoute = useMemo(() => {
		const map = new Map<string, ObservedModelStat[]>()
		for (const item of observedModels) {
			if (!item.routeId) continue
			const list = map.get(item.routeId) ?? []
			list.push(item)
			map.set(item.routeId, list)
		}
		return map
	}, [observedModels])

	const openCreate = () => {
		setEditingId(null)
		setDraft(createEmptyRouteDraft())
		setFormError('')
		setEditorOpen(true)
	}

	const openEdit = (route: GatewayRoute) => {
		setEditingId(route.id)
		setDraft(routeToDraft(route))
		setFormError('')
		setEditorOpen(true)
	}

	const handleSave = async () => {
		const built = buildRouteInputFromDraft(draft)
		if (!built.ok) {
			setFormError(built.error)
			return
		}
		setSaving(true)
		setFormError('')
		try {
			if (editingId) {
				await updateRoute(editingId, built.value)
				toast.success(`Updated model route "${built.value.name}"`)
			} else {
				await createRoute(built.value)
				toast.success(`Created model route "${built.value.name}"`)
			}
			setEditorOpen(false)
			await load()
			onChanged()
		} catch (err) {
			setFormError(err instanceof Error ? err.message : 'Failed to save route')
		} finally {
			setSaving(false)
		}
	}

	const handleToggleEnabled = async (route: GatewayRoute, enabled: boolean) => {
		setTogglingId(route.id)
		try {
			await updateRoute(route.id, { enabled })
			setRoutes((prev) => prev.map((r) => (r.id === route.id ? { ...r, enabled } : r)))
			toast.success(enabled ? `Enabled ${route.prefix}` : `Disabled ${route.prefix}`)
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to update route')
		} finally {
			setTogglingId(null)
		}
	}

	const handleDelete = async () => {
		if (!deleteTarget) return
		setDeleting(true)
		try {
			await deleteRoute(deleteTarget.id)
			toast.success(`Deleted route "${deleteTarget.name}"`)
			setDeleteTarget(null)
			await load()
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to delete route')
		} finally {
			setDeleting(false)
		}
	}

	const toggleProtocol = (proto: GatewayProtocol, checked: boolean) => {
		setDraft((prev) => {
			const next = checked
				? [...new Set([...prev.protocols, proto])]
				: prev.protocols.filter((p) => p !== proto)
			return { ...prev, protocols: next }
		})
	}

	const columns: DataTableColumn<GatewayRoute>[] = [
		{
			id: 'name',
			header: 'Route & Observed Models',
			accessor: (row) => {
				const seen = observedByRoute.get(row.id) ?? []
				return (
					<div className="flex flex-col gap-1">
						<div className="flex flex-col">
							<span className="font-medium text-basalt-foreground">{row.name}</span>
							<span className="text-basalt-xs text-basalt-muted-foreground">
								{row.modelName ? `${row.modelName} · ` : ''}id: {row.id}
							</span>
						</div>
						{seen.length > 0 ? (
							<div className="flex flex-wrap gap-1">
								{seen.slice(0, 4).map((m) => (
									<TagBadge
										key={`${row.id}-${m.model}`}
										name={`${m.model} (${m.requests24h})`}
										color="blue"
									/>
								))}
							</div>
						) : null}
					</div>
				)
			},
			sortValue: (row) => row.name,
		},
		{
			id: 'prefix',
			header: 'Prefix',
			accessor: (row) => (
				<div className="flex items-center gap-basalt-space-sm">
					<Code>{row.prefix}</Code>
					{row.stripPrefix ? (
						<span className="text-basalt-xs text-basalt-muted-foreground">strip</span>
					) : null}
				</div>
			),
			sortValue: (row) => row.prefix,
		},
		{
			id: 'upstream',
			header: 'Upstream Host',
			accessor: (row) => (
				<Code className="max-w-36 truncate" title={row.upstreamHost}>
					{row.upstreamHost}
				</Code>
			),
			sortValue: (row) => row.upstreamHost,
		},
		{
			id: 'auth',
			header: 'Outbound Auth',
			accessor: (row) => {
				const summary = describeAuthSummary(row, envSecretStatus)
				return (
					<div className="flex flex-col items-start gap-basalt-space-sm">
						<Badge tone={summary.tone}>{summary.label}</Badge>
						<span
							className="max-w-40 truncate text-basalt-xs text-basalt-muted-foreground"
							title={summary.detail}
						>
							{summary.detail}
						</span>
					</div>
				)
			},
			sortValue: (row) => row.auth.kind,
		},
		{
			id: 'protocols',
			header: 'Protocol Mappings & Policy',
			sortable: false,
			accessor: (row) => {
				const mappings = row.modelMappings ?? {}
				const allowed = row.allowedModels ?? []
				return (
					<div className="flex flex-col gap-1">
						<div className="flex flex-col gap-1">
							{row.protocols.map((proto) => {
								const target = mappings[proto]
								return (
									<div key={proto} className="flex items-center gap-basalt-space-sm">
										<TagBadge
											name={formatProtocolShortLabel(proto)}
											color={proto === 'websocket' ? 'violet' : 'slate'}
										/>
										{target ? (
											<span className="flex items-center gap-1 text-basalt-xs">
												<span className="text-basalt-muted-foreground">→</span>
												<Code className="max-w-36 truncate" title={target}>
													{formatModelDisplayName(target)}
												</Code>
											</span>
										) : (
											<span className="text-basalt-xs text-basalt-muted-foreground">
												passthrough
											</span>
										)}
									</div>
								)
							})}
						</div>
						{allowed.length > 0 ? (
							<span
								className="text-basalt-xs text-basalt-muted-foreground"
								title={allowed.join(', ')}
							>
								Allowed: {allowed.slice(0, 2).join(', ')}
								{allowed.length > 2 ? ` +${allowed.length - 2}` : ''}
							</span>
						) : null}
					</div>
				)
			},
		},
		{
			id: 'enabled',
			header: 'Active',
			sortable: false,
			accessor: (row) => (
				<Switch
					size="sm"
					aria-label={`Toggle route ${row.name}`}
					checked={row.enabled}
					disabled={togglingId === row.id}
					onCheckedChange={(checked) => {
						void handleToggleEnabled(row, checked)
					}}
				/>
			),
		},
		{
			id: 'actions',
			header: 'Actions',
			sortable: false,
			textAlign: 'end',
			accessor: (row) => (
				<div className="flex justify-end">
					<RowActions
						label={`Actions for ${row.name}`}
						actions={[
							{
								id: 'edit',
								label: 'Edit route',
								icon: <Pencil />,
								onSelect: () => openEdit(row),
							},
							{
								id: 'delete',
								label: 'Delete route',
								icon: <Trash2 />,
								destructive: true,
								onSelect: () => setDeleteTarget(row),
							},
						]}
					/>
				</div>
			),
		},
	]

	return (
		<div className="flex flex-col gap-basalt-layout-lg">
			<PageHeader
				title="Models & Routes"
				description="Declarative anti-SSRF upstream routes mapping path prefixes to Azure Foundry, OpenAI, or MaaS endpoints."
				actions={
					<Button icon={<Plus />} onClick={openCreate}>
						Add Model Route
					</Button>
				}
				filters={
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-basalt-space-sm">
						<InputGroup className="w-full sm:w-64">
							<InputGroup.Addon align="start">
								<Search />
							</InputGroup.Addon>
							<InputGroup.Input
								aria-label="Search models and routes"
								placeholder="Search name, model, prefix, host..."
								value={query}
								onChange={(e) => setQuery(e.target.value)}
							/>
							{query ? (
								<InputGroup.Button
									size="icon-sm"
									aria-label="Clear route search"
									onClick={() => setQuery('')}
								>
									<X />
								</InputGroup.Button>
							) : null}
						</InputGroup>
						<SegmentControl
							className="max-w-full"
							aria-label="Filter by auth type"
							value={authFilter}
							onValueChange={(v) => setAuthFilter(v as RouteAuthFilter)}
							allOption={{ value: 'all', label: 'All' }}
							options={[
								{ value: 'entra_mi', label: 'Entra MI' },
								{ value: 'upstream_key', label: 'Upstream Key' },
								{ value: 'disabled', label: 'Disabled' },
							]}
						/>
					</div>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Could not load model routes"
					description={error}
					action={<Banner.Action onClick={() => void load()}>Retry</Banner.Action>}
				/>
			) : null}

			<LayerCard>
				<LayerCard.Header divided>
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>Routes</LayerCard.Title>
						<Badge>{filtered.length}</Badge>
					</div>
				</LayerCard.Header>
				<DataTable
					edge="attached"
					density="compact"
					aria-label="Model routes"
					data={filtered}
					columns={columns}
					loading={loading}
					empty={
						<Empty
							title="No matching model routes"
							description="Add a route like /mai, /openai, or /models to start proxying."
							action={
								<Button size="sm" icon={<Plus />} onClick={openCreate}>
									Add Model Route
								</Button>
							}
						/>
					}
				/>
			</LayerCard>

			<Dialog open={editorOpen} onOpenChange={setEditorOpen}>
				<DialogContent size="xl">
					<DialogHeader>
						<DialogTitle>{editingId ? 'Edit Model Route' : 'Add Model Route'}</DialogTitle>
						<DialogDescription>
							Routes take effect immediately on the live gateway. Target host must be a bare
							hostname without scheme or path.
						</DialogDescription>
					</DialogHeader>

					<div className="flex flex-col gap-basalt-layout">
						{formError ? <Banner tone="danger" size="sm" description={formError} /> : null}

						<SectionRule title="Identity & Routing" />

						<div className="grid min-w-0 grid-cols-1 gap-basalt-layout sm:grid-cols-2">
							<Field label="Display Name" required>
								<Input
									placeholder="Foundry MAI"
									value={draft.name}
									onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
								/>
							</Field>
							<Field label="Model Identifier" required={false}>
								<Input
									placeholder="mai-transcribe-1 / gpt-4o"
									value={draft.modelName}
									onChange={(e) => setDraft((d) => ({ ...d, modelName: e.target.value }))}
								/>
							</Field>
						</div>

						<div className="grid min-w-0 grid-cols-1 gap-basalt-layout sm:grid-cols-2">
							<Field label="Path Prefix" hint="e.g. /mai, /openai, /models" required>
								<Input
									placeholder="/mai"
									value={draft.prefix}
									onChange={(e) => setDraft((d) => ({ ...d, prefix: e.target.value }))}
								/>
							</Field>
							<Field label="Upstream Host" hint="Bare hostname (no https://)" required>
								<Input
									placeholder="my-foundry.services.ai.azure.com"
									value={draft.upstreamHost}
									onChange={(e) => setDraft((d) => ({ ...d, upstreamHost: e.target.value }))}
								/>
							</Field>
						</div>

						{!editingId ? (
							<Field
								label="Route ID"
								hint="Optional slug (auto-derived from prefix)"
								required={false}
							>
								<Input
									placeholder="mai"
									value={draft.id}
									onChange={(e) => setDraft((d) => ({ ...d, id: e.target.value }))}
								/>
							</Field>
						) : null}

						<SectionRule title="Outbound Auth" />

						<Field label="Outbound Auth Profile" required>
							<SegmentControl
								appearance="surface"
								fullWidth
								aria-label="Outbound Auth Profile"
								value={draft.authKind}
								onValueChange={(v) =>
									setDraft((d) => ({
										...d,
										authKind: v as 'entra_mi' | 'upstream_key',
									}))
								}
								options={[
									{ value: 'entra_mi', label: 'Entra Managed Identity' },
									{ value: 'upstream_key', label: 'Upstream Key (Env / Key Vault)' },
								]}
							/>
						</Field>

						{draft.authKind === 'entra_mi' ? (
							<div className="grid min-w-0 grid-cols-1 gap-basalt-layout sm:grid-cols-2">
								<Field label="Entra Resource Scope" required>
									<Input
										placeholder="https://ai.azure.com/.default"
										value={draft.entraScope}
										onChange={(e) => setDraft((d) => ({ ...d, entraScope: e.target.value }))}
									/>
								</Field>
								<Field label="User-Assigned MI Client ID" required={false}>
									<Input
										placeholder="Leave blank for system identity"
										value={draft.entraClientId}
										onChange={(e) => setDraft((d) => ({ ...d, entraClientId: e.target.value }))}
									/>
								</Field>
							</div>
						) : (
							<div className="grid min-w-0 grid-cols-1 gap-basalt-layout sm:grid-cols-2">
								<Field label="Secret Env Var Name" hint="ACA Key Vault secret env" required>
									<Input
										placeholder="DEEPSEEK_API_KEY"
										value={draft.secretEnv}
										onChange={(e) => setDraft((d) => ({ ...d, secretEnv: e.target.value }))}
									/>
								</Field>
								<Select
									value={draft.headerMode}
									onValueChange={(v) =>
										setDraft((d) => ({
											...d,
											headerMode: v as 'api-key' | 'authorization_bearer' | 'x-goog-api-key',
										}))
									}
								>
									<Field label="Outbound Header Mode" required>
										<SelectTrigger>
											<SelectValue />
										</SelectTrigger>
									</Field>
									<SelectContent>
										<SelectItem value="authorization_bearer">Authorization: Bearer</SelectItem>
										<SelectItem value="api-key">api-key</SelectItem>
										<SelectItem value="x-goog-api-key">x-goog-api-key</SelectItem>
									</SelectContent>
								</Select>
							</div>
						)}

						<SectionRule title="Policies & Limits" />

						<div className="flex flex-wrap items-center gap-basalt-space-lg">
							<div className="flex items-center gap-basalt-space-sm">
								<Switch
									id="route-strip-prefix"
									size="sm"
									checked={draft.stripPrefix}
									onCheckedChange={(checked) => setDraft((d) => ({ ...d, stripPrefix: checked }))}
								/>
								<Label htmlFor="route-strip-prefix" className="cursor-pointer font-normal">
									Strip prefix before forwarding
								</Label>
							</div>
							<div className="flex items-center gap-basalt-space-sm">
								<Switch
									id="route-enabled"
									size="sm"
									checked={draft.enabled}
									onCheckedChange={(checked) => setDraft((d) => ({ ...d, enabled: checked }))}
								/>
								<Label htmlFor="route-enabled" className="cursor-pointer font-normal">
									Enabled
								</Label>
							</div>
						</div>

						<Field label="Supported Protocols" required={false}>
							<div className="flex flex-wrap gap-basalt-layout-sm pt-1">
								{ALL_PROTOCOLS.map((proto) => {
									const protoId = `route-proto-${proto.id}`
									return (
										<div key={proto.id} className="flex items-center gap-basalt-space-sm">
											<Checkbox
												id={protoId}
												checked={draft.protocols.includes(proto.id)}
												onCheckedChange={(checked) => toggleProtocol(proto.id, checked === true)}
											/>
											<Label htmlFor={protoId} className="cursor-pointer font-normal">
												{proto.label}
											</Label>
										</div>
									)
								})}
							</div>
						</Field>

						<SectionRule title="Protocol → Model Mappings & Allowlist" />

						<div className="grid min-w-0 grid-cols-1 gap-basalt-layout sm:grid-cols-2">
							{(draft.protocols.length > 0
								? draft.protocols
								: (['rest', 'sse'] as GatewayProtocol[])
							).map((proto) => {
								const meta = ALL_PROTOCOLS.find((p) => p.id === proto)
								const placeholder =
									proto === 'multipart'
										? 'MAI-Transcribe-2.5'
										: proto === 'websocket'
											? 'mai-transcribe-2-streaming'
											: 'gpt-4o'
								return (
									<Field
										key={proto}
										label={`${meta?.label ?? proto.toUpperCase()} Target Model`}
										hint="Blank = pass through caller's model; set to enforce mapping"
										required={false}
									>
										<Input
											placeholder={placeholder}
											value={draft.modelMappings[proto] ?? ''}
											onChange={(e) =>
												setDraft((d) => ({
													...d,
													modelMappings: {
														...d.modelMappings,
														[proto]: e.target.value,
													},
												}))
											}
										/>
									</Field>
								)
							})}
						</div>

						<Field
							label="Allowed Models"
							hint="Optional model allowlist (one per line, supports * wildcard, e.g. MAI-Transcribe-2*). Blank = allow any."
							required={false}
						>
							<Textarea
								rows={2}
								placeholder="MAI-Transcribe-2.5&#10;mai-transcribe-2*"
								value={draft.allowedModelsText}
								onChange={(e) => setDraft((d) => ({ ...d, allowedModelsText: e.target.value }))}
							/>
						</Field>

						<Field
							label="Allowed Sub-Path Prefixes"
							hint="Optional allowlist (one per line, e.g. /speechtotext). Leave blank to allow all."
							required={false}
						>
							<Textarea
								rows={2}
								placeholder="/speechtotext&#10;/mai/v1/realtime"
								value={draft.allowedPathPrefixesText}
								onChange={(e) =>
									setDraft((d) => ({ ...d, allowedPathPrefixesText: e.target.value }))
								}
							/>
						</Field>

						<Field label="Description" required={false}>
							<Input
								placeholder="Optional operational note"
								value={draft.description}
								onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
							/>
						</Field>
					</div>

					<DialogFooter>
						<Button variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
							Cancel
						</Button>
						<Button onClick={() => void handleSave()} loading={saving}>
							{editingId ? 'Save Changes' : 'Create Route'}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<ConfirmDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleting) setDeleteTarget(null)
				}}
				onConfirm={() => void handleDelete()}
				title={deleteTarget ? `Delete route "${deleteTarget.name}"?` : 'Delete route?'}
				description={
					deleteTarget ? (
						<>
							Requests to <Code>{deleteTarget.prefix}</Code> will immediately return 404.
						</>
					) : (
						''
					)
				}
				confirmLabel="Delete Route"
				variant="destructive"
				loading={deleting}
			/>
		</div>
	)
}
