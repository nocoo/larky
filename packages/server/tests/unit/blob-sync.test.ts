import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AzureBlobSqliteSync } from '../../src/db/blob-sync.ts'
import { SqliteStore } from '../../src/db/store.ts'
import { ManagedIdentityTokenCache } from '../../src/gateway/token-cache.ts'

describe('AzureBlobSqliteSync', () => {
	let workDir: string
	let dbPath: string
	let blobBytes: Uint8Array | null = null
	let lastAuthHeader: string | null = null
	let putCount = 0

	const BLOB_URL = 'https://exampleaccount.blob.core.windows.net/larky-state/larky.db'

	beforeEach(() => {
		workDir = mkdtempSync(join(tmpdir(), 'larky-blob-sync-'))
		dbPath = join(workDir, 'larky.db')
		blobBytes = null
		lastAuthHeader = null
		putCount = 0
	})

	afterEach(() => {
		rmSync(workDir, { recursive: true, force: true })
	})

	function createSync() {
		const tokenCache = new ManagedIdentityTokenCache({
			defaultClientId: 'uami-client-id',
			fetcher: async (scope, clientId) => ({
				token: `blob-tok:${clientId}:${scope}`,
				expiresOnTimestamp: Date.now() + 600_000,
			}),
		})

		const fetchImpl: typeof fetch = (async (_url, init) => {
			const headers = new Headers(init?.headers)
			lastAuthHeader = headers.get('authorization')
			const method = (init?.method ?? 'GET').toUpperCase()
			if (method === 'GET') {
				if (!blobBytes) return new Response('BlobNotFound', { status: 404 })
				return new Response(new Uint8Array(blobBytes), { status: 200 })
			}
			if (method === 'PUT') {
				putCount++
				expect(headers.get('x-ms-blob-type')).toBe('BlockBlob')
				expect(headers.get('x-ms-version')).toBe('2023-11-03')
				if (init?.body instanceof Uint8Array) {
					blobBytes = new Uint8Array(init.body)
				} else if (init?.body instanceof ArrayBuffer) {
					blobBytes = new Uint8Array(init.body)
				} else if (init?.body instanceof Blob) {
					blobBytes = new Uint8Array(await init.body.arrayBuffer())
				}
				return new Response(null, { status: 201 })
			}
			return new Response('Method Not Allowed', { status: 405 })
		}) as typeof fetch

		return new AzureBlobSqliteSync({
			blobUrl: BLOB_URL,
			dbPath,
			tokenCache,
			fetchImpl,
		})
	}

	test('handles 404 on first boot, uploads VACUUM INTO snapshot, and restores cleanly into a fresh file', async () => {
		const sync1 = createSync()
		const hydrated1 = await sync1.hydrate()
		expect(hydrated1).toBe(false)
		expect(existsSync(dbPath)).toBe(false)
		expect(lastAuthHeader).toBe('Bearer blob-tok:uami-client-id:https://storage.azure.com/.default')

		const store1 = new SqliteStore(dbPath)
		store1.createRoute({
			id: 'mai',
			name: 'MAI Transcribe',
			prefix: '/mai',
			upstreamHost: 'example-foundry.services.ai.azure.com',
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
		})

		await sync1.syncNow(store1)
		store1.close()

		expect(putCount).toBe(1)
		expect(blobBytes?.byteLength ?? 0).toBeGreaterThan(4096)

		// Delete local file to simulate container restart / new ACA revision
		rmSync(dbPath, { force: true })
		expect(existsSync(dbPath)).toBe(false)

		const sync2 = createSync()
		const hydrated2 = await sync2.hydrate()
		expect(hydrated2).toBe(true)
		expect(existsSync(dbPath)).toBe(true)

		const store2 = new SqliteStore(dbPath)
		const routes = store2.listRoutes()
		expect(routes).toHaveLength(1)
		expect(routes[0]?.id).toBe('mai')

		// Test scheduleSync + flush serialization
		sync2.scheduleSync(store2)
		await sync2.flush()
		expect(putCount).toBe(2)
		store2.close()
	})

	test('reports HTTP failure cleanly via onError during scheduled sync', async () => {
		const errors: string[] = []
		const tokenCache = new ManagedIdentityTokenCache({
			fetcher: async () => ({ token: 'tok', expiresOnTimestamp: Date.now() + 600_000 }),
		})
		const failingSync = new AzureBlobSqliteSync({
			blobUrl: BLOB_URL,
			dbPath,
			tokenCache,
			fetchImpl: (async () =>
				new Response('Forbidden', { status: 403 })) as unknown as typeof fetch,
			onError: (err) => errors.push(err instanceof Error ? err.message : String(err)),
		})

		await expect(failingSync.hydrate()).rejects.toThrow('HTTP 403')

		const store = new SqliteStore(dbPath)
		failingSync.scheduleSync(store)
		await failingSync.flush()
		store.close()
		expect(errors[0]).toContain('HTTP 403')
	})
})
