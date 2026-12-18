import { describe, expect, test } from 'bun:test'

import {
	buildAdminHeaderTrail,
	parseAdminRoute,
	serializeAdminRoute,
} from '../../src/viewmodels/navigation.state.ts'

describe('admin navigation ViewModel', () => {
	test('parses and serializes /admin/* paths cleanly', () => {
		expect(parseAdminRoute('/')).toBe('overview')
		expect(parseAdminRoute('/admin')).toBe('overview')
		expect(parseAdminRoute('/admin/')).toBe('overview')
		expect(parseAdminRoute('/admin/live')).toBe('live')
		expect(parseAdminRoute('/admin/live/')).toBe('live')
		expect(parseAdminRoute('/admin/models')).toBe('models')
		expect(parseAdminRoute('/admin/keys/')).toBe('keys')
		expect(parseAdminRoute('/admin/ips')).toBe('ips')
		expect(parseAdminRoute('/admin/logs')).toBe('logs')
		expect(parseAdminRoute('/admin/nonexistent')).toBe('overview')

		expect(serializeAdminRoute('overview')).toBe('/admin/')
		expect(serializeAdminRoute('live')).toBe('/admin/live')
		expect(serializeAdminRoute('models')).toBe('/admin/models')
		expect(serializeAdminRoute('keys')).toBe('/admin/keys')
		expect(serializeAdminRoute('ips')).toBe('/admin/ips')
		expect(serializeAdminRoute('logs')).toBe('/admin/logs')
	})

	test('builds ancestor breadcrumbs without repeating current page', () => {
		expect(buildAdminHeaderTrail('overview')).toEqual({
			title: 'Overview',
			breadcrumbs: [],
		})
		expect(buildAdminHeaderTrail('live')).toEqual({
			title: 'Live Traffic',
			breadcrumbs: [{ label: 'Overview', href: '/admin/' }],
		})
		expect(buildAdminHeaderTrail('models')).toEqual({
			title: 'Models & Routes',
			breadcrumbs: [{ label: 'Overview', href: '/admin/' }],
		})
		expect(buildAdminHeaderTrail('keys')).toEqual({
			title: 'API Keys',
			breadcrumbs: [{ label: 'Overview', href: '/admin/' }],
		})
	})
})
