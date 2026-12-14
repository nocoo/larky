const MODEL_VALUE_RE = /^[A-Za-z0-9._:@/-]{1,120}$/
const JSON_MODEL_RE = /"model"\s*:\s*"([^"\\]{1,120})"/
const JSON_DEPLOYMENT_RE = /"deployment"\s*:\s*"([^"\\]{1,120})"/
const PATH_DEPLOYMENT_RE = /\/deployments\/([^/?#]+)/i
const PATH_MODEL_RE = /\/models\/([^/:?#]+)/i
const MULTIPART_MODEL_FIELD_RE =
	/name="model"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]{1,120})(?:\r?\n|$)/i

const MAX_JSON_SNIFF_BYTES = 16 * 1024
const MAX_MULTIPART_SCAN_WINDOW = 4096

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
	return null
}

export function createChunkModelSniffer(
	contentType: string,
	onModel: (model: string) => void,
): (chunk: Uint8Array) => void {
	const ct = contentType.toLowerCase()
	const isMultipart = ct.startsWith('multipart/')
	const isTextual =
		isMultipart ||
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
		// Keep only a bounded rolling text window so binary audio chunks never accumulate in memory.
		const piece =
			chunk.byteLength > MAX_MULTIPART_SCAN_WINDOW
				? `${decoder.decode(chunk.subarray(0, 1024), { stream: false })}\n${decoder.decode(chunk.subarray(chunk.byteLength - 2048), { stream: false })}`
				: decoder.decode(chunk, { stream: false })

		const windowText = (carry + piece).slice(-MAX_MULTIPART_SCAN_WINDOW)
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

export function tapRequestBodyForModel(
	body: ReadableStream<Uint8Array> | null,
	contentType: string,
	onModel: (model: string) => void,
): ReadableStream<Uint8Array> | undefined {
	if (!body) return undefined
	const ct = contentType.toLowerCase()
	const shouldInspect =
		ct.startsWith('multipart/') || ct.includes('application/json') || ct.includes('+json')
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
