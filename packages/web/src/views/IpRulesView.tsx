import type { GatewaySettings, IpCheckResult, IpRule, IpRuleMode } from '@larky/shared'
import { Badge } from '@nocoo/basalt/components/badge'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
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
import { toast } from '@nocoo/basalt/components/toast'
import {
	AlertTriangle,
	Download,
	Globe,
	Pencil,
	Plus,
	Search,
	ShieldCheck,
	Trash2,
	X,
} from '@nocoo/basalt/icons'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { RowActions } from '../components/RowActions.tsx'
import {
	checkIpAccess,
	createIpRule,
	deleteIpRule,
	fetchIpRules,
	updateIpRule,
	updateSettings,
} from '../services/admin-api.ts'
import {
	buildIpRuleInputFromDraft,
	createEmptyIpRuleDraft,
	exportAcaIngressRulesJson,
	filterIpRules,
	type IpModeFilter,
	type IpRuleDraft,
	ipRuleToDraft,
} from '../viewmodels/ips.state.ts'

export function IpRulesView({ onChanged }: { onChanged: () => void }) {
	const [rules, setRules] = useState<IpRule[]>([])
	const [settings, setSettings] = useState<GatewaySettings>({
		enforceIpAllowlist: false,
		trustProxyHeaders: true,
		auditLogRetention: 1000,
	})
	const [clientIp, setClientIp] = useState('127.0.0.1')
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [query, setQuery] = useState('')
	const [modeFilter, setModeFilter] = useState<IpModeFilter>('all')

	const [editorOpen, setEditorOpen] = useState(false)
	const [editingId, setEditingId] = useState<string | null>(null)
	const [draft, setDraft] = useState<IpRuleDraft>(() => createEmptyIpRuleDraft())
	const [formError, setFormError] = useState('')
	const [saving, setSaving] = useState(false)

	const [deleteTarget, setDeleteTarget] = useState<IpRule | null>(null)
	const [deleting, setDeleting] = useState(false)
	const [togglingId, setTogglingId] = useState<string | null>(null)
	const [savingSettings, setSavingSettings] = useState(false)

	const [testIp, setTestIp] = useState('')
	const [testingIp, setTestingIp] = useState(false)
	const [testResult, setTestResult] = useState<IpCheckResult | null>(null)

	const [exportOpen, setExportOpen] = useState(false)

	const load = useCallback(async () => {
		setLoading(true)
		setError('')
		try {
			const res = await fetchIpRules()
			setRules(res.rules)
			setSettings(res.settings)
			setClientIp(res.clientIp)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to load IP rules')
		} finally {
			setLoading(false)
		}
	}, [])

	useEffect(() => {
		void load()
	}, [load])

	const filtered = useMemo(
		() => filterIpRules(rules, query, modeFilter),
		[rules, query, modeFilter],
	)

	const activeAllowCount = useMemo(
		() => rules.filter((r) => r.enabled && r.mode === 'allow').length,
		[rules],
	)

	const openCreate = (prefillCidr = '') => {
		setEditingId(null)
		setDraft(createEmptyIpRuleDraft(prefillCidr))
		setFormError('')
		setEditorOpen(true)
	}

	const openEdit = (rule: IpRule) => {
		setEditingId(rule.id)
		setDraft(ipRuleToDraft(rule))
		setFormError('')
		setEditorOpen(true)
	}

	const handleSave = async () => {
		const built = buildIpRuleInputFromDraft(draft)
		if (!built.ok) {
			setFormError(built.error)
			return
		}
		setSaving(true)
		setFormError('')
		try {
			if (editingId) {
				await updateIpRule(editingId, built.value)
				toast.success(`Updated IP rule ${built.value.cidr}`)
			} else {
				await createIpRule(built.value)
				toast.success(`Added IP rule ${built.value.cidr}`)
			}
			setEditorOpen(false)
			await load()
			onChanged()
		} catch (err) {
			setFormError(err instanceof Error ? err.message : 'Failed to save IP rule')
		} finally {
			setSaving(false)
		}
	}

	const handleToggleRule = async (rule: IpRule, enabled: boolean) => {
		setTogglingId(rule.id)
		try {
			await updateIpRule(rule.id, { enabled })
			setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, enabled } : r)))
			toast.success(enabled ? `Enabled ${rule.cidr}` : `Disabled ${rule.cidr}`)
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to update rule')
		} finally {
			setTogglingId(null)
		}
	}

	const handleDelete = async () => {
		if (!deleteTarget) return
		setDeleting(true)
		try {
			await deleteIpRule(deleteTarget.id)
			toast.success(`Deleted IP rule ${deleteTarget.cidr}`)
			setDeleteTarget(null)
			await load()
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to delete IP rule')
		} finally {
			setDeleting(false)
		}
	}

	const handleSettingToggle = async (
		key: 'enforceIpAllowlist' | 'trustProxyHeaders',
		value: boolean,
	) => {
		setSavingSettings(true)
		try {
			const res = await updateSettings({ [key]: value })
			setSettings(res.settings)
			toast.success('Updated IP gateway policy')
			onChanged()
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to update setting')
		} finally {
			setSavingSettings(false)
		}
	}

	const handleTestIp = async () => {
		const target = testIp.trim() || clientIp
		setTestingIp(true)
		try {
			const res = await checkIpAccess(target)
			setTestResult(res)
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Failed to test IP')
		} finally {
			setTestingIp(false)
		}
	}

	const columns: DataTableColumn<IpRule>[] = [
		{
			id: 'cidr',
			header: 'CIDR Range',
			accessor: (row) => <Code>{row.cidr}</Code>,
			sortValue: (row) => row.cidr,
		},
		{
			id: 'label',
			header: 'Label',
			accessor: (row) => (
				<div className="flex flex-col">
					<span className="font-medium text-basalt-foreground">{row.label}</span>
					{row.note ? (
						<span className="text-basalt-xs text-basalt-muted-foreground">{row.note}</span>
					) : null}
				</div>
			),
			sortValue: (row) => row.label,
		},
		{
			id: 'mode',
			header: 'Action',
			accessor: (row) => (
				<Badge tone={row.mode === 'allow' ? 'success' : 'danger'} dot>
					{row.mode === 'allow' ? 'Allow' : 'Deny'}
				</Badge>
			),
			sortValue: (row) => row.mode,
		},
		{
			id: 'enabled',
			header: 'Active',
			sortable: false,
			accessor: (row) => (
				<Switch
					size="sm"
					aria-label={`Toggle IP rule ${row.cidr}`}
					checked={row.enabled}
					disabled={togglingId === row.id}
					onCheckedChange={(checked) => {
						void handleToggleRule(row, checked)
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
						label={`Actions for ${row.cidr}`}
						actions={[
							{
								id: 'edit',
								label: 'Edit rule',
								icon: <Pencil />,
								onSelect: () => openEdit(row),
							},
							{
								id: 'delete',
								label: 'Delete rule',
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
				title="IP Rules"
				description="Manage IPv4 and IPv6 CIDR allow/deny rules. Explicit Deny rules always override Allow rules."
				actions={
					<div className="flex flex-wrap gap-basalt-space-sm">
						<Button variant="outline" icon={<Download />} onClick={() => setExportOpen(true)}>
							Export ACA JSON
						</Button>
						<Button variant="outline" onClick={() => openCreate(clientIp)}>
							Add My IP ({clientIp})
						</Button>
						<Button icon={<Plus />} onClick={() => openCreate()}>
							Add IP Rule
						</Button>
					</div>
				}
				filters={
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-basalt-space-sm">
						<InputGroup className="w-full sm:w-64">
							<InputGroup.Addon align="start">
								<Search />
							</InputGroup.Addon>
							<InputGroup.Input
								aria-label="Search IP rules"
								placeholder="Search CIDR, label, note..."
								value={query}
								onChange={(e) => setQuery(e.target.value)}
							/>
							{query ? (
								<InputGroup.Button
									size="icon-sm"
									aria-label="Clear IP rule search"
									onClick={() => setQuery('')}
								>
									<X />
								</InputGroup.Button>
							) : null}
						</InputGroup>
						<SegmentControl
							className="max-w-full"
							aria-label="Filter by mode"
							value={modeFilter}
							onValueChange={(v) => setModeFilter(v as IpModeFilter)}
							allOption={{ value: 'all', label: 'All' }}
							options={[
								{ value: 'allow', label: 'Allow' },
								{ value: 'deny', label: 'Deny' },
							]}
						/>
					</div>
				}
			/>

			{error ? (
				<Banner
					tone="danger"
					title="Could not load IP rules"
					description={error}
					action={<Banner.Action onClick={() => void load()}>Retry</Banner.Action>}
				/>
			) : null}

			{settings.enforceIpAllowlist && activeAllowCount === 0 ? (
				<Banner
					tone="warning"
					icon={<AlertTriangle />}
					title="Allowlist enforced with zero active Allow rules"
					description="All gateway proxy requests will currently receive 403 Forbidden until at least one Allow CIDR is enabled."
					action={
						<Banner.Action onClick={() => openCreate(clientIp)}>Allow {clientIp}</Banner.Action>
					}
				/>
			) : null}

			<div className="grid min-w-0 grid-cols-1 gap-basalt-layout lg:grid-cols-2">
				<LayerCard className="min-w-0">
					<LayerCard.Header divided>
						<div className="flex min-w-0 flex-col gap-basalt-space-sm">
							<LayerCard.Title>Enforcement</LayerCard.Title>
							<LayerCard.Description>
								Controls how source IPs are evaluated before API key verification.
							</LayerCard.Description>
						</div>
					</LayerCard.Header>
					<LayerCard.Body className="flex flex-col gap-basalt-layout">
						<div className="flex items-start justify-between gap-basalt-layout">
							<div className="flex min-w-0 flex-col gap-basalt-space-sm">
								<Label htmlFor="ip-enforce-allowlist" className="cursor-pointer">
									Enforce Global Allowlist
								</Label>
								<p className="text-basalt-xs text-basalt-muted-foreground">
									Block gateway proxy traffic unless the IP matches an enabled Allow CIDR.
								</p>
							</div>
							<Switch
								id="ip-enforce-allowlist"
								checked={settings.enforceIpAllowlist}
								disabled={savingSettings}
								onCheckedChange={(v) => void handleSettingToggle('enforceIpAllowlist', v)}
							/>
						</div>

						<div className="flex items-start justify-between gap-basalt-layout">
							<div className="flex min-w-0 flex-col gap-basalt-space-sm">
								<Label htmlFor="ip-trust-proxy-headers" className="cursor-pointer">
									Trust Proxy Headers
								</Label>
								<p className="text-basalt-xs text-basalt-muted-foreground">
									Read client IP from <Code>X-Forwarded-For</Code> / <Code>X-Real-IP</Code> behind
									ACA Ingress or Caddy.
								</p>
							</div>
							<Switch
								id="ip-trust-proxy-headers"
								checked={settings.trustProxyHeaders}
								disabled={savingSettings}
								onCheckedChange={(v) => void handleSettingToggle('trustProxyHeaders', v)}
							/>
						</div>
					</LayerCard.Body>
				</LayerCard>

				<LayerCard className="min-w-0">
					<LayerCard.Header divided>
						<div className="flex min-w-0 flex-col gap-basalt-space-sm">
							<LayerCard.Title>Access simulator</LayerCard.Title>
							<LayerCard.Description>
								Check how current rules evaluate any IPv4 or IPv6 address.
							</LayerCard.Description>
						</div>
					</LayerCard.Header>
					<LayerCard.Body className="flex flex-col gap-basalt-layout-sm">
						<div className="flex flex-wrap gap-basalt-space-sm">
							<InputGroup className="min-w-0 flex-1">
								<InputGroup.Addon align="start">
									<Globe />
								</InputGroup.Addon>
								<InputGroup.Input
									aria-label="IP address to test"
									placeholder={clientIp}
									value={testIp}
									onChange={(e) => setTestIp(e.target.value)}
								/>
							</InputGroup>
							<Button
								variant="outline"
								icon={<ShieldCheck />}
								loading={testingIp}
								onClick={() => void handleTestIp()}
							>
								Test IP
							</Button>
						</div>
						{testResult ? (
							<Banner
								size="sm"
								tone={testResult.allowed ? 'success' : 'danger'}
								title={`${testResult.ip}: ${testResult.allowed ? 'Allowed' : 'Blocked'}`}
								description={
									testResult.matchedRule
										? `Reason: ${testResult.reason} (matched "${testResult.matchedRule.label}" · ${testResult.matchedRule.cidr})`
										: `Reason: ${testResult.reason}`
								}
							/>
						) : null}
					</LayerCard.Body>
				</LayerCard>
			</div>

			<LayerCard>
				<LayerCard.Header divided>
					<div className="flex items-center gap-basalt-space-sm">
						<LayerCard.Title>IP rules</LayerCard.Title>
						<Badge>{filtered.length}</Badge>
					</div>
				</LayerCard.Header>
				<DataTable
					edge="attached"
					aria-label="IP rules"
					data={filtered}
					columns={columns}
					loading={loading}
					empty={
						<Empty
							title="No matching IP rules"
							description="Add IPv4 or IPv6 CIDR rules to control gateway ingress."
							action={
								<Button size="sm" icon={<Plus />} onClick={() => openCreate()}>
									Add IP Rule
								</Button>
							}
						/>
					}
				/>
			</LayerCard>

			<Dialog open={editorOpen} onOpenChange={setEditorOpen}>
				<DialogContent size="lg">
					<DialogHeader>
						<DialogTitle>{editingId ? 'Edit IP Rule' : 'Add IP Rule'}</DialogTitle>
						<DialogDescription>
							Enter a single IP (auto-normalized to /32 or /128) or a CIDR block.
						</DialogDescription>
					</DialogHeader>

					<div className="flex flex-col gap-basalt-layout">
						{formError ? <Banner tone="danger" size="sm" description={formError} /> : null}

						<Field label="IP or CIDR" hint="e.g. 203.0.113.42, 10.0.0.0/8, 2001:db8::/32" required>
							<Input
								placeholder="203.0.113.42/32"
								value={draft.cidr}
								onChange={(e) => setDraft((d) => ({ ...d, cidr: e.target.value }))}
							/>
						</Field>

						<Field label="Label" required>
							<Input
								placeholder="Office VPN"
								value={draft.label}
								onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
							/>
						</Field>

						<Field
							label="Rule Mode"
							hint={
								draft.mode === 'allow'
									? 'Allow permits matching gateway requests.'
									: 'Deny explicitly blocks matching IPs and overrides Allow rules.'
							}
							required
						>
							<SegmentControl
								appearance="surface"
								fullWidth
								aria-label="Rule Mode"
								value={draft.mode}
								onValueChange={(v) => setDraft((d) => ({ ...d, mode: v as IpRuleMode }))}
								options={[
									{ value: 'allow', label: 'Allow' },
									{ value: 'deny', label: 'Deny' },
								]}
							/>
						</Field>

						<Field label="Note" required={false}>
							<Input
								placeholder="Optional egress context"
								value={draft.note}
								onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
							/>
						</Field>

						<div className="flex items-center gap-basalt-space-sm">
							<Switch
								id="ip-rule-enabled"
								size="sm"
								checked={draft.enabled}
								onCheckedChange={(checked) => setDraft((d) => ({ ...d, enabled: checked }))}
							/>
							<Label htmlFor="ip-rule-enabled" className="cursor-pointer font-normal">
								Enabled
							</Label>
						</div>
					</div>

					<DialogFooter>
						<Button variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
							Cancel
						</Button>
						<Button onClick={() => void handleSave()} loading={saving}>
							{editingId ? 'Save Rule' : 'Add Rule'}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog open={exportOpen} onOpenChange={setExportOpen}>
				<DialogContent size="lg">
					<DialogHeader>
						<DialogTitle>Azure Container Apps Ingress Restrictions</DialogTitle>
						<DialogDescription>
							Copy enabled rules into your ACA Bicep/Terraform <Code>ipSecurityRestrictions</Code>{' '}
							configuration for edge-layer L4 filtering.
						</DialogDescription>
					</DialogHeader>
					<CodeBlock title="ipSecurityRestrictions.json" copyable>
						{exportAcaIngressRulesJson(rules)}
					</CodeBlock>
					<DialogFooter>
						<Button onClick={() => setExportOpen(false)}>Close</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<ConfirmDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleting) setDeleteTarget(null)
				}}
				onConfirm={() => void handleDelete()}
				title={deleteTarget ? `Delete IP rule ${deleteTarget.cidr}?` : 'Delete IP rule?'}
				description={
					deleteTarget ? (
						<>
							This immediately removes &ldquo;{deleteTarget.label}&rdquo; from SQLite and gateway
							evaluation.
						</>
					) : (
						''
					)
				}
				confirmLabel="Delete Rule"
				variant="destructive"
				loading={deleting}
			/>
		</div>
	)
}
