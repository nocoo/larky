import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-browser'
import type { AdminEntraPublicConfig } from '@larky/shared'

const MSAL_SCOPES = ['openid', 'profile', 'email', 'User.Read']
const AVATAR_STORAGE_PREFIX = 'larky:avatar:'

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

function blobToDataUrl(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			if (typeof reader.result === 'string') resolve(reader.result)
			else reject(new Error('Invalid avatar payload'))
		}
		reader.onerror = () => reject(reader.error ?? new Error('Failed to decode avatar'))
		reader.readAsDataURL(blob)
	})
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

export async function fetchEntraProfilePhoto(
	cfg: AdminEntraPublicConfig,
	oid: string,
	initialAccessToken?: string,
): Promise<string | null> {
	const storageKey = `${AVATAR_STORAGE_PREFIX}${oid}`
	try {
		const cached = window.sessionStorage.getItem(storageKey)
		if (cached === 'none') return null
		if (cached?.startsWith('data:image/')) return cached
	} catch {
		// sessionStorage may be unavailable
	}

	try {
		let accessToken = initialAccessToken?.trim() ?? ''
		if (!accessToken) {
			const msal = await getMsalApp(cfg)
			const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0]
			if (!account) return null
			const silent = await msal.acquireTokenSilent({
				scopes: ['User.Read'],
				account,
			})
			accessToken = silent.accessToken
		}
		if (!accessToken) return null

		const res = await fetch('https://graph.microsoft.com/v1.0/me/photos/96x96/$value', {
			headers: { Authorization: `Bearer ${accessToken}` },
			signal: AbortSignal.timeout(4000),
		})
		if (!res.ok) {
			if (res.status === 404) {
				try {
					window.sessionStorage.setItem(storageKey, 'none')
				} catch {
					// ignore
				}
			}
			return null
		}
		const blob = await res.blob()
		if (blob.size < 64) return null
		const dataUrl = await blobToDataUrl(blob)
		if (!dataUrl.startsWith('data:image/')) return null
		try {
			window.sessionStorage.setItem(storageKey, dataUrl)
		} catch {
			// ignore storage quota errors
		}
		return dataUrl
	} catch {
		return null
	}
}

export async function clearEntraMsalCache(cfg: AdminEntraPublicConfig): Promise<void> {
	try {
		for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
			const key = window.sessionStorage.key(i)
			if (key?.startsWith(AVATAR_STORAGE_PREFIX)) {
				window.sessionStorage.removeItem(key)
			}
		}
	} catch {
		// ignore
	}
	try {
		const msal = await getMsalApp(cfg)
		await msal.clearCache()
	} catch {
		// Ignore MSAL cache cleanup errors during sign-out
	}
}
