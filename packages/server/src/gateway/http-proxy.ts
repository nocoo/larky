import { type GatewayRoute, isModelAllowed } from '@larky/shared'
import { type OutboundCredential, buildOutboundHeaders, filterResponseHeaders } from './headers.ts'
import {
	extractModelFromResponseHeaders,
	inspectAndRewriteJsonModel,
	inspectAndRewriteMultipartModel,
	inspectAndRewriteSsmlModel,
	isSsmlContentType,
	rewriteQueryModel,
	tapRequestBodyForModel,
} from './model-inspector.ts'
import { buildUpstreamUrl } from './router.ts'

const MAX_JSON_INSPECT_BYTES = 16 * 1024 * 1024
const MAX_MULTIPART_INSPECT_BYTES = 64 * 1024 * 1024

export class ModelPolicyError extends Error {
	readonly status = 403
	readonly errorCode = 'model_not_allowed'
	readonly requestedModel: string | null
	readonly effectiveModel: string | null

	constructor(message: string, requestedModel: string | null, effectiveModel: string | null) {
		super(message)
		this.name = 'ModelPolicyError'
		this.requestedModel = requestedModel
		this.effectiveModel = effectiveModel
	}
}

export class PayloadInspectionLimitError extends Error {
	readonly status = 413
	readonly errorCode = 'payload_too_large'

	constructor(message: string) {
		super(message)
		this.name = 'PayloadInspectionLimitError'
	}
}

export interface HttpProxyResult {
	response: Response
	upstreamLatencyMs: number
	requestedModel: string | null
	responseModel: string | null
}

function enforceModelAllowlist(
	effectiveModel: string | null,
	requestedModel: string | null,
	routeAllowedModels: readonly string[],
	keyAllowedModels: readonly string[],
): void {
	if (!isModelAllowed(effectiveModel, routeAllowedModels)) {
		throw new ModelPolicyError(
			effectiveModel
				? `Model "${effectiveModel}" is not allowed on this route`
				: 'Request must resolve to an allowed model for this route',
			requestedModel,
			effectiveModel,
		)
	}
	if (!isModelAllowed(effectiveModel, keyAllowedModels)) {
		throw new ModelPolicyError(
			effectiveModel
				? `API key is not authorized for model "${effectiveModel}"`
				: 'API key requires an explicitly authorized model',
			requestedModel,
			effectiveModel,
		)
	}
}

