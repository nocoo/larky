import type { AdminAuthStatus } from '@larky/shared'
import { Banner } from '@nocoo/basalt/components/banner'
import { Button } from '@nocoo/basalt/components/button'
import { ThemeToggle } from '@nocoo/basalt/components/theme-toggle'
import { useEffect, useState } from 'react'
import { startEntraLogin } from '../services/entra-msal.ts'
import { LarkyLogo } from './LarkyLogo.tsx'

const BADGE_CARD_SHADOW = [
	'0 1px 2px rgba(0,0,0,0.06)',
	'0 4px 8px rgba(0,0,0,0.04)',
	'0 12px 24px rgba(0,0,0,0.06)',
	'0 24px 48px rgba(0,0,0,0.04)',
	'0 0 0 0.5px rgba(0,0,0,0.02)',
	'0 0 60px rgba(0,0,0,0.03)',
].join(', ')

const BARCODE_BARS = [2, 1, 3, 1, 2, 1, 1, 3, 1, 2, 1, 3, 2, 1, 1, 2, 3, 1, 2, 1] as const

function Barcode() {
	return (
		<div className="flex h-full items-stretch gap-[1.5px]" aria-hidden="true">
			{BARCODE_BARS.map((w, i) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: static barcode pattern
					key={`bar-${i}`}
					className="rounded-[0.5px] bg-basalt-primary-foreground"
					style={{ width: `${w * 1.5}px`, opacity: i % 3 === 0 ? 0.9 : 0.5 }}
				/>
			))}
		</div>
	)
}

function MicrosoftMark() {
	return (
		<svg viewBox="0 0 21 21" className="size-basalt-icon-lg shrink-0" aria-hidden="true">
			<rect x="1" y="1" width="9" height="9" fill="#F25022" />
			<rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
			<rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
			<rect x="11" y="11" width="9" height="9" fill="#FFB900" />
		</svg>
	)
}

export function LoginBadge({
	authStatus,
	initialError = '',
}: {
	authStatus: AdminAuthStatus
	initialError?: string
}) {
	const [entraPending, setEntraPending] = useState(false)
	const [error, setError] = useState(initialError)

	useEffect(() => {
		setError(initialError)
	}, [initialError])

	const hasEntra = Boolean(authStatus.entra)
	const now = new Date()
	const badgeDateId = `ID ${now.getFullYear()}-${now.toISOString().slice(5, 10).replace('-', '')}`

	const handleEntraSignIn = async () => {
		if (!authStatus.entra) return
		setEntraPending(true)
		setError('')
		try {
			await startEntraLogin(authStatus.entra)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Microsoft sign-in failed.')
			setEntraPending(false)
		}
	}

	return (
		<main className="basalt-ui relative flex min-h-dvh flex-col bg-basalt-background">
			<div className="flex flex-1 items-center justify-center px-basalt-layout py-16">
				<div
					className="pointer-events-none absolute inset-0"
					aria-hidden="true"
					style={{
						background: [
							'radial-gradient(ellipse 70% 55% at 50% 50%,',
							'hsl(var(--basalt-foreground) / 0.045) 0%,',
							'hsl(var(--basalt-foreground) / 0.042) 10%,',
							'hsl(var(--basalt-foreground) / 0.036) 20%,',
							'hsl(var(--basalt-foreground) / 0.028) 32%,',
							'hsl(var(--basalt-foreground) / 0.020) 45%,',
							'hsl(var(--basalt-foreground) / 0.012) 58%,',
							'hsl(var(--basalt-foreground) / 0.006) 72%,',
							'hsl(var(--basalt-foreground) / 0.002) 86%,',
							'transparent 100%)',
						].join(' '),
					}}
				/>

				<div className="absolute top-4 right-4 z-10 flex items-center gap-basalt-space-xs">
					<ThemeToggle />
				</div>

				<div className="flex flex-col items-center">
					<div
						data-basalt-surface-root=""
						data-testid="login-badge"
						className="relative flex min-h-[calc(18rem*86/54)] w-72 max-w-full flex-col overflow-hidden rounded-2xl bg-basalt-card ring-1 ring-basalt-border/80 animate-basalt-tab-in motion-reduce:animate-none"
						style={{ boxShadow: BADGE_CARD_SHADOW }}
					>
						<div className="bg-basalt-primary px-5 py-4">
							<div className="flex items-center justify-between">
								<div
									className="h-4 w-8 rounded-full bg-basalt-background/80"
									aria-hidden="true"
									style={{
										boxShadow:
											'inset 0 1.5px 3px rgba(0,0,0,0.35), inset 0 -0.5px 1px rgba(255,255,255,0.1)',
									}}
								/>
								<div className="flex items-center gap-2">
									<LarkyLogo size={16} inverted />
									<span className="text-basalt-md font-semibold text-basalt-primary-foreground">
										Larky
									</span>
								</div>
								<span className="text-[10px] font-medium uppercase tracking-widest text-basalt-primary-foreground/70">
									ADMIN
								</span>
							</div>
							<div className="mt-3 flex items-center justify-between">
								<span className="font-mono text-[9px] tracking-wider text-basalt-primary-foreground/50">
									{badgeDateId}
								</span>
								<div className="h-6">
									<Barcode />
								</div>
							</div>
						</div>

						<div className="flex flex-1 flex-col px-6 pt-6">
							<div className="flex shrink-0 flex-col items-center">
								<div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full bg-basalt-secondary p-3 ring-1 ring-basalt-border">
									<LarkyLogo size={40} />
								</div>

								<h1 className="mt-5 shrink-0 text-basalt-xl font-semibold text-basalt-foreground">
									Welcome to Larky
								</h1>
								<p className="mt-1.5 shrink-0 text-center text-basalt-sm text-basalt-muted-foreground">
									Azure AI identity-translating gateway.
								</p>

								{error ? (
									<Banner tone="danger" size="sm" description={error} className="mt-3 w-full" />
								) : null}
							</div>

							<div className="mt-5 h-px w-full shrink-0 bg-basalt-border" />

							<div className="my-4 w-full shrink-0">
								{hasEntra ? (
									<Button
										type="button"
										variant="outline"
										className="w-full"
										icon={<MicrosoftMark />}
										loading={entraPending}
										onClick={() => void handleEntraSignIn()}
									>
										Sign in with Microsoft
									</Button>
								) : (
									<p className="text-center text-basalt-xs text-basalt-muted-foreground">
										Browser sign-in requires Microsoft Entra ID. Configure Entra settings or use
										Bearer token API access.
									</p>
								)}
							</div>
						</div>

						<div className="mt-auto flex shrink-0 items-center justify-center gap-1.5 border-t border-basalt-border bg-basalt-secondary/50 px-5 py-2.5">
							<div
								className={`h-1.5 w-1.5 animate-pulse rounded-full motion-reduce:animate-none ${
									hasEntra ? 'bg-basalt-success' : 'bg-basalt-warning'
								}`}
							/>
							<p className="whitespace-nowrap text-[10px] text-basalt-muted-foreground">
								{hasEntra ? 'Microsoft Entra ID · HttpOnly Session' : 'Entra ID Not Configured'}
							</p>
						</div>
					</div>
				</div>
			</div>
		</main>
	)
}
