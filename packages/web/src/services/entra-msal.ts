import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-browser'
import type { AdminEntraPublicConfig } from '@larky/shared'

const MSAL_SCOPES = ['openid', 'profile', 'email']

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
				cacheLocation: 'sessionStorage',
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
	return msal.handleRedirectPromise({ navigateToLoginRequestUrl: false })
}

export async function clearEntraMsalCache(cfg: AdminEntraPublicConfig): Promise<void> {
	try {
		const msal = await getMsalApp(cfg)
		await msal.clearCache()
	} catch {
		// Ignore MSAL cache cleanup errors during sign-out
	}
}
