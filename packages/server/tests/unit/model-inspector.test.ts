import { describe, expect, test } from 'bun:test'
import {
	createChunkModelSniffer,
	extractModelFromRequestMeta,
	extractModelFromResponseHeaders,
	extractModelFromText,
	normalizeModelName,
	tapRequestBodyForModel,
} from '../../src/gateway/model-inspector.ts'

describe('model-inspector', () => {
	test('normalizes valid model identifiers and rejects invalid strings', () => {
		expect(normalizeModelName('  MAI-Transcribe-2.5  ')).toBe('MAI-Transcribe-2.5')
		expect(normalizeModelName('gpt-4o-2024-11-20')).toBe('gpt-4o-2024-11-20')
		expect(normalizeModelName('')).toBeNull()
		expect(normalizeModelName('has spaces inside')).toBeNull()
		expect(normalizeModelName('a'.repeat(121))).toBeNull()
	})

	test('extracts requested model from headers, query params, and deployment/model paths', () => {
		expect(
			extractModelFromRequestMeta(
				new URL('https://larky.test/mai/v1/realtime'),
				new Headers({ 'x-ms-deployment-name': 'MAI-Transcribe-2-Streaming' }),
			),
		).toBe('MAI-Transcribe-2-Streaming')

		expect(
			extractModelFromRequestMeta(
				new URL(
					'https://larky.test/mai/v1/realtime?intent=transcription&model=MAI-Transcribe-2-Streaming',
				),
				new Headers(),
			),
		).toBe('MAI-Transcribe-2-Streaming')

		expect(
			extractModelFromRequestMeta(
				new URL('https://larky.test/openai/deployments/gpt-5-mini/chat/completions'),
				new Headers(),
			),
		).toBe('gpt-5-mini')

		expect(
			extractModelFromRequestMeta(
				new URL('https://larky.test/maas/models/DeepSeek-R1:generate'),
				new Headers(),
			),
		).toBe('DeepSeek-R1')

		expect(
			extractModelFromRequestMeta(new URL('https://larky.test/mai/transcribe'), new Headers()),
		).toBeNull()
	})

	test('extracts response model from upstream headers and JSON/SSE/multipart text', () => {
		expect(
			extractModelFromResponseHeaders(new Headers({ 'openai-model': 'gpt-4o-2024-11-20' })),
		).toBe('gpt-4o-2024-11-20')
		expect(extractModelFromResponseHeaders(new Headers())).toBeNull()

		expect(
			extractModelFromText('{"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}'),
		).toBe('MAI-Transcribe-2.5')
		expect(
			extractModelFromText(
				'data: {"id":"1","model":"gpt-4o-mini-2024-07-18","choices":[{"delta":{}}]}\n\n',
			),
		).toBe('gpt-4o-mini-2024-07-18')
		expect(extractModelFromText('{"deployment":"MAI-Transcribe-2-Streaming"}')).toBe(
			'MAI-Transcribe-2-Streaming',
		)
		expect(
			extractModelFromText(
				'Content-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n--boundary',
			),
		).toBe('whisper-1')
	})

	test('sniffs model from multipart stream even after large binary audio payload without buffering', async () => {
		const enc = new TextEncoder()
		const audioChunk = new Uint8Array(64 * 1024)
		audioChunk.fill(0x41)
		const tailDefinition = enc.encode(
			'\r\n--b\r\nContent-Disposition: form-data; name="definition"\r\n\r\n{"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}\r\n--b--\r\n',
		)

		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(audioChunk)
				controller.enqueue(tailDefinition)
				controller.close()
			},
		})

		const detected: string[] = []
		const tapped = tapRequestBodyForModel(body, 'multipart/form-data; boundary=b', (m) => {
			detected.push(m)
		})
		expect(tapped).toBeDefined()
		const total = new Uint8Array(await new Response(tapped).arrayBuffer())
		expect(total.byteLength).toBe(audioChunk.byteLength + tailDefinition.byteLength)
		expect(detected).toEqual(['MAI-Transcribe-2.5'])
	})

	test('sniffs model from chunked JSON/SSE stream and ignores non-textual content types', () => {
		const detected: string[] = []
		const sseSniffer = createChunkModelSniffer('text/event-stream; charset=utf-8', (m) => {
			detected.push(m)
		})
		const enc = new TextEncoder()
		sseSniffer(enc.encode('data: {"id":"abc","mod'))
		sseSniffer(enc.encode('el":"MAI-Transcribe-2-Streaming"}\n\n'))
		expect(detected).toEqual(['MAI-Transcribe-2-Streaming'])

		let binDetected: string | null = null
		const binSniffer = createChunkModelSniffer('audio/wav', (m) => {
			binDetected = m
		})
		binSniffer(enc.encode('{"model":"should-not-scan"}'))
		expect(binDetected).toBeNull()
	})
})
