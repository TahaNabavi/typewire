import {
  TRANSPORT_API_VERSION,
  httpTransport,
  isSchema,
  type AnyEndpointDefZ,
  type TransportAdapter,
  type TransportContext,
  type TransportDecoded,
  type TransportFailure,
  type TransportRequest,
} from '@tahanabavi/typefetch'
import {
  isEventStream,
  wrongContentTypeError,
} from './errors'
import { createSseStream } from './stream'
import type {
  SseEndpointFields,
  SseEvents,
  SseTransportConfig,
} from './types'

type SseEndpoint = AnyEndpointDefZ & SseEndpointFields

function normalizeHeaders(headers: unknown): Record<string, string> {
  if (typeof headers !== 'object' || headers === null) return {}
  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) normalized[key] = String(value)
  }
  return normalized
}

/**
 * Build on top of the HTTP adapter so path params, query encoding, structured
 * request parts, header precedence and auth behave identically — an SSE call
 * is an HTTP request that stays open.
 */
function buildSseRequest(
  endpoint: SseEndpoint,
  ctx: TransportContext,
  configHeaders?: Record<string, string>
): TransportRequest {
  const endpointHeaders = endpoint.headers
  const headers = (input: unknown) => ({
    ...normalizeHeaders(configHeaders),
    ...normalizeHeaders(
      typeof endpointHeaders === 'function'
        ? endpointHeaders(input)
        : endpointHeaders
    ),
  })

  const request = httpTransport.build({
    ...ctx,
    endpoint: {
      ...endpoint,
      method: endpoint.method ?? 'GET',
      headers,
    },
  })
  const out = request.init.headers as Record<string, string>
  if (!('Accept' in out)) out.Accept = 'text/event-stream'
  if (!('Cache-Control' in out)) out['Cache-Control'] = 'no-cache'
  if (request.init.body === undefined) delete out['Content-Type']
  return request
}

function assertValidEventName(name: string, endpointId: string) {
  if (!name || /[\r\n\u0000]/.test(name)) {
    throw new Error(
      `[sse] Endpoint "${endpointId}" has invalid SSE event name ` +
        `"${name.replace(/[\r\n\u0000]/g, '\\n')}": no CR, LF or NUL.`
    )
  }
}

function validateEndpoint(endpoint: SseEndpoint, endpointId: string) {
  if (!endpoint.path || typeof endpoint.path !== 'string') {
    throw new Error(`[sse] Endpoint "${endpointId}" missing "path".`)
  }
  if (
    endpoint.method !== undefined &&
    endpoint.method !== 'GET' &&
    endpoint.method !== 'POST'
  ) {
    throw new Error(
      `[sse] Endpoint "${endpointId}" invalid method ` +
        `"${String(endpoint.method)}": use GET or POST.`
    )
  }
  if (
    !endpoint.events ||
    typeof endpoint.events !== 'object' ||
    Array.isArray(endpoint.events)
  ) {
    throw new Error(`[sse] Endpoint "${endpointId}" missing "events".`)
  }
  const entries = Object.entries(endpoint.events)
  if (entries.length === 0) {
    throw new Error(
      `[sse] Endpoint "${endpointId}" needs at least one event.`
    )
  }
  for (const [name, schema] of entries) {
    assertValidEventName(name, endpointId)
    if (!isSchema(schema)) {
      throw new Error(
        `[sse] Event "${name}" on "${endpointId}" has unsupported schema.`
      )
    }
  }
  if ((endpoint as { responseType?: unknown }).responseType !== undefined) {
    throw new Error(
      `[sse] Endpoint "${endpointId}" must not set "responseType".`
    )
  }
}

export function sseTransport(
  config: SseTransportConfig = {}
): TransportAdapter<'sse'> {
  // The initial request goes through `send()`; remembering the exact URL and
  // init it carried lets a reconnect replay the final, middleware-processed
  // request rather than a fresh copy of the contract.
  const sentRequests = new WeakMap<object, { url: string; init: RequestInit }>()

  const fetchImpl: typeof fetch =
    config.fetch ?? ((input, init) => globalThis.fetch(input, init))

  // HTTP error typing applies unchanged; only the envelope claim differs
  // because a stream has no response envelope.
  const failSse = async (
    res: Response,
    ctx: TransportContext
  ): Promise<TransportFailure> => ({
    ...(await httpTransport.fail(res, ctx)),
    enveloped: false,
  })

  return {
    kind: 'sse',
    apiVersion: TRANSPORT_API_VERSION,

    capabilities: {
      uploadProgress: false,
      downloadProgress: false,
      responseTypes: [],
      streaming: true,
    },

    validate(endpoint, endpointId) {
      validateEndpoint(endpoint as SseEndpoint, endpointId)
    },

    describe(endpoint) {
      const sse = endpoint as SseEndpoint
      return {
        protocol: 'SSE',
        operation: sse.method ?? 'GET',
        target: sse.path,
      }
    },

    build(ctx) {
      return buildSseRequest(ctx.endpoint as SseEndpoint, ctx, config.headers)
    },

    async send(url, init) {
      const res = await fetchImpl(url, init)
      sentRequests.set(res, { url, init })
      return res
    },

    async decode(res, ctx) {
      const endpoint = ctx.endpoint as SseEndpoint
      const request =
        sentRequests.get(res) ??
        buildSseRequest(endpoint, ctx, config.headers)

      if (!isEventStream(res)) {
        const contentType = res.headers.get('content-type')
        res.body?.cancel().catch(() => {})
        throw wrongContentTypeError(ctx.endpointId, contentType)
      }

      const init = request.init
      const signal = init.signal ?? ctx.options?.signal ?? undefined

      const stream = createSseStream({
        endpoint,
        endpointId: ctx.endpointId,
        initialResponse: res,
        url: request.url,
        init,
        fetchImpl,
        fail: (failed) => failSse(failed, ctx),
        signal: signal ?? undefined,
        retry: config.retry,
        idleTimeoutMs: endpoint.idleTimeoutMs ?? config.idleTimeoutMs,
        events: endpoint.events as SseEvents,
      })

      return {
        value: stream,
        enveloped: false,
        stream: true,
      } satisfies TransportDecoded
    },

    fail(res, ctx) {
      return failSse(res, ctx)
    },
  }
}
