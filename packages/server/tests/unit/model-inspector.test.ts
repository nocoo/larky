import { describe, expect, test } from 'bun:test'

import {
	createChunkModelSniffer,
	extractModelFromRequestMeta,
	extractModelFromResponseHeaders,
	extractModelFromText,
	inspectAndRewriteJsonModel,
	inspectAndRewriteMultipartModel,
	inspectAndRewriteSsmlModel,
	isSsmlContentType,
	normalizeModelName,
	rewriteQueryModel,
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

	test('sniffs definition model even inside a single large chunk with huge phraseList', () => {
		const enc = new TextEncoder()
		const audio = new Uint8Array(16 * 1024).fill(0x55)
		const phrases = Array.from({ length: 400 }, (_, i) => `"word_${i}"`).join(',')
		const defPart = enc.encode(
			`\r\n--b\r\nContent-Disposition: form-data; name="definition"\r\n\r\n{"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"},"phraseList":{"phrases":[${phrases}]}}\r\n--b--\r\n`,
		)
		const combined = new Uint8Array(audio.byteLength + defPart.byteLength)
		combined.set(audio, 0)
		combined.set(defPart, audio.byteLength)

		const detected: string[] = []
		const sniffer = createChunkModelSniffer('multipart/form-data; boundary=b', (m) => {
			detected.push(m)
		})
		sniffer(combined)
		expect(detected).toEqual(['MAI-Transcribe-2.5'])
	})

	test('inspects and rewrites JSON REST, WS session.update, multipart definition, and query models', () => {
		// JSON REST rewrite
		const rest = inspectAndRewriteJsonModel(
			JSON.stringify({ model: 'default', stream: true, messages: [] }),
			'gpt-4o-mini',
			'json',
		)
		expect(rest.originalModel).toBe('default')
		expect(rest.effectiveModel).toBe('gpt-4o-mini')
		expect(rest.isStreamRequest).toBe(true)
		expect(rest.rewritten).toBe(true)
		expect(JSON.parse(rest.text).model).toBe('gpt-4o-mini')

		// WS session.update rewrite (omitted model -> admin-mapped model)
		const wsOmitted = inspectAndRewriteJsonModel(
			JSON.stringify({
				type: 'session.update',
				session: {
					type: 'transcription',
					audio: { input: { format: { type: 'audio/pcm', rate: 16000 } } },
				},
			}),
			'mai-transcribe-2.5-streaming',
			'ws',
		)
		expect(wsOmitted.isModelControlFrame).toBe(true)
		expect(wsOmitted.originalModel).toBeNull()
		expect(wsOmitted.effectiveModel).toBe('mai-transcribe-2.5-streaming')
		expect(wsOmitted.rewritten).toBe(true)
		expect(JSON.parse(wsOmitted.text).session.audio.input.transcription.model).toBe(
			'mai-transcribe-2.5-streaming',
		)

		// WS session.update rewrite (existing model -> remapped model)
		const wsRemap = inspectAndRewriteJsonModel(
			JSON.stringify({
				type: 'session.update',
				session: {
					audio: {
						input: { transcription: { model: 'mai-transcribe-2-streaming', language: 'en' } },
					},
				},
			}),
			'mai-transcribe-3-streaming',
			'ws',
		)
		expect(wsRemap.originalModel).toBe('mai-transcribe-2-streaming')
		expect(JSON.parse(wsRemap.text).session.audio.input.transcription).toEqual({
			model: 'mai-transcribe-3-streaming',
			language: 'en',
		})

		// Multipart definition rewrite preserving binary WAV and phraseList
		const enc = new TextEncoder()
		const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0xfe, 0x01])
		const mpHeader = enc.encode(
			'--bnd123\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n',
		)
		const mpDef = enc.encode(
			'\r\n--bnd123\r\nContent-Disposition: form-data; name="definition"\r\n\r\n{"diarization":{"enabled":true},"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}\r\n--bnd123--\r\n',
		)
		const mpBody = Buffer.concat([mpHeader, audioBytes, mpDef])
		const mpRes = inspectAndRewriteMultipartModel(
			mpBody,
			'multipart/form-data; boundary=bnd123',
			'MAI-Transcribe-3',
		)
		expect(mpRes.originalModel).toBe('MAI-Transcribe-2.5')
		expect(mpRes.effectiveModel).toBe('MAI-Transcribe-3')
		expect(mpRes.rewritten).toBe(true)
		const mpStr = Buffer.from(mpRes.bytes).toString('utf8')
		expect(mpStr).toContain('"model":"MAI-Transcribe-3"')
		expect(mpStr).toContain('"diarization":{"enabled":true}')
		// Verify binary bytes preserved intact
		expect(Buffer.from(mpRes.bytes).includes(Buffer.from(audioBytes))).toBe(true)

		// Multipart with audio-only injects definition automatically
		const mpOnly = Buffer.concat([mpHeader, audioBytes, enc.encode('\r\n--bnd123--\r\n')])
		const mpInjected = inspectAndRewriteMultipartModel(
			mpOnly,
			'multipart/form-data; boundary=bnd123',
			'MAI-Transcribe-2.5',
		)
		expect(mpInjected.originalModel).toBeNull()
		expect(mpInjected.rewritten).toBe(true)
		expect(Buffer.from(mpInjected.bytes).toString('utf8')).toContain(
			'{"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}',
		)

		// Query model rewrite & no-op paths
		const q = rewriteQueryModel('?intent=transcription&model=old-m', 'new-m')
		expect(q.rewritten).toBe(true)
		expect(q.originalModel).toBe('old-m')
		expect(q.search).toBe('?intent=transcription&model=new-m')
		expect(rewriteQueryModel('?intent=transcription&model=same', 'same').rewritten).toBe(false)
		expect(rewriteQueryModel('', 'new-m').rewritten).toBe(false)

		// Inspect-only (targetModel = null) & non-JSON / non-object edge cases
		expect(
			inspectAndRewriteJsonModel('not-json {"model":"fallback-m"}', null, 'json').originalModel,
		).toBe('fallback-m')
		expect(inspectAndRewriteJsonModel('[1,2,3]', 'target-m', 'json').rewritten).toBe(false)
		expect(
			inspectAndRewriteJsonModel(JSON.stringify({ model: 'gpt-4o', stream: false }), null, 'json')
				.effectiveModel,
		).toBe('gpt-4o')
		expect(
			inspectAndRewriteJsonModel(
				JSON.stringify({ enhancedMode: { enabled: true, model: 'MAI-Transcribe-2.5' } }),
				null,
				'definition',
			).effectiveModel,
		).toBe('MAI-Transcribe-2.5')
		expect(
			inspectAndRewriteJsonModel(
				JSON.stringify({
					type: 'session.update',
					session: { model: 'realtime-v1' },
				}),
				'realtime-v2',
				'ws',
			).rewritten,
		).toBe(true)
		expect(
			inspectAndRewriteJsonModel(
				JSON.stringify({
					type: 'session.update',
					session: { model: 'realtime-v1' },
				}),
				null,
				'ws',
			).rewritten,
		).toBe(false)
		expect(
			inspectAndRewriteJsonModel(
				JSON.stringify({
					type: 'transcription_session.update',
					session: {
						input_audio_format: 'pcm16',
					},
				}),
				'mai-transcribe-2-streaming',
				'ws',
			).rewritten,
		).toBe(true)

		expect(
			inspectAndRewriteJsonModel(JSON.stringify({ type: 'input_audio_buffer.commit' }), 'm2', 'ws')
				.isModelControlFrame,
		).toBe(false)

		// Multipart name="model" field rewrite + missing boundary edge case
		const mpModelField = Buffer.from(
			'--b9\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n--b9--\r\n',
			'utf8',
		)
		const mpFieldRes = inspectAndRewriteMultipartModel(
			mpModelField,
			'multipart/form-data; boundary=b9',
			'whisper-2',
		)
		expect(mpFieldRes.originalModel).toBe('whisper-1')
		expect(mpFieldRes.rewritten).toBe(true)
		expect(Buffer.from(mpFieldRes.bytes).toString('utf8')).toContain('whisper-2')
		expect(
			inspectAndRewriteMultipartModel(mpModelField, 'multipart/form-data', 'whisper-2').rewritten,
		).toBe(false)
		expect(
			inspectAndRewriteMultipartModel(
				Buffer.from('--b9--'),
				'multipart/form-data; boundary=b9',
				'whisper-2',
			).rewritten,
		).toBe(false)
	})

	test('extracts and rewrites MAI-Voice models in SSML payloads', () => {
		expect(isSsmlContentType('application/ssml+xml; charset=utf-8')).toBe(true)
		expect(isSsmlContentType('text/xml')).toBe(true)
		expect(isSsmlContentType('application/json')).toBe(false)

		const ssmlWithModel =
			"<speak version='1.0' xml:lang='zh-CN'><voice name='zh-CN-Bo:MAI-Voice-2.1'>你好</voice></speak>"
		expect(extractModelFromText(ssmlWithModel)).toBe('MAI-Voice-2.1')

		// Sniff SSML stream without buffering
		const detected: string[] = []
		const sniffer = createChunkModelSniffer('application/ssml+xml', (m) => detected.push(m))
		sniffer(new TextEncoder().encode(ssmlWithModel))
		expect(detected).toEqual(['MAI-Voice-2.1'])

		// Inspect-only (passthrough)
		const passthrough = inspectAndRewriteSsmlModel(ssmlWithModel, null)
		expect(passthrough.originalModel).toBe('MAI-Voice-2.1')
		expect(passthrough.effectiveModel).toBe('MAI-Voice-2.1')
		expect(passthrough.rewritten).toBe(false)

		// Bare speaker name -> appends mapped model
		const bareSsml =
			'<speak version="1.0" xml:lang="zh-CN"><voice name="zh-CN-Bo">你好</voice></speak>'
		const appended = inspectAndRewriteSsmlModel(bareSsml, 'MAI-Voice-2.1')
		expect(appended.originalModel).toBeNull()
		expect(appended.effectiveModel).toBe('MAI-Voice-2.1')
		expect(appended.rewritten).toBe(true)
		expect(appended.text).toContain('name="zh-CN-Bo:MAI-Voice-2.1"')

		// Explicit old model -> strictly rewritten to mapped model
		const remapped = inspectAndRewriteSsmlModel(ssmlWithModel, 'MAI-Voice-2')
		expect(remapped.originalModel).toBe('MAI-Voice-2.1')
		expect(remapped.effectiveModel).toBe('MAI-Voice-2')
		expect(remapped.rewritten).toBe(true)
		expect(remapped.text).toContain("name='zh-CN-Bo:MAI-Voice-2'")

		// Same target model -> no-op
		expect(inspectAndRewriteSsmlModel(ssmlWithModel, 'MAI-Voice-2.1').rewritten).toBe(false)

		// SSML without <voice> -> unchanged
		expect(inspectAndRewriteSsmlModel('<speak>Hi</speak>', 'MAI-Voice-2.1').rewritten).toBe(false)
	})
})
