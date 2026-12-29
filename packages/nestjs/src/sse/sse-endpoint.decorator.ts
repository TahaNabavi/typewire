import {
  HttpCode,
  RequestMethod,
  Sse,
  UseInterceptors,
  applyDecorators,
} from '@nestjs/common'
import { isSchema } from '@tahanabavi/typefetch'
import { UseContract } from '../decorators/use-contract.decorator'
import { SkipEnvelope } from '../envelope/skip-envelope.decorator'
import { assertTransport } from '../transport'
import { SseTransformInterceptor } from './sse-transform.interceptor'
import type { SseContractEndpoint, SseEndpointOptions } from './types'

function assertValidSseEndpoint(endpoint: SseContractEndpoint): void {
  if (!endpoint.path || typeof endpoint.path !== 'string') {
    throw new Error(
      `[typewire-nestjs] @SseEndpoint() requires a contract with a "path".`
    )
  }

  const method = endpoint.method ?? 'GET'
  if (method !== 'GET' && method !== 'POST') {
    throw new Error(
      `[typewire-nestjs] SSE endpoint "${endpoint.path}" has invalid method ` +
        `"${String(method)}": SSE supports "GET" and "POST".`
    )
  }

  const events = endpoint.events
  if (!events || typeof events !== 'object' || Array.isArray(events)) {
    throw new Error(
      `[typewire-nestjs] @SseEndpoint() requires a contract with an "events" map.`
    )
  }
  const entries = Object.entries(events)
  if (entries.length === 0) {
    throw new Error(
      `[typewire-nestjs] SSE endpoint "${endpoint.path}" must declare at ` +
        `least one event schema in "events".`
    )
  }
  for (const [name, schema] of entries) {
    if (!name || /[\r\n\u0000]/.test(name)) {
      throw new Error(
        `[typewire-nestjs] SSE endpoint "${endpoint.path}" has invalid event ` +
          `name "${name}" (must be non-empty, with no CR, LF or NUL).`
      )
    }
    if (!isSchema(schema)) {
      throw new Error(
        `[typewire-nestjs] Event "${name}" on SSE endpoint ` +
          `"${endpoint.path}" has an unsupported schema.`
      )
    }
  }
}

/**
 * Bind a handler to a `transport: "sse"` contract endpoint, served over
 * Server-Sent Events.
 *
 * The route comes from the contract: `path` and `method` (`GET` default,
 * `POST` allowed) become Nest's SSE route. Request validation works exactly as
 * on HTTP — path, query, body and headers against `request`, with
 * `@ContractInput()` giving the validated input — while each emitted frame is
 * validated against the schema for the event it names.
 *
 * Return an `Observable` or an `AsyncIterable` (an async generator is the
 * easiest) of frames shaped `{ event, data, id?, retry?, comment? }`. Invalid
 * frames and unknown event names fail as contract violations instead of reaching
 * the wire. A comment-only frame (`{ comment: "heartbeat" }`) sends a keepalive
 * line without dispatching an event.
 *
 * `@SseEndpoint()` is exempt from the response envelope, and response
 * validation/encryption do not apply to the stream: there is no single terminal
 * body. The client half is `@tahanabavi/typefetch-sse`'s `sseStream()`.
 *
 * @example
 * ```ts
 * @Controller()
 * class ChatController {
 *   @SseEndpoint(contracts.chat.stream)
 *   async *stream(
 *     @ContractInput() input: InferRequest<typeof contracts.chat.stream>,
 *     @SseLastEventId() lastEventId?: string,
 *   ): AsyncIterable<InferSseFrames<typeof contracts.chat.stream>> {
 *     yield { event: 'token', data: { text: 'Hello' }, id: '1' }
 *     yield { event: 'done', data: { reason: 'stop' }, id: '2' }
 *   }
 * }
 * ```
 */
export function SseEndpoint(
  endpoint: SseContractEndpoint,
  options: SseEndpointOptions = {}
): MethodDecorator {
  assertTransport(endpoint, 'sse', '@SseEndpoint()')
  assertValidSseEndpoint(endpoint)

  const requestMethod =
    (endpoint.method ?? 'GET') === 'POST'
      ? RequestMethod.POST
      : RequestMethod.GET

  return applyDecorators(
    Sse(endpoint.path, { method: requestMethod }),
    // Nest derives 201 from POST by default; a stream is a 200 response.
    HttpCode(200),
    SkipEnvelope(),
    UseContract(endpoint, options),
    UseInterceptors(SseTransformInterceptor)
  )
}
