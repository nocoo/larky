import type { AuditLogEntry } from '@larky/shared'

import type { SqliteStore } from './db/store.ts'

export interface AuditEventInput {
	requestId: string
	owner: string | null
	routeId: string | null
	requestedModel?: string | null
	responseModel?: string | null
	method: string
	path: string
	sourceIp: string
	statusCode: number
	upstreamLatencyMs: number
	totalMs: number
	isWebSocket: boolean
	errorCode: string | null
}

function stripQueryString(rawPath: string): string {
	const qIdx = rawPath.indexOf('?')
	return qIdx === -1 ? rawPath : rawPath.slice(0, qIdx)
}

export class AuditLogger {
	private readonly store: SqliteStore
	private readonly writeLine: (line: string) => void

	constructor(store: SqliteStore, options?: { writeLine?: (line: string) => void }) {
		this.store = store
		this.writeLine = options?.writeLine ?? console.log
	}

	log(event: AuditEventInput): AuditLogEntry {
		const timestamp = new Date().toISOString()
		const sanitizedPath = stripQueryString(event.path)
		const payload: Omit<AuditLogEntry, 'id'> = {
			timestamp,
			requestId: event.requestId,
			owner: event.owner,
			routeId: event.routeId,
			requestedModel: event.requestedModel ?? null,
			responseModel: event.responseModel ?? null,
			method: event.method,
			path: sanitizedPath,
			sourceIp: event.sourceIp,
			statusCode: event.statusCode,
			upstreamLatencyMs: Math.round(event.upstreamLatencyMs),
			totalMs: Math.round(event.totalMs),
			isWebSocket: event.isWebSocket,
			errorCode: event.errorCode,
		}

		this.writeLine(JSON.stringify(payload))
		return this.store.recordAuditLog(payload)
	}
}