export async function proxyHttpRequest(
	req: Request,
	options: {
		route: GatewayRoute
		forwardedPath: string
		search: string
		credential: OutboundCredential
		requestedModel?: string | null
		keyAllowedModels?: readonly string[]
		allowInsecureLoopback?: boolean
		onRequestedModel?: (model: string) => void
	},
): Promise<HttpProxyResult> {
	const method = req.method.toUpperCase()
	const hasBody = method !== 'GET' && method !== 'HEAD'
	const contentType = req.headers.get('content-type') ?? ''
	const lowerCt = contentType.toLowerCase()
	const accept = (req.headers.get('accept') ?? '').toLowerCase()
	const isMultipart = lowerCt.startsWith('multipart/')
	const isJson = lowerCt.includes('application/json') || lowerCt.includes('+json')
	const isSsml = isSsmlContentType(lowerCt)

	const routeAllowedModels = options.route.allowedModels ?? []
	const keyAllowedModels = options.keyAllowedModels ?? []
	const needsPolicyCheck = routeAllowedModels.length > 0 || keyAllowedModels.length > 0

	const initialMappedModel = isMultipart
		? (options.route.modelMappings.multipart ?? null)
		: accept.includes('text/event-stream')
			? (options.route.modelMappings.sse ?? options.route.modelMappings.rest ?? null)
			: (options.route.modelMappings.rest ?? options.route.modelMappings.sse ?? null)

	let effectiveSearch = options.search
	let requestedModel = options.requestedModel ?? null
	let mappedModel: string | null = null
	const outboundHeaders = buildOutboundHeaders(req.headers, options.credential)
	let outboundBody: BodyInit | undefined

	if (
		hasBody &&
		req.body &&
		(initialMappedModel || needsPolicyCheck) &&
		(isMultipart || isJson || isSsml)
	) {
		const rawLength = Number(req.headers.get('content-length') ?? 0)
		const maxBytes = isMultipart ? MAX_MULTIPART_INSPECT_BYTES : MAX_JSON_INSPECT_BYTES
		if (Number.isFinite(rawLength) && rawLength > maxBytes) {
			throw new PayloadInspectionLimitError(
				`Request body exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB model inspection limit`,
			)
		}

		const rawBytes = new Uint8Array(await req.arrayBuffer())
		if (rawBytes.byteLength > maxBytes) {
			throw new PayloadInspectionLimitError(
				`Request body exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB model inspection limit`,
			)
		}

		if (isMultipart) {
			const res = inspectAndRewriteMultipartModel(rawBytes, contentType, initialMappedModel)
			requestedModel = res.originalModel ?? requestedModel
			mappedModel = initialMappedModel
			const effectiveModel = mappedModel ?? requestedModel
			enforceModelAllowlist(effectiveModel, requestedModel, routeAllowedModels, keyAllowedModels)
			if (requestedModel) options.onRequestedModel?.(requestedModel)
			outboundBody = res.bytes.slice()
			outboundHeaders.set('content-length', String(res.bytes.byteLength))
		} else if (isSsml) {
			const rawText = new TextDecoder('utf-8').decode(rawBytes)
			const res = inspectAndRewriteSsmlModel(rawText, initialMappedModel)
			requestedModel = res.originalModel ?? requestedModel
			mappedModel = initialMappedModel
			const effectiveModel = mappedModel ?? requestedModel
			enforceModelAllowlist(effectiveModel, requestedModel, routeAllowedModels, keyAllowedModels)
			if (requestedModel) options.onRequestedModel?.(requestedModel)
			const outBytes = Buffer.from(res.text, 'utf8')
			outboundBody = outBytes
			outboundHeaders.set('content-length', String(outBytes.byteLength))
		} else {
			const rawText = new TextDecoder('utf-8').decode(rawBytes)
			const probe = inspectAndRewriteJsonModel(rawText, null, 'json')
			const chosenMapped =
				probe.isStreamRequest && options.route.modelMappings.sse
					? options.route.modelMappings.sse
					: initialMappedModel
			const rewritten = chosenMapped
				? inspectAndRewriteJsonModel(rawText, chosenMapped, 'json')
				: probe
			requestedModel = rewritten.originalModel ?? requestedModel
			mappedModel = chosenMapped
			const effectiveModel = mappedModel ?? requestedModel
			enforceModelAllowlist(effectiveModel, requestedModel, routeAllowedModels, keyAllowedModels)
			if (requestedModel) options.onRequestedModel?.(requestedModel)
			const outBytes = Buffer.from(rewritten.text, 'utf8')
			outboundBody = outBytes
			outboundHeaders.set('content-length', String(outBytes.byteLength))
		}
	} else {
		if (initialMappedModel) {
			const qRes = rewriteQueryModel(options.search, initialMappedModel)
			effectiveSearch = qRes.search
			if (qRes.originalModel) requestedModel = qRes.originalModel
			if (qRes.rewritten) mappedModel = initialMappedModel
		}
		const effectiveModel = mappedModel ?? initialMappedModel ?? requestedModel
		// Read-only metadata endpoints (e.g. GET /voices/list) without a model parameter pass through.
		if (needsPolicyCheck && (hasBody || Boolean(effectiveModel))) {
			enforceModelAllowlist(effectiveModel, requestedModel, routeAllowedModels, keyAllowedModels)
		}
		outboundBody =
			hasBody && req.body
				? options.onRequestedModel
					? tapRequestBodyForModel(req.body, contentType, options.onRequestedModel)
					: req.body
				: undefined
	}

	const upstreamUrl = buildUpstreamUrl(options.route, options.forwardedPath, effectiveSearch, {
		isWebSocket: false,
		allowInsecureLoopback: options.allowInsecureLoopback,
	})

	const startedAt = performance.now()
	const upstreamRes = await fetch(upstreamUrl, {
		method,
		headers: outboundHeaders,
		body: outboundBody,
		redirect: 'manual',
	})
	const upstreamLatencyMs = Math.round(performance.now() - startedAt)

	const responseModel = extractModelFromResponseHeaders(upstreamRes.headers) ?? mappedModel
	const responseHeaders = filterResponseHeaders(upstreamRes.headers)
	const respContentType = responseHeaders.get('content-type')?.toLowerCase() ?? ''
	if (respContentType.startsWith('text/event-stream')) {
		if (!responseHeaders.has('cache-control')) {
			responseHeaders.set('cache-control', 'no-cache')
		}
		responseHeaders.set('x-accel-buffering', 'no')
	}

	return {
		response: new Response(upstreamRes.body, {
			status: upstreamRes.status,
			statusText: upstreamRes.statusText,
			headers: responseHeaders,
		}),
		upstreamLatencyMs,
		requestedModel,
		responseModel,
	}
}
