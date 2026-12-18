import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

import type { ManagedIdentityTokenCache } from '../gateway/token-cache.ts'
import type { SqliteStore } from './store.ts'

const STORAGE_SCOPE = 'https://storage.azure.com/.default'
const BLOB_API_VERSION = '2023-11-03'

export interface AzureBlobSqliteSyncOptions {
	blobUrl: string
	dbPath: string
	tokenCache: ManagedIdentityTokenCache
	fetchImpl?: typeof fetch
	onError?: (err: unknown) => void
}

export class AzureBlobSqliteSync {
	private readonly blobUrl: string
	private readonly dbPath: string
	private readonly tokenCache: ManagedIdentityTokenCache
	private readonly fetchImpl: typeof fetch
	private readonly onError: (err: unknown) => void
	private queue: Promise<void> = Promise.resolve()

	constructor(options: AzureBlobSqliteSyncOptions) {
		this.blobUrl = options.blobUrl.trim()
		this.dbPath = options.dbPath
		this.tokenCache = options.tokenCache
		this.fetchImpl = options.fetchImpl ?? fetch
		this.onError =
			options.onError ??
			((err) => {
				console.error(
					JSON.stringify({
						event: 'blob_sync_error',
						message: err instanceof Error ? err.message : String(err),
					}),
				)
			})
	}

	async hydrate(): Promise<boolean> {
		const token = await this.tokenCache.getToken(STORAGE_SCOPE)
		const res = await this.fetchImpl(this.blobUrl, {
			method: 'GET',
			headers: {
				authorization: `Bearer ${token}`,
				'x-ms-version': BLOB_API_VERSION,
			},
			redirect: 'manual',
		})

		if (res.status === 404) {
			return false
		}
		if (!res.ok) {
			throw new Error(`Failed to hydrate SQLite state from Azure Blob (HTTP ${res.status})`)
		}

		const bytes = new Uint8Array(await res.arrayBuffer())
		mkdirSync(dirname(this.dbPath), { recursive: true })
		await Bun.write(this.dbPath, bytes)
		return true
	}

	async syncNow(store: SqliteStore): Promise<void> {
		const snapPath = `${this.dbPath}.snapshot.${Date.now()}`
		try {
			if (existsSync(snapPath)) rmSync(snapPath, { force: true })
			store.exportSnapshot(snapPath)
			const bytes = await Bun.file(snapPath).bytes()
			const token = await this.tokenCache.getToken(STORAGE_SCOPE)

			const res = await this.fetchImpl(this.blobUrl, {
				method: 'PUT',
				headers: {
					authorization: `Bearer ${token}`,
					'x-ms-version': BLOB_API_VERSION,
					'x-ms-blob-type': 'BlockBlob',
					'content-type': 'application/vnd.sqlite3',
				},
				body: bytes,
				redirect: 'manual',
			})
			if (!res.ok) {
				throw new Error(`Failed to upload SQLite snapshot to Azure Blob (HTTP ${res.status})`)
			}
		} finally {
			rmSync(snapPath, { force: true })
		}
	}

	scheduleSync(store: SqliteStore): void {
		this.queue = this.queue
			.then(() => this.syncNow(store))
			.catch((err) => {
				this.onError(err)
			})
	}

	async flush(): Promise<void> {
		await this.queue
	}
}
