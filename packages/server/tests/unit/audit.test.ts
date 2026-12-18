import { describe, expect, test } from 'bun:test'

import { AuditLogger } from '../../src/audit.ts'
import { SqliteStore } from '../../src/db/store.ts'

describe('AuditLogger', () => {
	test('emits structured JSON line to sink and writes sanitized record to SQLite', () => {
		const store = new SqliteStore(':memory:')
		const lines: string[] = []
		const logger = new AuditLogger(store, { writeLine: (line) => lines.push(line) })

		logger.log({
			requestId: 'req-abc',
			owner: 'speedo-dev',
			routeId: 'mai',
			method: 'POST',
			path: '/mai/speechtotext?api-key=leak-me',
			sourceIp: '127.0.0.1',
			statusCode: 200,
			upstreamLatencyMs: 14,
			totalMs: 18,
			isWebSocket: false,
			errorCode: null,
		})

		expect(lines).toHaveLength(1)
		const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
		expect(parsed.requestId).toBe('req-abc')
		expect(parsed.owner).toBe('speedo-dev')
		expect(parsed.routeId).toBe('mai')
		// Query strings are stripped to prevent accidental secret leakage
		expect(parsed.path).toBe('/mai/speechtotext')
		expect(lines[0]).not.toContain('leak-me')

		const stored = store.listAuditLogs()
		expect(stored).toHaveLength(1)
		expect(stored[0]?.path).toBe('/mai/speechtotext')

		store.close()
	})
})
