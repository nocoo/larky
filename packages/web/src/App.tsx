import type { AdminAuthStatus, AdminOverviewResponse } from '@larky/shared'
import { LoadingScreen } from '@nocoo/basalt/components/loading-screen'
import { toast, Toaster } from '@nocoo/basalt/components/toast'
import { TooltipProvider } from '@nocoo/basalt/components/tooltip'
import { AccentProvider } from '@nocoo/basalt/providers/accent'
import { type LinkComponent, LinkProvider } from '@nocoo/basalt/providers/link'
import { ThemeProvider } from '@nocoo/basalt/providers/theme'
import {
	type AnchorHTMLAttributes,
	forwardRef,
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'

import rootPkg from '../../../package.json'
import { AppFrame } from './components/AppFrame.tsx'
import { LarkyLogo } from './components/LarkyLogo.tsx'
import { LoginBadge } from './components/LoginBadge.tsx'
import { PageSkeleton } from './components/PageSkeleton.tsx'
import {
	AdminApiError,
	exchangeEntraIdToken,
	fetchAuthStatus,
	fetchOverview,
	logoutAdmin,
	syncAdminAvatar,
} from './services/admin-api.ts'
import {
	acquireEntraGraphToken,
	clearEntraMsalCache,
	completeEntraRedirect,
} from './services/entra-msal.ts'
import {
	type AdminRoute,
	buildAdminHeaderTrail,
	parseAdminRoute,
	serializeAdminRoute,
} from './viewmodels/navigation.state.ts'

const OverviewView = lazy(() =>
	import('./views/OverviewView.tsx').then((m) => ({ default: m.OverviewView })),
)
const LiveTrafficView = lazy(() =>
	import('./views/LiveTrafficView.tsx').then((m) => ({ default: m.LiveTrafficView })),
)
const ModelsView = lazy(() =>
	import('./views/ModelsView.tsx').then((m) => ({ default: m.ModelsView })),
)
const KeysView = lazy(() => import('./views/KeysView.tsx').then((m) => ({ default: m.KeysView })))
const IpRulesView = lazy(() =>
	import('./views/IpRulesView.tsx').then((m) => ({ default: m.IpRulesView })),
)
const AuditLogsView = lazy(() =>
	import('./views/AuditLogsView.tsx').then((m) => ({ default: m.AuditLogsView })),
)

export function App() {
	const [route, setRoute] = useState<AdminRoute>(() => parseAdminRoute(window.location.pathname))
	const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null)
	const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
	const [loginError, setLoginError] = useState('')
	const [overview, setOverview] = useState<AdminOverviewResponse | null>(null)
	const [overviewLoading, setOverviewLoading] = useState(true)
	const [overviewError, setOverviewError] = useState('')

	const navigate = useCallback((next: AdminRoute) => {
		const url = serializeAdminRoute(next)
		if (window.location.pathname !== url) {
			window.history.pushState(null, '', url)
		}
		setRoute(next)
	}, [])

	const navigateRef = useRef(navigate)
	navigateRef.current = navigate

	useEffect(() => {
		const onPopState = () => setRoute(parseAdminRoute(window.location.pathname))
		window.addEventListener('popstate', onPopState)
		return () => window.removeEventListener('popstate', onPopState)
	}, [])

	const loadOverview = useCallback(async () => {
		setOverviewLoading(true)
		setOverviewError('')
		try {
			const data = await fetchOverview()
			setOverview(data)
		} catch (err) {
			if (err instanceof AdminApiError && err.status === 401) {
				setAuthStatus((prev) =>
					prev
						? { ...prev, authenticated: false, user: null }
						: {
								authRequired: true,
								authenticated: false,
								mode: 'token',
								entra: null,
								user: null,
							},
				)
				return
			}
			setOverviewError(err instanceof Error ? err.message : 'Failed to load overview')
		} finally {
			setOverviewLoading(false)
		}
	}, [])

	const bootstrapAuth = useCallback(async () => {
		try {
			const status = await fetchAuthStatus()

			if (window.location.pathname === '/auth/callback' && status.entra) {
				try {
					const msalResult = await completeEntraRedirect(status.entra)
					if (msalResult?.idToken) {
						const graphToken =
							msalResult.accessToken || (await acquireEntraGraphToken(status.entra))
						const exchanged = await exchangeEntraIdToken(msalResult.idToken, graphToken)
						window.history.replaceState(null, '', '/admin/')
						setRoute('overview')
						setAuthStatus({
							...status,
							authenticated: true,
							user: exchanged.user,
						})
						setAvatarUrl(exchanged.user.avatarUrl ?? null)
						await loadOverview()
						return
					}
					window.history.replaceState(null, '', '/admin/')
					setRoute('overview')
				} catch (err) {
					window.history.replaceState(null, '', '/admin/')
					setRoute('overview')
					setLoginError(
						err instanceof Error ? err.message : 'Microsoft Entra sign-in verification failed.',
					)
					setAuthStatus({ ...status, authenticated: false, user: null })
					setOverviewLoading(false)
					return
				}
			}

			setAuthStatus(status)
			setAvatarUrl(status.user?.avatarUrl ?? null)
			if (status.authenticated && status.entra && status.user?.oid && !status.user.avatarUrl) {
				void acquireEntraGraphToken(status.entra, status.user.email).then((token) => {
					if (!token) return
					void syncAdminAvatar(token)
						.then((res) => {
							if (res.avatarUrl) setAvatarUrl(res.avatarUrl)
						})
						.catch(() => {})
				})
			}
			if (!status.authRequired || status.authenticated) {
				await loadOverview()
			} else {
				setOverviewLoading(false)
			}
		} catch (err) {
			setAuthStatus({
				authRequired: false,
				authenticated: true,
				mode: 'none',
				entra: null,
				user: null,
			})
			setOverviewError(err instanceof Error ? err.message : 'Failed to reach Larky API')
			setOverviewLoading(false)
		}
	}, [loadOverview])

	useEffect(() => {
		void bootstrapAuth()
	}, [bootstrapAuth])

	const handleSignOut = useCallback(async () => {
		try {
			await logoutAdmin()
			if (authStatus?.entra) {
				await clearEntraMsalCache(authStatus.entra)
			}
			setOverview(null)
			setAvatarUrl(null)
			setAuthStatus((prev) => (prev ? { ...prev, authenticated: false, user: null } : prev))
			toast.success('Signed out')
		} catch (err) {
			toast.danger(err instanceof Error ? err.message : 'Sign out failed')
		}
	}, [authStatus?.entra])

	const SpaLink = useMemo<LinkComponent>(() => {
		const LarkySpaLink = forwardRef<
			HTMLAnchorElement,
			{
				href: string
				className?: string
				children?: ReactNode
			} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'className' | 'children'>
		>(function LarkySpaLink({ href, className, children, onClick, target, ...rest }, ref) {
			return (
				<a
					ref={ref}
					{...rest}
					href={href}
					target={target}
					className={className}
					onClick={(event) => {
						onClick?.(event)
						if (
							event.defaultPrevented ||
							event.button !== 0 ||
							event.metaKey ||
							event.altKey ||
							event.ctrlKey ||
							event.shiftKey ||
							target === '_blank' ||
							!href.startsWith('/admin')
						) {
							return
						}
						event.preventDefault()
						navigateRef.current(parseAdminRoute(href))
					}}
				>
					{children}
				</a>
			)
		})
		LarkySpaLink.displayName = 'LarkySpaLink'
		return LarkySpaLink
	}, [])

	const headerTrail = useMemo(() => buildAdminHeaderTrail(route), [route])

	const renderContent = () => {
		switch (route) {
			case 'overview':
				return (
					<OverviewView
						overview={overview}
						loading={overviewLoading}
						error={overviewError}
						onRefresh={() => void loadOverview()}
						onNavigate={navigate}
					/>
				)
			case 'live':
				return <LiveTrafficView />
			case 'models':
				return <ModelsView onChanged={() => void loadOverview()} />
			case 'keys':
				return <KeysView onChanged={() => void loadOverview()} />
			case 'ips':
				return <IpRulesView onChanged={() => void loadOverview()} />
			case 'logs':
				return overview ? (
					<AuditLogsView
						settings={overview.settings}
						onSettingsChanged={() => void loadOverview()}
					/>
				) : (
					<PageSkeleton />
				)
		}
	}

	return (
		<ThemeProvider defaultTheme="system">
			<AccentProvider defaultAccent="primary">
				<TooltipProvider delayDuration={200}>
					<LinkProvider render={SpaLink}>
						<Toaster />
						{authStatus === null ? (
							<LoadingScreen label="Connecting to Larky…" mark={<LarkyLogo size={48} />} />
						) : authStatus.authRequired && !authStatus.authenticated ? (
							<LoginBadge authStatus={authStatus} initialError={loginError} />
						) : (
							<AppFrame
								activeRoute={route}
								breadcrumbs={headerTrail.breadcrumbs}
								headerTitle={headerTrail.title}
								version={overview?.version ?? rootPkg.version}
								authRequired={authStatus.authRequired}
								user={authStatus.user}
								avatarUrl={avatarUrl}
								onSignOut={() => void handleSignOut()}
							>
								<Suspense fallback={<PageSkeleton />}>
									<div
										key={route}
										className="flex min-h-0 min-w-0 flex-col animate-basalt-tab-in motion-reduce:animate-none"
									>
										{renderContent()}
									</div>
								</Suspense>
							</AppFrame>
						)}
					</LinkProvider>
				</TooltipProvider>
			</AccentProvider>
		</ThemeProvider>
	)
}
