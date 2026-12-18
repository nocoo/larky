import type { GatewayRoute, ProxyKeyCreateResult, ProxyKeyRecord } from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { Checkbox } from '@nocoo/basalt/components/checkbox'
import { ClipboardText } from '@nocoo/basalt/components/clipboard-text'
import { Code, CodeBlock } from '@nocoo/basalt/components/code'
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
import { SegmentControl } from '@nocoo/basalt/components/segment-control'
import { Switch } from '@nocoo/basalt/components/switch'
import { TagBadge } from '@nocoo/basalt/components/tag-badge'
import { Textarea } from '@nocoo/basalt/components/textarea'
import { toast } from '@nocoo/basalt/components/toast'
import { Pencil, Plus, RefreshCw, Search, Trash2, X } from '@nocoo/basalt/icons'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { CallerRichIdentity } from '../components/CallerIdentity.tsx'
import { RowActions } from '../components/RowActions.tsx'
import {
	createKey,
	deleteKey,
	fetchKeys,
	fetchRoutes,
	rotateKey,
	updateKey,
} from '../services/admin-api.ts'
import {
	buildClientSnippets,
	buildKeyInputFromDraft,
	createEmptyKeyDraft,
	filterKeys,
	formatRelativeTime,
	getKeyStatus,
	type KeyDraft,
	type KeyStatusFilter,
	keyToDraft,
} from '../viewmodels/keys.state.ts'

