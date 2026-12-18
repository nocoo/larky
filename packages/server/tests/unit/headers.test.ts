import { describe, expect, test } from 'bun:test'

import {
	buildOutboundHeaders,
	extractClientIp,
	extractInboundApiKey,
	filterResponseHeaders,
} from '../../src/gateway/headers.ts'

describe('gateway headers and IP extraction', () => {
	test('extracts inbound API key from api-key, x-api-key, or Authorization Bearer', () => {
		expect(extractInboundApiKey(new Headers({ 'api-key': 'lky_123' }))).toBe('lky_123')
		expect(extractInboundApiKey(new Headers({ 'x-api-key': 'lky_456' }))).toBe('lky_456')
		expect(extractInboundApiKey(new Headers({ Authorization: 'Bearer lky_789' }))).toBe('lky_789')
		expect(extractInboundApiKey(new Headers({ authorization: 'bearer   lky_abc  ' }))).toBe(
			'lky_abc',
		)
		expect(extractInboundApiKey(new Headers({ Authorization: 'Basic dXNlcjpwYXNz' }))).toBeNull()
		expect(extractInboundApiKey(new Headers())).toBeNull()
	})

	test('strips inbound credentials, host, and hop-by-hop headers while injecting upstream auth', () => {
		const inbound = new Headers({
			host: 'larky.azurecontainerapps.io',
			'api-key': 'lky_secret_inbound',
			'x-api-key': 'lky_other',
			authorization: 'Bearer lky_bearer',
			connection: 'keep-alive, x-custom-hop',
			'x-custom-hop': 'drop-me',
			'transfer-encoding': 'chunked',
			'content-type': 'multipart/form-data; boundary=----abc',
			'content-length': '12345',
			'x-request-trace': 'keep-me',
		})

		const outBearer = buildOutboundHeaders(inbound, {
			headerName: 'authorization',
			headerValue: 'Bearer entra-jwt-token',
		})

		expect(outBearer.get('host')).toBeNull()
		expect(outBearer.get('api-key')).toBeNull()
		expect(outBearer.get('x-api-key')).toBeNull()
		expect(outBearer.get('connection')).toBeNull()
		expect(outBearer.get('x-custom-hop')).toBeNull()
		expect(outBearer.get('transfer-encoding')).toBeNull()
		expect(outBearer.get('authorization')).toBe('Bearer entra-jwt-token')
		expect(outBearer.get('content-type')).toBe('multipart/form-data; boundary=----abc')
		expect(outBearer.get('content-length')).toBe('12345')
		expect(outBearer.get('x-request-trace')).toBe('keep-me')

		const outApiKey = buildOutboundHeaders(inbound, {
			headerName: 'api-key',
			headerValue: 'upstream-secret',
		})
		expect(outApiKey.get('authorization')).toBeNull()
		expect(outApiKey.get('api-key')).toBe('upstream-secret')
	})

	test('filters hop-by-hop response headers while preserving SSE streaming directives', () => {
		const upstream = new Headers({
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			'x-accel-buffering': 'no',
			'transfer-encoding': 'chunked',
			connection: 'keep-alive',
			'keep-alive': 'timeout=5',
		})
		const filtered = filterResponseHeaders(upstream)
		expect(filtered.get('content-type')).toBe('text/event-stream')
		expect(filtered.get('cache-control')).toBe('no-cache')
		expect(filtered.get('x-accel-buffering')).toBe('no')
		expect(filtered.get('transfer-encoding')).toBeNull()
		expect(filtered.get('connection')).toBeNull()
		expect(filtered.get('keep-alive')).toBeNull()
	})

	test('extracts client IP respecting trustProxyHeaders flag', () => {
		const req = new Request('https://larky.test/mai', {
			headers: {
				'x-forwarded-for': '203.0.113.5, 10.0.0.1',
				'x-real-ip': '198.51.100.7',
			},
		})
		expect(extractClientIp(req, '127.0.0.1', true)).toBe('203.0.113.5')
		expect(extractClientIp(req, '::ffff:127.0.0.1', false)).toBe('127.0.0.1')

		const reqNoXff = new Request('https://larky.test/mai', {
			headers: { 'x-real-ip': '198.51.100.7' },
		})
		expect(extractClientIp(reqNoXff, '127.0.0.1', true)).toBe('198.51.100.7')

		const reqCf = new Request('https://larky.test/mai', {
			headers: {
				'cf-connecting-ip': '198.51.100.42',
				'x-forwarded-for': '203.0.113.5, 10.0.0.1',
				'x-real-ip': '198.51.100.7',
			},
		})
		expect(extractClientIp(reqCf, '127.0.0.1', true)).toBe('198.51.100.42')
		expect(extractClientIp(reqCf, '127.0.0.1', false)).toBe('127.0.0.1')
	})
})
