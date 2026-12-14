import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-browser'
import type { AdminEntraPublicConfig } from '@larky/shared'

const MSAL_SCOPES = ['openid', 'profile', 'email', 'User.Read']

let cachedMsal: { key: string; promise: Promise<PublicClientApplication> } | null = null

async function getMsalApp(cfg: AdminEntraPublicConfig): Promise<PublicClientApplication> {
	const key = `${cfg.clientId}:${cfg.authority}:${cfg.redirectUri}`
	if (cachedMsal?.key === key) {
		return cachedMsal.promise
	}
	const promise = (async () => {
		const { PublicClientApplication: MsalClient } = await import('@azure/msal-browser')
		const pca = new MsalClient({
			auth: {
				clientId: cfg.clientId,
				authority: cfg.authority,
				redirectUri: cfg.redirectUri,
			},
			cache: {
				cacheLocation: 'localStorage',
			},
		})
		await pca.initialize()
		return pca
	})()
	cachedMsal = { key, promise }
	try {
		return await promise
	} catch (err) {
		if (cachedMsal?.promise === promise) cachedMsal = null
		throw err
	}
}

export async function startEntraLogin(cfg: AdminEntraPublicConfig): Promise<void> {
	const msal = await getMsalApp(cfg)
	await msal.loginRedirect({ scopes: MSAL_SCOPES })
}

export async function completeEntraRedirect(
	cfg: AdminEntraPublicConfig,
): Promise<AuthenticationResult | null> {
	const msal = await getMsalApp(cfg)
	const result = await msal.handleRedirectPromise({ navigateToLoginRequestUrl: false })
	if (result?.account) {
		msal.setActiveAccount(result.account)
	}
	return result
}

export async function acquireEntraGraphToken(
	cfg: AdminEntraPublicConfig,
	loginHint?: string,
): Promise<string | null> {
	try {
		const msal = await getMsalApp(cfg)
		const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0]
		if (account) {
			try {
				const silent = await msal.acquireTokenSilent({
					scopes: ['User.Read'],
					account,
				})
				if (silent.accessToken?.trim()) return silent.accessToken.trim()
			} catch {
				// Fall through to ssoSilent
			}
		}

		const sso = await msal.ssoSilent({
			scopes: ['User.Read'],
			...(loginHint?.trim() ? { loginHint: loginHint.trim() } : {}),
		})
		if (sso.account) {
			msal.setActiveAccount(sso.account)
		}
		return sso.accessToken?.trim() || null
	} catch {
		return null
	}
}

export async function clearEntraMsalCache(cfg: AdminEntraPublicConfig): Promise<void> {
	try {
		const msal = await getMsalApp(cfg)
		await msal.clearCache()
	} catch {
		// Ignore MSAL cache cleanup errors during sign-out
	}
}