export function KeysView({ onChanged }: { onChanged: () => void }) {
	const [keys, setKeys] = useState<ProxyKeyRecord[]>([])
	const [routes, setRoutes] = useState<GatewayRoute[]>([])
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [query, setQuery] = useState('')
	const [statusFilter, setStatusFilter] = useState<KeyStatusFilter>('all')

	const [editorOpen, setEditorOpen] = useState(false)
	const [editingId, setEditingId] = useState<string | null>(null)
	const [draft, setDraft] = useState<KeyDraft>(createEmptyKeyDraft)
	const [formError, setFormError] = useState('')
	const [saving, setSaving] = useState(false)

	const [revealedSecret, setRevealedSecret] = useState<ProxyKeyCreateResult | null>(null)
	const [rotateTarget, setRotateTarget] = useState<ProxyKeyRecord | null>(null)
	const [rotating, setRotating] = useState(false)
	const [deleteTarget, setDeleteTarget] = useState<ProxyKeyRecord | null>(null)
	const [deleting, setDeleting] = useState(false)
	const [togglingId, setTogglingId] = useState<string | null>(null)

	const load = useCallback(async () => {
		setLoading(true)
		setError('')
		try {
			const [keysRes, routesRes] = await Promise.all([fetchKeys(), fetchRoutes()])
			setKeys(keysRes.keys)
			setRoutes(routesRes.routes)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to load API keys')
		} finally {
			setLoading(false)
		}
	}, [])

	useEffect(() => {
		void load()
	}, [load])

	const filtered = useMemo(() => filterKeys(keys, query, statusFilter), [keys, query, statusFilter])

	const openCreate = () => {
		setEditingId(null)
		setDraft(createEmptyKeyDraft())
		setFormError('')
		setEditorOpen(true)
	}

	const openEdit = (key: ProxyKeyRecord) => {
		setEditingId(key.id)
		setDraft(keyToDraft(key))
		setFormError('')
		setEditorOpen(true)
	}

	const handleSave = async () => {
		const built = buildKeyInputFromDraft(draft)
		if (!built.ok) {
			setFormError(built.error)
			return
		}
		setSaving(true)
		setFormError('')
		try {
			if (editingId) {
				await updateKey(editingId, built.value)
				toast.success(`Updated key "${built.value.name}"`)
			} else {
				const created = await createKey(built.value)
				setRevealedSecret(created)
				toast.success(`Issued new key for "${built.value.owner}"`)
			}
			setEditorOpen(false)
			await load()
			onChanged()
		} catch (err) {
			setFormError(err instanceof Error ? err.message : 'Failed to save API key')
		} finally {
			setSaving(false)
		}
	}

	const handleToggleEnabled = async (key: ProxyKeyRecord, enabled: boolean) => {
		setTogglingId(key.id)
		try {
			await updateKey(key.id, { enabled })
			setKeys((prev) => prev.map((item) => (item.id === key.id ? { ...item, enabled } : item)))
			toast.success(enabled ? `Enabled "${key.name}"` : `Disabled "${key.name}"`)
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to update key')
		} finally {
			setTogglingId(null)
		}
	}

	const handleRotate = async () => {
		if (!rotateTarget) return
		setRotating(true)
		try {
			const rotated = await rotateKey(rotateTarget.id)
			setRotateTarget(null)
			setRevealedSecret(rotated)
			toast.success(`Rotated secret for "${rotateTarget.name}"`)
			await load()
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to rotate key')
		} finally {
			setRotating(false)
		}
	}

	const handleDelete = async () => {
		if (!deleteTarget) return
		setDeleting(true)
		try {
			await deleteKey(deleteTarget.id)
			toast.success(`Deleted API key "${deleteTarget.name}"`)
			setDeleteTarget(null)
			await load()
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to delete key')
		} finally {
			setDeleting(false)
		}
	}

	const toggleRouteChoice = (routeId: string, checked: boolean) => {
		setDraft((prev) => ({
			...prev,
			selectedRoutes: checked
				? [...new Set([...prev.selectedRoutes, routeId])]
				: prev.selectedRoutes.filter((r) => r !== routeId),
		}))
	}

	const samplePrefix = routes[0]?.prefix ?? '/models'
	const snippets = revealedSecret
		? buildClientSnippets(window.location.origin, samplePrefix, revealedSecret.plaintextKey)
		: null

	const columns: DataTableColumn<ProxyKeyRecord>[] = [
		{
			id: 'name',
			header: 'Key / Caller Project',
			accessor: (row) => (
				<div className="flex max-w-60 flex-col gap-0.5">
					<CallerRichIdentity owner={row.owner} subtitle={row.name} size={28} />
				</div>
			),
			sortValue: (row) => row.name,
		},
		{
			id: 'prefix',
			header: 'Key Prefix',
			accessor: (row) => <Code>{row.keyPrefix}</Code>,
			sortValue: (row) => row.keyPrefix,
		},
		{
			id: 'routes',
			header: 'Routes & Models',
			sortable: false,
			accessor: (row) => (
				<div className="flex flex-col gap-1">
					<div className="flex flex-wrap gap-1">
						{row.allowedRoutes.map((routeId) => (
							<TagBadge
								key={routeId}
								name={routeId === '*' ? 'All Routes' : routeId}
								color={routeId === '*' ? 'blue' : 'slate'}
							/>
						))}
					</div>
					{row.allowedModels && row.allowedModels.length > 0 ? (
						<div className="flex flex-wrap gap-1">
							{row.allowedModels.map((pattern) => (
								<TagBadge key={pattern} name={pattern} color="violet" />
							))}
						</div>
					) : (
						<span className="text-basalt-xs text-basalt-muted-foreground">Any model</span>
					)}
				</div>
			),
		},
		{
			id: 'policy',
			header: 'Limits & CIDRs',
			sortable: false,
			accessor: (row) => (
				<div className="flex flex-col text-basalt-xs text-basalt-muted-foreground tabular-nums">
					<span>{row.rpmLimit ? `${row.rpmLimit} RPM` : 'Unlimited RPM'}</span>
					<span>
						{row.allowedCidrs.length > 0
							? `${row.allowedCidrs.length} CIDR restriction${row.allowedCidrs.length > 1 ? 's' : ''}`
							: 'Global IP policy'}
					</span>
				</div>
			),
		},
		{
			id: 'lastUsed',
			header: 'Last used',
			accessor: (row) => (
				<span
					className="tabular-nums text-basalt-muted-foreground"
					title={row.lastUsedAt ?? undefined}
				>
					{formatRelativeTime(row.lastUsedAt)}
				</span>
			),
			sortValue: (row) => row.lastUsedAt ?? '',
		},
		{
			id: 'status',
			header: 'Status',
			accessor: (row) => {
				const st = getKeyStatus(row)
				return (
					<Badge tone={st === 'active' ? 'success' : st === 'expired' ? 'warning' : 'neutral'} dot>
						{st === 'active' ? 'Active' : st === 'expired' ? 'Expired' : 'Disabled'}
					</Badge>
				)
			},
			sortValue: (row) => getKeyStatus(row),
		},
		{
			id: 'enabled',
			header: 'Active',
			sortable: false,
			accessor: (row) => (
				<Switch
					size="sm"
					aria-label={`Toggle key ${row.name}`}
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
								label: 'Edit policy',
								icon: <Pencil />,
								onSelect: () => openEdit(row),
							},
							{
								id: 'rotate',
								label: 'Rotate secret',
								icon: <RefreshCw />,
								onSelect: () => setRotateTarget(row),
							},
							{
								id: 'delete',
								label: 'Delete key',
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
				title="API Keys"
				description="Scoped proxy keys verified via SHA-256 + timingSafeEqual. Plaintext keys are never stored in SQLite."
				actions={
					<Button icon={<Plus />} onClick={openCreate}>
						Create API Key
					</Button>
				}
				filters={
					<div className="flex flex-wrap items-center gap-basalt-space-sm">
						<InputGroup className="w-64">
							<InputGroup.Addon align="start">
								<Search className="size-basalt-icon" />
							</InputGroup.Addon>
							<InputGroup.Input
								aria-label="Search API keys"
								placeholder="Search name, owner, prefix..."
								value={query}
								onChange={(e) => setQuery(e.target.value)}
							/>
							{query ? (
								<InputGroup.Button
									size="icon-sm"
									aria-label="Clear key search"
									onClick={() => setQuery('')}
								>
									<X />
								</InputGroup.Button>
							) : null}
						</InputGroup>
						<SegmentControl
							aria-label="Filter key status"
							value={statusFilter}
							onValueChange={(v) => setStatusFilter(v as KeyStatusFilter)}
							allOption={{ value: 'all', label: 'All' }}
							options={[
								{ value: 'active', label: 'Active' },
								{ value: 'disabled', label: 'Disabled' },
								{ value: 'expired', label: 'Expired' },
							]}
						/>
					</div>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Could not load API keys"
					description={error}
					action={<Banner.Action onClick={() => void load()}>Retry</Banner.Action>}
				/>
			) : null}

			<LayerCard>
				<LayerCard.Header divided className="flex items-center justify-between gap-basalt-space-md">
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>Proxy keys</LayerCard.Title>
						<Badge>{filtered.length}</Badge>
					</div>
				</LayerCard.Header>
				<DataTable
					edge="attached"
					aria-label="Proxy API keys"
					data={filtered}
					columns={columns}
					loading={loading}
					empty={
						<Empty
							title="No matching proxy keys"
							description="Issue scoped API keys with route, CIDR, and RPM constraints."
							action={
								<Button size="sm" icon={<Plus />} onClick={openCreate}>
									Create API Key
								</Button>
							}
						/>
					}
				/>
			</LayerCard>

			<Dialog open={editorOpen} onOpenChange={setEditorOpen}>
				<DialogContent size="lg">
					<DialogHeader>
						<DialogTitle>{editingId ? 'Edit API Key Policy' : 'Create Proxy API Key'}</DialogTitle>
						<DialogDescription>
							Assign least-privilege routes, optional CIDR bounds, and RPM limits.
						</DialogDescription>
					</DialogHeader>

					<div className="flex flex-col gap-basalt-space-md py-basalt-space-sm">
						{formError ? <Banner tone="danger" size="sm" description={formError} /> : null}

						<Field
							label="Allowed Models"
							hint="Optional model patterns (one per line, supports * wildcard, e.g. MAI-Transcribe-2*). Blank = all route models."
							required={false}
						>
							<Textarea
								rows={2}
								placeholder="MAI-Transcribe-2.5&#10;mai-transcribe-2*"
								value={draft.allowedModelsText}
								onChange={(e) => setDraft((d) => ({ ...d, allowedModelsText: e.target.value }))}
							/>
						</Field>

						<div className="grid gap-basalt-space-md sm:grid-cols-2">
							<Field label="Key Name" required>
								<Input
									placeholder="Speedo Workbench"
									value={draft.name}
									onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
								/>
							</Field>
							<Field label="Owner / Caller Identity" required>
								<Input
									placeholder="speedo-dev"
									value={draft.owner}
									onChange={(e) => setDraft((d) => ({ ...d, owner: e.target.value }))}
								/>
							</Field>
						</div>

						<Field label="Route Access Scope" required>
							<div className="flex flex-col gap-basalt-space-sm pt-1">
								<div className="flex items-center gap-basalt-space-sm">
									<Switch
										id="key-all-routes"
										size="sm"
										checked={draft.allRoutes}
										onCheckedChange={(checked) => setDraft((d) => ({ ...d, allRoutes: checked }))}
									/>
									<Label htmlFor="key-all-routes" className="cursor-pointer font-normal">
										Allow all configured routes (*)
									</Label>
								</div>
								{!draft.allRoutes ? (
									routes.length > 0 ? (
										<div className="flex flex-wrap gap-basalt-space-md rounded-basalt-md border border-basalt-border p-basalt-space-sm">
											{routes.map((route) => {
												const checkId = `key-route-${route.id}`
												return (
													<div key={route.id} className="flex items-center gap-basalt-space-xs">
														<Checkbox
															id={checkId}
															checked={draft.selectedRoutes.includes(route.id)}
															onCheckedChange={(checked) =>
																toggleRouteChoice(route.id, checked === true)
															}
														/>
														<Label
															htmlFor={checkId}
															className="flex cursor-pointer items-center gap-basalt-space-xs font-normal"
														>
															<span>{route.name}</span>
															<Code>{route.prefix}</Code>
														</Label>
													</div>
												)
											})}
										</div>
									) : (
										<p className="text-basalt-xs text-basalt-muted-foreground">
											No routes exist yet. Enable &ldquo;Allow all routes&rdquo; or create a route
											first.
										</p>
									)
								) : null}
							</div>
						</Field>

						<Field
							label="Allowed Models"
							hint="Optional model patterns (one per line, supports * wildcard, e.g. MAI-Transcribe-2*). Blank = all route models."
							required={false}
						>
							<Textarea
								rows={2}
								placeholder="MAI-Transcribe-2.5&#10;mai-transcribe-2*"
								value={draft.allowedModelsText}
								onChange={(e) => setDraft((d) => ({ ...d, allowedModelsText: e.target.value }))}
							/>
						</Field>

						<div className="grid gap-basalt-space-md sm:grid-cols-2">
							<Field
								label="RPM Limit"
								hint="Requests per minute (blank = unlimited)"
								required={false}
							>
								<Input
									placeholder="120"
									inputMode="numeric"
									value={draft.rpmLimitText}
									onChange={(e) => setDraft((d) => ({ ...d, rpmLimitText: e.target.value }))}
								/>
							</Field>
							<Field label="Expiration Date" required={false}>
								<Input
									type="date"
									value={draft.expiresAt}
									onChange={(e) => setDraft((d) => ({ ...d, expiresAt: e.target.value }))}
								/>
							</Field>
						</div>

						<Field
							label="Per-Key CIDR Allowlist"
							hint="Optional IPs or CIDRs (one per line) narrower than global IP rules."
							required={false}
						>
							<Textarea
								rows={2}
								placeholder="203.0.113.42/32&#10;10.0.0.0/8"
								value={draft.allowedCidrsText}
								onChange={(e) => setDraft((d) => ({ ...d, allowedCidrsText: e.target.value }))}
							/>
						</Field>

						<div className="flex items-center gap-basalt-space-sm">
							<Switch
								id="key-enabled"
								size="sm"
								checked={draft.enabled}
								onCheckedChange={(checked) => setDraft((d) => ({ ...d, enabled: checked }))}
							/>
							<Label htmlFor="key-enabled" className="cursor-pointer font-normal">
								Enabled
							</Label>
						</div>
					</div>

					<DialogFooter>
						<Button variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
							Cancel
						</Button>
						<Button onClick={() => void handleSave()} loading={saving}>
							{editingId ? 'Save Policy' : 'Generate Key'}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog
				open={revealedSecret !== null}
				onOpenChange={(open) => {
					if (!open) setRevealedSecret(null)
				}}
			>
				<DialogContent size="lg">
					<DialogHeader>
						<DialogTitle>Save Your Proxy API Key</DialogTitle>
						<DialogDescription>
							Key for <span className="font-medium">{revealedSecret?.key.owner}</span> (
							{revealedSecret?.key.name})
						</DialogDescription>
					</DialogHeader>

					<div className="flex flex-col gap-basalt-space-md py-basalt-space-sm">
						<Banner
							tone="warning"
							title="Shown only once"
							description="Larky only persists the SHA-256 digest. Copy this key now — you will need to rotate it if lost."
						/>

						{revealedSecret ? (
							<Field label="Proxy API Key">
								<ClipboardText text={revealedSecret.plaintextKey} copyLabel="Copy proxy API key" />
							</Field>
						) : null}

						{snippets ? (
							<>
								<CodeBlock title="cURL example" copyable>
									{snippets.curl}
								</CodeBlock>
								<CodeBlock title="OpenAI SDK example" copyable>
									{snippets.openaiSdk}
								</CodeBlock>
							</>
						) : null}
					</div>

					<DialogFooter>
						<Button onClick={() => setRevealedSecret(null)}>Done</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<ConfirmDialog
				open={rotateTarget !== null}
				onOpenChange={(open) => {
					if (!open && !rotating) setRotateTarget(null)
				}}
				onConfirm={() => void handleRotate()}
				title={rotateTarget ? `Rotate secret for "${rotateTarget.name}"?` : 'Rotate key secret?'}
				description={
					rotateTarget ? (
						<>
							This immediately invalidates <Code>{rotateTarget.keyPrefix}</Code> and issues a new
							plaintext secret shown once.
						</>
					) : (
						''
					)
				}
				confirmLabel="Rotate Secret"
				loading={rotating}
			/>

			<ConfirmDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleting) setDeleteTarget(null)
				}}
				onConfirm={() => void handleDelete()}
				title={deleteTarget ? `Revoke & delete "${deleteTarget.name}"?` : 'Delete key?'}
				description={
					deleteTarget ? (
						<>
							Clients using <Code>{deleteTarget.keyPrefix}</Code> will immediately receive 401
							Unauthorized.
						</>
					) : (
						''
					)
				}
				confirmLabel="Delete Key"
				variant="destructive"
				loading={deleting}
			/>
		</div>
	)
}
