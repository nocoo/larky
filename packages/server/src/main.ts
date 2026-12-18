import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { AzureBlobSqliteSync } from './db/blob-sync.ts'
import { ManagedIdentityTokenCache } from './gateway/token-cache.ts'
import { createLarkyServer } from './server.ts'

function resolveDefaultStaticDir(): string | undefined {
	if (process.env.LARKY_STATIC_DIR) {
		return process.env.LARKY_STATIC_DIR
	}
	const candidates = [
		resolve(import.meta.dir, '../../web/dist'),
		resolve(process.cwd(), 'packages/web/dist'),
	]
	return candidates.find((dir) => existsSync(dir))
}

const dbPath = process.env.LARKY_DB_PATH ?? './data/larky.db'
const stateBlobUrl = process.env.LARKY_STATE_BLOB_URL?.trim()
const tokenCache = new ManagedIdentityTokenCache({
	defaultClientId: process.env.AZURE_CLIENT_ID,
})

let blobSync: AzureBlobSqliteSync | undefined
let hydratedFromBlob = false

if (stateBlobUrl && dbPath !== ':memory:') {
	blobSync = new AzureBlobSqliteSync({
		blobUrl: stateBlobUrl,
		dbPath,
		tokenCache,
	})
	hydratedFromBlob = await blobSync.hydrate()
}

const handle = createLarkyServer({
	dbPath,
	staticDir: resolveDefaultStaticDir(),
	tokenCache,
	blobSync,
})

if (blobSync && !hydratedFromBlob) {
	await blobSync.syncNow(handle.store)
}

console.log(
	JSON.stringify({
		event: 'larky_started',
		baseUrl: handle.baseUrl,
		adminUrl: `${handle.baseUrl}/admin/`,
		dbPath,
		blobPersistence: Boolean(blobSync),
		hydratedFromBlob,
		entraEnabled: Boolean(
			(process.env.AUTH_MICROSOFT_ENTRA_ID_ID ?? process.env.LARKY_ENTRA_CLIENT_ID)?.trim(),
		),
	}),
)

const shutdown = async () => {
	if (blobSync) {
		try {
			await blobSync.flush()
		} catch {
			// Best-effort flush on exit
		}
	}
	handle.stop()
	process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
