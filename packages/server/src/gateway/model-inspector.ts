const MODEL_VALUE_RE = /^[A-Za-z0-9._:@/-]{1,120}$/
const JSON_MODEL_RE = /"model"\s*:\s*"([^"\\]{1,120})"/
const JSON_DEPLOYMENT_RE = /"deployment"\s*:\s*"([^"\\]{1,120})"/
const PATH_DEPLOYMENT_RE = /\/deployments\/([^/?#]+)/i
const PATH_MODEL_RE = /\/models\/([^/:?#]+)/i
const MULTIPART_MODEL_FIELD_RE =
	/name="model"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]{1,120})(?:\r?\n|$)/i
const SSML_VOICE_ATTR_RE = /(<voice\b[^>]*\bname\s*=\s*)(["'])([^"']{1,200})\2/i

const MAX_JSON_SNIFF_BYTES = 16 * 1024
const MAX_MULTIPART_SCAN_WINDOW = 4096
const DEFINITION_NEEDLE = Buffer.from('name="definition"')
const MODEL_FIELD_NEEDLE = Buffer.from('name="model"')

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeModelName(raw: string | null | undefined): string | null {
	const cleaned = raw?.trim() ?? ''
	if (!cleaned || cleaned.length > 120) return null
	if (!MODEL_VALUE_RE.test(cleaned)) return null
	return cleaned
}

const NON_MODEL_SEGMENTS = new Set([
	'v1',
	'v2',
	'v1beta',
	'chat',
	'completions',
	'embeddings',
	'audio',
	'images',
	'responses',
	'realtime',
	'speechtotext',
	'transcriptions',
	'batches',
	'files',
])

export function extractModelFromRequestMeta(
	url: URL,
	headers: Headers,
	pathnameOverride?: string,
): string | null {
	const headerCandidates = [
		headers.get('x-ms-model-mesh-model-name'),
		headers.get('x-ms-deployment-name'),
		headers.get('x-model'),
		headers.get('azureml-model-deployment'),
	]
	for (const candidate of headerCandidates) {
		const normalized = normalizeModelName(candidate)
		if (normalized) return normalized
	}

	const queryCandidates = [
		url.searchParams.get('model'),
		url.searchParams.get('deployment'),
		url.searchParams.get('deployment_id'),
		url.searchParams.get('model_name'),
	]
	for (const candidate of queryCandidates) {
		const normalized = normalizeModelName(candidate)
		if (normalized) return normalized
	}

	const targetPath = pathnameOverride ?? url.pathname
	const depMatch = PATH_DEPLOYMENT_RE.exec(targetPath)
	if (depMatch?.[1]) {
		try {
			const normalized = normalizeModelName(decodeURIComponent(depMatch[1]))
			if (normalized && !NON_MODEL_SEGMENTS.has(normalized.toLowerCase())) return normalized
		} catch {
			// Ignore malformed URI encoding
		}
	}

	const modelMatch = PATH_MODEL_RE.exec(targetPath)
	if (modelMatch?.[1]) {
		try {
			const normalized = normalizeModelName(decodeURIComponent(modelMatch[1]))
			if (normalized && !NON_MODEL_SEGMENTS.has(normalized.toLowerCase())) return normalized
		} catch {
			// Ignore malformed URI encoding
		}
	}

	return null
}

export function extractModelFromResponseHeaders(headers: Headers): string | null {
	const candidates = [
		headers.get('openai-model'),
		headers.get('x-ms-deployment-name'),
		headers.get('x-ms-model-mesh-model-name'),
		headers.get('x-model'),
	]
	for (const candidate of candidates) {
		const normalized = normalizeModelName(candidate)
		if (normalized) return normalized
	}
	return null
}

export function extractModelFromText(text: string): string | null {
	const modelMatch = JSON_MODEL_RE.exec(text)
	if (modelMatch?.[1]) {
		const normalized = normalizeModelName(modelMatch[1])
		if (normalized) return normalized
	}
	const depMatch = JSON_DEPLOYMENT_RE.exec(text)
	if (depMatch?.[1]) {
		const normalized = normalizeModelName(depMatch[1])
		if (normalized) return normalized
	}
	const mpMatch = MULTIPART_MODEL_FIELD_RE.exec(text)
	if (mpMatch?.[1]) {
		const normalized = normalizeModelName(mpMatch[1])
		if (normalized) return normalized
	}
	const ssmlMatch = SSML_VOICE_ATTR_RE.exec(text)
	if (ssmlMatch?.[3]) {
		const rawVoice = ssmlMatch[3].trim()
		const colonIdx = rawVoice.indexOf(':')
		if (colonIdx > 0) {
			const normalized = normalizeModelName(rawVoice.slice(colonIdx + 1))
			if (normalized) return normalized
		}
	}
	return null
}

export function isSsmlContentType(contentType: string): boolean {
	const ct = contentType.toLowerCase()
	return ct.includes('ssml+xml') || ct.includes('application/xml') || ct.includes('text/xml')
}

export interface SsmlModelRewriteResult {
	text: string
	originalModel: string | null
	effectiveModel: string | null
	rewritten: boolean
}

export function inspectAndRewriteSsmlModel(
	ssmlText: string,
	targetModel: string | null,
): SsmlModelRewriteResult {
	const match = SSML_VOICE_ATTR_RE.exec(ssmlText)
	if (!match?.[3]) {
		return {
			text: ssmlText,
			originalModel: null,
			effectiveModel: targetModel,
			rewritten: false,
		}
	}

	const rawVoice = match[3].trim()
	const colonIdx = rawVoice.indexOf(':')
	const speaker = colonIdx > 0 ? rawVoice.slice(0, colonIdx).trim() : rawVoice
	const originalModel = colonIdx > 0 ? normalizeModelName(rawVoice.slice(colonIdx + 1)) : null

	if (!targetModel || !speaker) {
		return {
			text: ssmlText,
			originalModel,
			effectiveModel: targetModel ?? originalModel,
			rewritten: false,
		}
	}

	const nextVoice = `${speaker}:${targetModel}`
	if (nextVoice === rawVoice) {
		return {
			text: ssmlText,
			originalModel,
			effectiveModel: targetModel,
			rewritten: false,
		}
	}

	const rewrittenText = ssmlText.replace(
		new RegExp(SSML_VOICE_ATTR_RE.source, 'gi'),
		(_full, prefix: string, quote: string, val: string) => {
			const trimmed = val.trim()
			const idx = trimmed.indexOf(':')
			const spk = idx > 0 ? trimmed.slice(0, idx).trim() : trimmed
			return spk ? `${prefix}${quote}${spk}:${targetModel}${quote}` : _full
		},
	)

	return {
		text: rewrittenText,
		originalModel,
		effectiveModel: targetModel,
		rewritten: rewrittenText !== ssmlText,
	}
}

export function createChunkModelSniffer(
	contentType: string,
	onModel: (model: string) => void,
): (chunk: Uint8Array) => void {
	const ct = contentType.toLowerCase()
	const isMultipart = ct.startsWith('multipart/')
	const isTextual =
		isMultipart ||
		isSsmlContentType(ct) ||
		ct.includes('application/json') ||
		ct.includes('+json') ||
		ct.startsWith('text/event-stream')
	if (!isTextual) {
		return () => {}
	}

	let found = false
	let scannedBytes = 0
	let carry = ''
	const decoder = new TextDecoder('utf-8', { fatal: false })

	return (chunk: Uint8Array) => {
		if (found || chunk.byteLength === 0) return

		if (!isMultipart) {
			if (scannedBytes >= MAX_JSON_SNIFF_BYTES) return
			const remaining = MAX_JSON_SNIFF_BYTES - scannedBytes
			const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk
			scannedBytes += slice.byteLength
			carry += decoder.decode(slice, { stream: true })
			const model = extractModelFromText(carry)
			if (model) {
				found = true
				carry = ''
				onModel(model)
			}
			return
		}

		// Multipart uploads can carry large binary audio before or after the small JSON `definition` / `model` part.
		// Search raw bytes for field markers at native speed so huge audio or phraseList chunks never miss the model.
		const buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
		let piece: string
		if (buf.byteLength <= MAX_MULTIPART_SCAN_WINDOW) {
			piece = decoder.decode(buf, { stream: false })
		} else {
			const defIdx = buf.indexOf(DEFINITION_NEEDLE)
			const modelIdx = defIdx === -1 ? buf.indexOf(MODEL_FIELD_NEEDLE) : -1
			const hitIdx = defIdx !== -1 ? defIdx : modelIdx
			if (hitIdx !== -1) {
				const start = Math.max(0, hitIdx - 64)
				const end = Math.min(buf.byteLength, hitIdx + MAX_MULTIPART_SCAN_WINDOW)
				piece = decoder.decode(buf.subarray(start, end), { stream: false })
			} else {
				piece = `${decoder.decode(buf.subarray(0, 1024), { stream: false })}\n${decoder.decode(buf.subarray(buf.byteLength - 2048), { stream: false })}`
			}
		}

		const windowText = (carry + piece).slice(-(MAX_MULTIPART_SCAN_WINDOW + 512))
		const model = extractModelFromText(windowText)
		if (model) {
			found = true
			carry = ''
			onModel(model)
			return
		}
		carry = windowText.slice(-512)
	}
}

export interface JsonModelRewriteResult {
	text: string
	originalModel: string | null
	effectiveModel: string | null
	rewritten: boolean
	isStreamRequest: boolean
	isModelControlFrame: boolean
}

export function inspectAndRewriteJsonModel(
	text: string,
	targetModel: string | null,
	mode: 'json' | 'definition' | 'ws',
): JsonModelRewriteResult {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		const fallback = extractModelFromText(text)
		return {
			text,
			originalModel: fallback,
			effectiveModel: targetModel ?? fallback,
			rewritten: false,
			isStreamRequest: false,
			isModelControlFrame: false,
		}
	}

	if (!isPlainRecord(parsed)) {
		return {
			text,
			originalModel: null,
			effectiveModel: targetModel,
			rewritten: false,
			isStreamRequest: false,
			isModelControlFrame: false,
		}
	}

	const isStreamRequest = parsed.stream === true

	if (mode === 'ws') {
		const eventType = typeof parsed.type === 'string' ? parsed.type : ''
		if (
			(eventType === 'session.update' || eventType === 'transcription_session.update') &&
			isPlainRecord(parsed.session)
		) {
			const session = parsed.session
			const audio = isPlainRecord(session.audio) ? session.audio : null
			const input = audio && isPlainRecord(audio.input) ? audio.input : null
			const transcription = input && isPlainRecord(input.transcription) ? input.transcription : null
			const legacyTranscription = isPlainRecord(session.input_audio_transcription)
				? session.input_audio_transcription
				: null
			const rawOriginal =
				(typeof transcription?.model === 'string' ? transcription.model : null) ??
				(typeof legacyTranscription?.model === 'string' ? legacyTranscription.model : null) ??
				(typeof session.model === 'string' ? session.model : null) ??
				(typeof parsed.model === 'string' ? parsed.model : null)
			const originalModel = normalizeModelName(rawOriginal)
			const effectiveModel = targetModel ?? originalModel

			if (!targetModel) {
				return {
					text,
					originalModel,
					effectiveModel,
					rewritten: false,
					isStreamRequest: false,
					isModelControlFrame: true,
				}
			}

			if (transcription) {
				transcription.model = targetModel
			} else if (legacyTranscription) {
				legacyTranscription.model = targetModel
			} else if (input) {
				input.transcription = { model: targetModel }
			} else if (eventType === 'transcription_session.update') {
				session.input_audio_transcription = { model: targetModel }
			} else {
				session.model = targetModel
			}
			return {
				text: JSON.stringify(parsed),
				originalModel,
				effectiveModel: targetModel,
				rewritten: originalModel !== targetModel,
				isStreamRequest: false,
				isModelControlFrame: true,
			}
		}

		const fallback = extractModelFromText(text)
		return {
			text,
			originalModel: fallback,
			effectiveModel: targetModel ?? fallback,
			rewritten: false,
			isStreamRequest: false,
			isModelControlFrame: fallback !== null,
		}
	}

	if (mode === 'definition') {
		const enhanced = isPlainRecord(parsed.enhancedMode) ? parsed.enhancedMode : null
		const rawOriginal =
			(typeof enhanced?.model === 'string' ? enhanced.model : null) ??
			(typeof parsed.model === 'string' ? parsed.model : null)
		const originalModel = normalizeModelName(rawOriginal)
		if (!targetModel) {
			return {
				text,
				originalModel,
				effectiveModel: originalModel,
				rewritten: false,
				isStreamRequest: false,
				isModelControlFrame: true,
			}
		}
		parsed.enhancedMode = {
			...(enhanced ?? {}),
			enabled: true,
			model: targetModel,
		}
		return {
			text: JSON.stringify(parsed),
			originalModel,
			effectiveModel: targetModel,
			rewritten: originalModel !== targetModel,
			isStreamRequest: false,
			isModelControlFrame: true,
		}
	}

	// Standard JSON REST/SSE body
	const originalModel = normalizeModelName(typeof parsed.model === 'string' ? parsed.model : null)
	if (!targetModel) {
		return {
			text,
			originalModel,
			effectiveModel: originalModel,
			rewritten: false,
			isStreamRequest,
			isModelControlFrame: originalModel !== null,
		}
	}
	parsed.model = targetModel
	return {
		text: JSON.stringify(parsed),
		originalModel,
		effectiveModel: targetModel,
		rewritten: originalModel !== targetModel,
		isStreamRequest,
		isModelControlFrame: true,
	}
}

function parseMultipartBoundary(contentType: string): string | null {
	const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
	return match?.[1] ?? match?.[2] ?? null
}

export interface MultipartModelRewriteResult {
	bytes: Uint8Array
	originalModel: string | null
	effectiveModel: string | null
	rewritten: boolean
}

export function inspectAndRewriteMultipartModel(
	bodyBytes: Uint8Array,
	contentType: string,
	targetModel: string | null,
): MultipartModelRewriteResult {
	const boundary = parseMultipartBoundary(contentType)
	if (!boundary) {
		return { bytes: bodyBytes, originalModel: null, effectiveModel: targetModel, rewritten: false }
	}

	const buf = Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength)
	const delimiter = Buffer.from(`--${boundary}`)
	const closingDelimiter = Buffer.from(`--${boundary}--`)
	const crlf2 = Buffer.from('\r\n\r\n')
	const lf2 = Buffer.from('\n\n')

	const positions: number[] = []
	let cursor = 0
	while (cursor < buf.length) {
		const idx = buf.indexOf(delimiter, cursor)
		if (idx === -1) break
		positions.push(idx)
		cursor = idx + delimiter.length
	}

	if (positions.length < 2) {
		return { bytes: bodyBytes, originalModel: null, effectiveModel: targetModel, rewritten: false }
	}

	let originalModel: string | null = null
	let rewritten = false
	let foundPart = false
	const outChunks: Buffer[] = []
	let lastCopied = 0

	for (let i = 0; i < positions.length - 1; i++) {
		const partStart = positions[i] ?? 0
		const nextBoundary = positions[i + 1] ?? buf.length
		let headerStart = partStart + delimiter.length
		if (buf[headerStart] === 0x0d && buf[headerStart + 1] === 0x0a) {
			headerStart += 2
		} else if (buf[headerStart] === 0x0a) {
			headerStart += 1
		} else {
			continue
		}

		let sepIdx = buf.indexOf(crlf2, headerStart)
		let sepLen = 4
		if (sepIdx === -1 || sepIdx >= nextBoundary) {
			sepIdx = buf.indexOf(lf2, headerStart)
			sepLen = 2
		}
		if (sepIdx === -1 || sepIdx >= nextBoundary) continue

		const headerText = buf.subarray(headerStart, sepIdx).toString('utf8')
		const isDefinition = /name="definition"/i.test(headerText)
		const isModelField = !isDefinition && /name="model"/i.test(headerText)
		if (!isDefinition && !isModelField) continue

		foundPart = true
		const bodyStart = sepIdx + sepLen
		let bodyEnd = nextBoundary
		if (bodyEnd >= 2 && buf[bodyEnd - 2] === 0x0d && buf[bodyEnd - 1] === 0x0a) {
			bodyEnd -= 2
		} else if (bodyEnd >= 1 && buf[bodyEnd - 1] === 0x0a) {
			bodyEnd -= 1
		}

		const rawPartText = buf.subarray(bodyStart, bodyEnd).toString('utf8')
		if (isDefinition) {
			const res = inspectAndRewriteJsonModel(rawPartText, targetModel, 'definition')
			originalModel = res.originalModel
			if (res.rewritten) {
				outChunks.push(buf.subarray(lastCopied, bodyStart))
				outChunks.push(Buffer.from(res.text, 'utf8'))
				lastCopied = bodyEnd
				rewritten = true
			}
		} else {
			originalModel = normalizeModelName(rawPartText)
			if (targetModel && originalModel !== targetModel) {
				outChunks.push(buf.subarray(lastCopied, bodyStart))
				outChunks.push(Buffer.from(targetModel, 'utf8'))
				lastCopied = bodyEnd
				rewritten = true
			}
		}
		break
	}

	if (!foundPart && targetModel) {
		const closingIdx = buf.indexOf(closingDelimiter)
		if (closingIdx !== -1) {
			const injectedPart = Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="definition"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ enhancedMode: { enabled: true, model: targetModel } })}\r\n`,
				'utf8',
			)
			const combined = Buffer.concat([
				buf.subarray(0, closingIdx),
				injectedPart,
				buf.subarray(closingIdx),
			])
			return {
				bytes: new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
				originalModel: null,
				effectiveModel: targetModel,
				rewritten: true,
			}
		}
	}

	if (!rewritten) {
		return {
			bytes: bodyBytes,
			originalModel,
			effectiveModel: targetModel ?? originalModel,
			rewritten: false,
		}
	}

	outChunks.push(buf.subarray(lastCopied))
	const combined = Buffer.concat(outChunks)
	return {
		bytes: new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
		originalModel,
		effectiveModel: targetModel ?? originalModel,
		rewritten: true,
	}
}

export function rewriteQueryModel(
	search: string,
	targetModel: string | null,
): { search: string; originalModel: string | null; rewritten: boolean } {
	if (!search || !targetModel) {
		return { search, originalModel: null, rewritten: false }
	}
	const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
	for (const key of ['model', 'deployment', 'deployment_id', 'model_name']) {
		if (params.has(key)) {
			const original = normalizeModelName(params.get(key))
			if (original !== targetModel) {
				params.set(key, targetModel)
				return { search: `?${params.toString()}`, originalModel: original, rewritten: true }
			}
			return { search, originalModel: original, rewritten: false }
		}
	}
	return { search, originalModel: null, rewritten: false }
}

export function tapRequestBodyForModel(
	body: ReadableStream<Uint8Array> | null,
	contentType: string,
	onModel: (model: string) => void,
): ReadableStream<Uint8Array> | undefined {
	if (!body) return undefined
	const ct = contentType.toLowerCase()
	const shouldInspect =
		ct.startsWith('multipart/') ||
		isSsmlContentType(ct) ||
		ct.includes('application/json') ||
		ct.includes('+json')
	if (!shouldInspect) return body

	const sniffer = createChunkModelSniffer(contentType, onModel)
	const reader = body.getReader()
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read()
				if (done) {
					controller.close()
					return
				}
				if (value) {
					sniffer(value)
					controller.enqueue(value)
				}
			} catch (err) {
				controller.error(err)
			}
		},
		cancel(reason) {
			return reader.cancel(reason).catch(() => {})
		},
	})
}
