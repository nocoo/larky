import type { AdminAuthStatus } from '@larky/shared'
import {
	LoginBadge as BasaltLoginBadge,
	LoginProviderButton,
	LoginScreen,
} from '@nocoo/basalt/components/login-badge'
import { ThemeToggle } from '@nocoo/basalt/components/theme-toggle'
import { useEffect, useState } from 'react'
import { startEntraLogin } from '../services/entra-msal.ts'
import { LarkyLogo } from './LarkyLogo.tsx'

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
		<LoginScreen actions={<ThemeToggle />}>
			<BasaltLoginBadge
				data-testid="login-badge"
				brandName="Larky"
				brandLogo={<LarkyLogo size={18} />}
				roleLabel="ADMIN"
				mark={
					<img
						src="/admin/login-mark.png"
						alt=""
						width={80}
						height={80}
						aria-hidden="true"
						className="size-full object-cover"
					/>
				}
				title="Welcome to Larky"
				subtitle="Azure AI identity-translating gateway."
				error={error || undefined}
				status={hasEntra ? 'Microsoft Entra ID' : 'Entra ID Not Configured'}
				statusTone={hasEntra ? 'success' : 'warning'}
			>
				{hasEntra ? (
					<>
						<LoginProviderButton
							provider="microsoft"
							loading={entraPending}
							onClick={() => void handleEntraSignIn()}
						>
							Sign in with Microsoft
						</LoginProviderButton>
						<p className="text-center text-basalt-xs text-basalt-muted-foreground">
							Authorized Microsoft Entra principals only.
						</p>
					</>
				) : (
					<p className="text-center text-basalt-xs text-basalt-muted-foreground">
						Browser sign-in requires Microsoft Entra ID. Configure Entra settings or use Bearer
						token API access.
					</p>
				)}
			</BasaltLoginBadge>
		</LoginScreen>
	)
}
