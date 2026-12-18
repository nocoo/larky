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
	SidebarIconItem,
	SidebarItem,
	SidebarNav,
	SidebarProvider,
	SidebarToggle,
	SidebarUser,
} from '@nocoo/basalt/components/sidebar'
import { ThemeToggle } from '@nocoo/basalt/components/theme-toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@nocoo/basalt/components/tooltip'
import { Activity, Cpu, KeyRound, LayoutDashboard, Radio, ShieldCheck } from '@nocoo/basalt/icons'
import { type ReactNode, useEffect, useRef, useState } from 'react'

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
	const [compact, setCompact] = useState(false)
	const [drawerOpen, setDrawerOpen] = useState(false)
	const menuButtonRef = useRef<HTMLButtonElement | null>(null)

	useEffect(() => {
		const media = window.matchMedia('(max-width: 767px)')
		const sync = () => {
			setCompact(media.matches)
			if (!media.matches) setDrawerOpen(false)
		}
		sync()
		media.addEventListener('change', sync)
		return () => media.removeEventListener('change', sync)
	}, [])

	const closeDrawerOnCompact = () => {
		if (compact) setDrawerOpen(false)
	}

	const renderNavGroups = (isIconOnly: boolean) => {
		const groups: Array<{ id: 'gateway' | 'security'; label: string }> = [
			{ id: 'gateway', label: 'Gateway' },
			{ id: 'security', label: 'Access & Audit' },
		]

		if (isIconOnly) {
			return NAV_ITEMS.map((item) => (
				<Tooltip key={item.route} delayDuration={0}>
					<TooltipTrigger asChild>
						<SidebarIconItem
							href={serializeAdminRoute(item.route)}
							active={activeRoute === item.route}
							aria-label={item.label}
							onClick={closeDrawerOnCompact}
						>
							<item.icon className="size-basalt-icon-lg shrink-0" />
						</SidebarIconItem>
					</TooltipTrigger>
					<TooltipContent side="right" sideOffset={8}>
						{item.label}
					</TooltipContent>
				</Tooltip>
			))
		}

		return groups.map((group) => (
			<SidebarGroup key={group.id} label={group.label} defaultOpen>
				<div className="flex flex-col gap-basalt-nav-gap">
					{NAV_ITEMS.filter((item) => item.group === group.id).map((item) => (
						<SidebarItem
							key={item.route}
							href={serializeAdminRoute(item.route)}
							active={activeRoute === item.route}
							onClick={closeDrawerOnCompact}
						>
							<item.icon className="size-basalt-icon-lg shrink-0" />
							<span className="flex-1 truncate text-left">{item.label}</span>
						</SidebarItem>
					))}
				</div>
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
			<AvatarFallback className="font-medium text-basalt-sm">{fallbackInitials}</AvatarFallback>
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
			<AppShell layout="workspace" className="h-dvh">
				<AppSkipLink href="#larky-main">Skip to main content</AppSkipLink>

				{!compact ? (
					<Sidebar collapsed={collapsed}>
						<SidebarHeader>
							<SidebarBrand
								logo={<LarkyLogo size={24} />}
								name="Larky"
								version={`v${version}`}
								action={<SidebarToggle />}
							/>
						</SidebarHeader>
						<SidebarNav aria-label="Gateway navigation">{renderNavGroups(collapsed)}</SidebarNav>
						{sidebarFooter}
					</Sidebar>
				) : (
					<SidebarDrawer
						open={drawerOpen}
						onOpenChange={setDrawerOpen}
						returnFocusRef={menuButtonRef}
						title="Larky navigation"
						description="Switch gateway management sections"
					>
						<Sidebar resizable={false}>
							<SidebarHeader>
								<SidebarBrand logo={<LarkyLogo size={24} />} name="Larky" version={`v${version}`} />
							</SidebarHeader>
							<SidebarNav aria-label="Gateway navigation">{renderNavGroups(false)}</SidebarNav>
							{sidebarFooter}
						</Sidebar>
					</SidebarDrawer>
				)}

				<AppMain id="larky-main" tabIndex={-1}>
					<AppHeader
						leading={
							compact ? (
								<AppHeaderMenuButton ref={menuButtonRef} onClick={() => setDrawerOpen(true)} />
							) : undefined
						}
						breadcrumbs={[...breadcrumbs]}
						title={headerTitle}
						actions={
							<>
								<GitHubLink repo="nocoo/larky" />
								<ThemeToggle />
							</>
						}
					/>
					<div className="flex min-h-0 min-w-0 flex-1 flex-col px-basalt-space-lg pb-basalt-space-lg md:px-basalt-layout-sm md:pb-basalt-layout-sm">
						<ContentIsland>{children}</ContentIsland>
					</div>
				</AppMain>
			</AppShell>
		</SidebarProvider>
	)
}
