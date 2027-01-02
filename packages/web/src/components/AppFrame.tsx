import type { AdminSessionUser } from '@larky/shared'
import { AppHeader, AppHeaderMenuButton, GitHubLink } from '@nocoo/basalt/components/app-header'
import { AppMain, AppShell, AppSkipLink } from '@nocoo/basalt/components/app-shell'
import {
	Avatar,
	AvatarFallback,
	AvatarImage,
	AvatarInitials,
} from '@nocoo/basalt/components/avatar'
import {
	ContentIsland,
	Sidebar,
	SidebarBrand,
	SidebarDrawer,
	SidebarFooter,
	SidebarGroup,
	SidebarHeader,
	SidebarItem,
	SidebarNav,
	SidebarProvider,
	SidebarToggle,
	SidebarUser,
} from '@nocoo/basalt/components/sidebar'
import { ThemeToggle } from '@nocoo/basalt/components/theme-toggle'
import { Activity, Cpu, KeyRound, LayoutDashboard, Radio, ShieldCheck } from '@nocoo/basalt/icons'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import {
	type AdminBreadcrumbItem,
	type AdminRoute,
	serializeAdminRoute,
} from '../viewmodels/navigation.state.ts'
import { LarkyLogo } from './LarkyLogo.tsx'

const NAV_ITEMS: Array<{
	route: AdminRoute
	label: string
	group: 'gateway' | 'security'
	icon: typeof Cpu
}> = [
	{ route: 'overview', label: 'Overview', group: 'gateway', icon: LayoutDashboard },
	{ route: 'live', label: 'Live Traffic', group: 'gateway', icon: Radio },
	{ route: 'models', label: 'Models & Routes', group: 'gateway', icon: Cpu },
	{ route: 'keys', label: 'API Keys', group: 'security', icon: KeyRound },
	{ route: 'ips', label: 'IP Rules', group: 'security', icon: ShieldCheck },
	{ route: 'logs', label: 'Audit & Settings', group: 'security', icon: Activity },
]

function resolveUserProfile(user: AdminSessionUser | null, authRequired: boolean) {
	if (user) {
		const name = user.name?.trim() || user.email?.trim() || 'Admin'
		const email = user.email?.trim() || undefined
		return {
			name,
			email,
			colorKey: user.oid || user.email || name,
			initials: undefined as string | undefined,
		}
	}
	if (authRequired) {
		return {
			name: 'Administrator',
			email: 'Token session',
			colorKey: 'larky-token-admin',
			initials: 'AD',
		}
	}
	return {
		name: 'Local Admin',
		email: 'Open dev session',
		colorKey: 'larky-local-admin',
		initials: 'LA',
	}
}

export function AppFrame({
	activeRoute,
	breadcrumbs,
	headerTitle,
	version,
	authRequired,
	user,
	avatarUrl = null,
	onSignOut,
	children,
}: {
	activeRoute: AdminRoute
	breadcrumbs: readonly AdminBreadcrumbItem[]
	headerTitle: string
	version: string
	authRequired: boolean
	user: AdminSessionUser | null
	avatarUrl?: string | null
	onSignOut: () => void
	children: ReactNode
}) {
	const [collapsed, setCollapsed] = useState(false)
	const [drawerOpen, setDrawerOpen] = useState(false)
	const menuButtonRef = useRef<HTMLButtonElement | null>(null)
	const mobileNavId = useId()

	useEffect(() => {
		void activeRoute
		setDrawerOpen(false)
	}, [activeRoute])

	const renderNavGroups = (onItemSelect?: () => void) => {
		const groups: Array<{ id: 'gateway' | 'security'; label: string }> = [
			{ id: 'gateway', label: 'Gateway' },
			{ id: 'security', label: 'Access & Audit' },
		]

		return groups.map((group) => (
			<SidebarGroup key={group.id} label={group.label} defaultOpen>
				{NAV_ITEMS.filter((item) => item.group === group.id).map((item) => (
					<SidebarItem
						key={item.route}
						icon={<item.icon />}
						label={item.label}
						href={serializeAdminRoute(item.route)}
						active={activeRoute === item.route}
						onClick={onItemSelect}
					/>
				))}
			</SidebarGroup>
		))
	}

	const profile = resolveUserProfile(user, authRequired)
	const fallbackInitials =
		profile.initials ??
		profile.name
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0]?.toUpperCase() ?? '')
			.join('')

	const userAvatar = avatarUrl ? (
		<Avatar>
			<AvatarImage src={avatarUrl} alt={profile.name} className="object-cover" />
			<AvatarFallback className="font-medium">{fallbackInitials}</AvatarFallback>
		</Avatar>
	) : (
		<AvatarInitials name={profile.name} colorKey={profile.colorKey} initials={profile.initials} />
	)

	const sidebarFooter = (
		<SidebarFooter>
			<SidebarUser
				name={profile.name}
				email={profile.email}
				avatar={userAvatar}
				onSignOut={authRequired ? onSignOut : undefined}
				signOutLabel="Sign out"
			/>
		</SidebarFooter>
	)

	return (
		<SidebarProvider collapsed={collapsed} onCollapsedChange={setCollapsed}>
			<AppShell>
				<AppSkipLink href="#larky-main">Skip to main content</AppSkipLink>

				<Sidebar className="hidden md:flex" collapsed={collapsed}>
					<SidebarHeader>
						<SidebarBrand
							logo={<LarkyLogo size={24} />}
							name="Larky"
							version={`v${version}`}
							action={<SidebarToggle />}
						/>
					</SidebarHeader>
					<SidebarNav aria-label="Gateway navigation">{renderNavGroups()}</SidebarNav>
					{sidebarFooter}
				</Sidebar>

				<SidebarDrawer
					id={mobileNavId}
					open={drawerOpen}
					onOpenChange={setDrawerOpen}
					returnFocusRef={menuButtonRef}
					title="Larky navigation"
					description="Switch gateway management sections"
				>
					<Sidebar resizable={false}>
						<SidebarHeader>
							<SidebarBrand
								logo={<LarkyLogo size={24} />}
								name="Larky"
								version={`v${version}`}
								action={<SidebarToggle mode="dismiss" onDismiss={() => setDrawerOpen(false)} />}
							/>
						</SidebarHeader>
						<SidebarNav aria-label="Gateway navigation">
							{renderNavGroups(() => setDrawerOpen(false))}
						</SidebarNav>
						{sidebarFooter}
					</Sidebar>
				</SidebarDrawer>

				<AppMain id="larky-main" tabIndex={-1}>
					<AppHeader
						leading={
							<AppHeaderMenuButton
								ref={menuButtonRef}
								className="md:hidden"
								aria-expanded={drawerOpen}
								aria-controls={mobileNavId}
								onClick={() => setDrawerOpen(true)}
							/>
						}
						breadcrumbs={[...breadcrumbs]}
						title={headerTitle}
						titleAs="span"
						actions={
							<>
								<GitHubLink repo="nocoo/larky" />
								<ThemeToggle />
							</>
						}
					/>
					<ContentIsland>{children}</ContentIsland>
				</AppMain>
			</AppShell>
		</SidebarProvider>
	)
}
