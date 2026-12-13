import type { ServerWebSocket, WebSocketHandler } from 'bun'
import type { AuditLogger } from '../audit.ts'

const MAX_PENDING_FRAMES = 1024

export interface WsSessionData {
	requestId: string
	owner: string
	routeId: string
	sourceIp: string
	path: string
	upstreamUrl: string
	upstreamHeaders: Record<string, string>
	protocols: string[]
	startedAt: number
	upstreamLatencyMs: number
	upstreamSocket: WebSocket | null
	pendingFrames: Array<string | Uint8Array>
	logged: boolean
}

function sanitizeCloseCode(code: number): number {
	if (code === 1000 || (code >= 3000 && code <= 4999)) {
		return code
	}
	return 1000
}

function truncateCloseReason(reason: string): string {
	const encoded = new TextEncoder().encode(reason)
	if (encoded.byteLength <= 123) return reason
	return new TextDecoder().decode(encoded.slice(0, 123))
}

function recordSessionAudit(
	audit: AuditLogger,
	data: WsSessionData,
	statusCode: number,
	errorCode: string | null,
): void {
	if (data.logged) return
	data.logged = true
	audit.log({
		requestId: data.requestId,
		owner: data.owner,
		routeId: data.routeId,
		method: 'GET',
		path: data.path,
		sourceIp: data.sourceIp,
		statusCode,
		upstreamLatencyMs: data.upstreamLatencyMs,
		totalMs: Math.round(performance.now() - data.startedAt),
		isWebSocket: true,
		errorCode,
	})
}

export interface BunWebSocketOptions {
	headers?: Record<string, string>
	protocols?: string[]
}

interface BunWebSocketConstructor {
	new (url: string, options?: BunWebSocketOptions): WebSocket
}

export function openUpstreamWebSocket(url: string, options: BunWebSocketOptions): WebSocket {
	const Ctor = WebSocket as unknown as BunWebSocketConstructor
	return new Ctor(url, options)
}

export function createWebSocketProxyHandler(audit: AuditLogger): WebSocketHandler<WsSessionData> {
	return {
		open(ws: ServerWebSocket<WsSessionData>) {
			const data = ws.data
			const wsOptions: BunWebSocketOptions = {
				headers: data.upstreamHeaders,
			}
			if (data.protocols.length > 0) {
				wsOptions.protocols = data.protocols
			}

			const upstream = openUpstreamWebSocket(data.upstreamUrl, wsOptions)
			upstream.binaryType = 'arraybuffer'
			data.upstreamSocket = upstream

			upstream.addEventListener('open', () => {
				data.upstreamLatencyMs = Math.round(performance.now() - data.startedAt)
				for (const frame of data.pendingFrames) {
					upstream.send(frame)
				}
				data.pendingFrames = []
			})

			upstream.addEventListener('message', (event) => {
				if (ws.readyState !== 1) return
				if (typeof event.data === 'string') {
					ws.send(event.data)
				} else if (event.data instanceof ArrayBuffer) {
					ws.send(new Uint8Array(event.data))
				} else if (ArrayBuffer.isView(event.data)) {
					ws.send(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength))
				}
			})

			upstream.addEventListener('close', (event) => {
				recordSessionAudit(audit, data, 101, null)
				if (ws.readyState === 1) {
					ws.close(sanitizeCloseCode(event.code), truncateCloseReason(event.reason))
				}
			})

			upstream.addEventListener('error', () => {
				recordSessionAudit(audit, data, 502, 'upstream_ws_error')
				if (ws.readyState === 1) {
					ws.close(1011, 'Upstream WebSocket error')
				}
			})
		},

		message(ws: ServerWebSocket<WsSessionData>, message: string | Buffer) {
			const data = ws.data
			const frame: string | Uint8Array =
				typeof message === 'string' ? message : new Uint8Array(message)

			if (data.upstreamSocket && data.upstreamSocket.readyState === WebSocket.OPEN) {
				data.upstreamSocket.send(frame)
				return
			}

			if (data.pendingFrames.length < MAX_PENDING_FRAMES) {
				data.pendingFrames.push(frame)
			}
		},

		close(ws: ServerWebSocket<WsSessionData>, code: number, reason: string) {
			const data = ws.data
			recordSessionAudit(audit, data, 101, null)
			if (
				data.upstreamSocket &&
				(data.upstreamSocket.readyState === WebSocket.CONNECTING ||
					data.upstreamSocket.readyState === WebSocket.OPEN)
			) {
				data.upstreamSocket.close(sanitizeCloseCode(code), truncateCloseReason(reason))
			}
		},
	}
}
