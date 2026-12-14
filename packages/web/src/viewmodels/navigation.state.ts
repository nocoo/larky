export type AdminRoute = 'overview' | 'live' | 'models' | 'keys' | 'ips' | 'logs'

export interface AdminBreadcrumbItem {
	label: string
	href?: string
}

export interface AdminHeaderTrail {
	title: string
	breadcrumbs: AdminBreadcrumbItem[]
}

const ROUTE_TITLES: Record<AdminRoute, string> = {
	overview: 'Overview',
	live: 'Live Traffic',
	models: 'Models & Routes',
	keys: 'API Keys',
	ips: 'IP Rules',
	logs: 'Audit & Settings',
}

export function parseAdminRoute(pathname: string): AdminRoute {
	const cleaned = pathname.replace(/^\/admin\/?/, '').replace(/\/+$/, '')
	switch (cleaned) {
		case 'live':
			return 'live'
		case 'models':
			return 'models'
		case 'keys':
			return 'keys'
		case 'ips':
			return 'ips'
		case 'logs':
			return 'logs'
		default:
			return 'overview'
	}
}

export function serializeAdminRoute(route: AdminRoute): string {
	return route === 'overview' ? '/admin/' : `/admin/${route}`
}

export function buildAdminHeaderTrail(route: AdminRoute): AdminHeaderTrail {
	if (route === 'overview') {
		return { title: ROUTE_TITLES.overview, breadcrumbs: [] }
	}
	return {
		title: ROUTE_TITLES[route],
		breadcrumbs: [{ label: ROUTE_TITLES.overview, href: '/admin/' }],
	}
}
