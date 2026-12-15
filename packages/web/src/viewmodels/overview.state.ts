import type { AdminOverviewResponse, ObservedModelStat } from '@larky/shared'

export interface OverviewMetricCard {
	id: string
	title: string
	value: string
	subtitle: string
}

export interface ObservedModelRow extends ObservedModelStat {
	sharePct: number
	errorRatePct: string
}

export function buildObservedModelRows(models: readonly ObservedModelStat[]): ObservedModelRow[] {
	const total = models.reduce((sum, item) => sum + item.requests24h, 0)
	return models.map((item) => ({
		...item,
		sharePct: total > 0 ? Math.round((item.requests24h / total) * 1000) / 10 : 0,
		errorRatePct: computeErrorRatePct(item.requests24h, item.errors24h),
	}))
}

export function formatUptime(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds))
	const days = Math.floor(safe / 86_400)
	const hours = Math.floor((safe % 86_400) / 3600)
	const minutes = Math.floor((safe % 3600) / 60)
	const secs = safe % 60

	if (days > 0) return `${days}d ${hours}h`
	if (hours > 0) return `${hours}h ${minutes}m`
	if (minutes > 0) return `${minutes}m ${secs}s`
	return `${secs}s`
}

export function computeErrorRatePct(requests24h: number, errors24h: number): string {
	if (requests24h <= 0) return '0.0%'
	return `${((errors24h / requests24h) * 100).toFixed(1)}%`
}

export function buildOverviewMetrics(overview: AdminOverviewResponse): OverviewMetricCard[] {
	const { counts, settings } = overview
	const errorRate = computeErrorRatePct(counts.requests24h, counts.errors24h)
	return [
		{
			id: 'models',
			title: 'Active Models',
			value: `${counts.routesEnabled} / ${counts.routesTotal}`,
			subtitle: 'Declarative upstream routes',
		},
		{
			id: 'keys',
			title: 'Proxy API Keys',
			value: `${counts.keysEnabled} / ${counts.keysTotal}`,
			subtitle: 'SHA-256 scoped caller keys',
		},
		{
			id: 'ips',
			title: 'IP Rules',
			value: `${counts.ipAllowEnabled} allow · ${counts.ipDenyEnabled} deny`,
			subtitle: settings.enforceIpAllowlist
				? 'Allowlist enforced'
				: 'Allowlist relaxed (deny active)',
		},
		{
			id: 'traffic',
			title: '24h Requests',
			value: String(counts.requests24h),
			subtitle: `${errorRate} errors · ${counts.avgLatencyMs}ms avg · ${counts.wsSessions24h} WS`,
		},
	]
}
