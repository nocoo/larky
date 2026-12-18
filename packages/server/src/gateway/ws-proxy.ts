import { isModelAllowed } from '@larky/shared'
import type { ServerWebSocket, WebSocketHandler } from 'bun'

import type { AuditLogger } from '../audit.ts'
import type { LiveTelemetryTracker } from '../telemetry.ts'
import { extractModelFromText, inspectAndRewriteJsonModel } from './model-inspector.ts'

const MAX_PENDING_FRAMES = 1024
const MAX_SNIFF_TEXT_FRAMES = 12

export interface WsSessionData {
	requestId: string
	owner: string
	routeId: string
	requestedModel: string | null
	responseModel: string | null
	mappedModel: string | null
	routeAllowedModels: string[]
	keyAllowedModels: string[]
	inTextFramesSniffed: number
	outTextFramesSniffed: number
	sourceIp: string
	path: string
	upstreamUrl: string
	upstreamHeaders: Record<string, string>
	protocols: string[]
	startedAt: number
	upstreamLatencyMs: number
	upstreamSocket: WebSocket | null
	pendingFrames: Array<string | Uint8Array<ArrayBuffer>>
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
	telemetry: LiveTelemetryTracker | undefined,
	data: WsSessionData,
	statusCode: number,
	errorCode: string | null,
): void {
	if (data.logged) return
	data.logged = true
	const totalMs = Math.round(performance.now() - data.startedAt)
	audit.log({
		requestId: data.requestId,
		owner: data.owner,
		routeId: data.routeId,
		requestedModel: data.requestedModel,
		responseModel: data.responseModel,
		method: 'GET',
		path: data.path,
		sourceIp: data.sourceIp,
		statusCode,
		upstreamLatencyMs: data.upstreamLatencyMs,
		totalMs,
		isWebSocket: true,
		errorCode,
	})
	telemetry?.closeConnection(data.requestId, {
		statusCode,
		upstreamLatencyMs: data.upstreamLatencyMs,
		totalMs,
		requestedModel: data.requestedModel,
		responseModel: data.responseModel,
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

export function createWebSocketProxyHandler(
	audit: AuditLogger,
	telemetry?: LiveTelemetryTracker,
): WebSocketHandler<WsSessionData> {
	return {
		open(ws: ServerWebSocket<WsSessionData>) {
			const data = ws.data
			telemetry?.openConnection({
				id: data.requestId,
				kind: 'websocket',
				state: 'connecting',
				owner: data.owner,
				routeId: data.routeId,
				requestedModel: data.requestedModel,
				responseModel: data.responseModel,
				method: 'GET',
				path: data.path,
				sourceIp: data.sourceIp,
			})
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
				telemetry?.updateConnection(data.requestId, {
					state: 'open',
					upstreamLatencyMs: data.upstreamLatencyMs,
				})
				for (const frame of data.pendingFrames) {
					upstream.send(frame)
				}
				data.pendingFrames = []
			})

			upstream.addEventListener('message', (event) => {
				if (ws.readyState !== 1) return
				if (typeof event.data === 'string') {
					if (!data.responseModel && data.outTextFramesSniffed < MAX_SNIFF_TEXT_FRAMES) {
						data.outTextFramesSniffed++
						const detected = extractModelFromText(event.data)
						if (detected) {
							data.responseModel = detected
							telemetry?.updateConnection(data.requestId, { responseModel: detected })
						}
					}
					telemetry?.recordTraffic(data.requestId, {
						framesOut: 1,
						bytesOut: Buffer.byteLength(event.data, 'utf8'),
					})
					ws.send(event.data)
				} else if (event.data instanceof ArrayBuffer) {
					telemetry?.recordTraffic(data.requestId, {
						framesOut: 1,
						bytesOut: event.data.byteLength,
					})
					ws.send(new Uint8Array(event.data))
				} else if (ArrayBuffer.isView(event.data)) {
					telemetry?.recordTraffic(data.requestId, {
						framesOut: 1,
						bytesOut: event.data.byteLength,
					})
					ws.send(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength))
				}
			})

			upstream.addEventListener('close', (event) => {
				recordSessionAudit(audit, telemetry, data, 101, null)
				if (ws.readyState === 1) {
					ws.close(sanitizeCloseCode(event.code), truncateCloseReason(event.reason))
				}
			})

			upstream.addEventListener('error', () => {
				recordSessionAudit(audit, telemetry, data, 502, 'upstream_ws_error')
				if (ws.readyState === 1) {
					ws.close(1011, 'Upstream WebSocket error')
				}
			})
		},

		message(ws: ServerWebSocket<WsSessionData>, message: string | Buffer) {
			const data = ws.data
			let outboundText: string | null = typeof message === 'string' ? message : null

			if (outboundText !== null) {
				const needsPolicy = data.routeAllowedModels.length > 0 || data.keyAllowedModels.length > 0
				const shouldInspect =
					Boolean(data.mappedModel) ||
					needsPolicy ||
					(!data.requestedModel && data.inTextFramesSniffed < MAX_SNIFF_TEXT_FRAMES)

				if (
					(shouldInspect && outboundText.includes('"session"')) ||
					(shouldInspect && outboundText.includes('"model"'))
				) {
					data.inTextFramesSniffed++
					const inspected = inspectAndRewriteJsonModel(outboundText, data.mappedModel, 'ws')
					if (inspected.isModelControlFrame) {
						if (inspected.originalModel && !data.requestedModel) {
							data.requestedModel = inspected.originalModel
						}
						const effectiveModel = inspected.effectiveModel ?? data.requestedModel
						if (
							!isModelAllowed(effectiveModel, data.routeAllowedModels) ||
							!isModelAllowed(effectiveModel, data.keyAllowedModels)
						) {
							recordSessionAudit(audit, telemetry, data, 403, 'model_not_allowed')
							if (
								data.upstreamSocket &&
								(data.upstreamSocket.readyState === WebSocket.CONNECTING ||
									data.upstreamSocket.readyState === WebSocket.OPEN)
							) {
								data.upstreamSocket.close(1000, 'Model not allowed')
							}
							if (ws.readyState === 1) {
								ws.close(1008, 'Model not allowed')
							}
							return
						}

						if (data.mappedModel) {
							outboundText = inspected.text
							if (!data.responseModel) {
								data.responseModel = data.mappedModel
							}
						}
						telemetry?.updateConnection(data.requestId, {
							requestedModel: data.requestedModel,
							responseModel: data.responseModel,
						})
					}
				} else if (!data.requestedModel && data.inTextFramesSniffed < MAX_SNIFF_TEXT_FRAMES) {
					data.inTextFramesSniffed++
					const detected = extractModelFromText(outboundText)
					if (detected) {
						data.requestedModel = detected
						telemetry?.updateConnection(data.requestId, { requestedModel: detected })
					}
				}
			}

			const frame: string | Uint8Array<ArrayBuffer> =
				outboundText !== null ? outboundText : new Uint8Array(message as Buffer)
			const bytesIn =
				outboundText !== null
					? Buffer.byteLength(outboundText, 'utf8')
					: (message as Buffer).byteLength
			telemetry?.recordTraffic(data.requestId, { framesIn: 1, bytesIn })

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
			recordSessionAudit(audit, telemetry, data, 101, null)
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
