import type { RequestOptions, TransportFailure } from '@tahanabavi/typefetch'
import type {
  SseEvents,
  SseFrame,
  SseStream,
  SseStreamMethod,
} from './types'

export { sseTransport } from './transport'
export { SseFrameParser } from './frames'
export type { RawSseFrame, SseParserHandlers } from './frames'
export type {
  SseEndpointFields,
  SseEndpointMethod,
  SseEvents,
  SseFrame,
  SseInvalidFrame,
  SseKnownFrame,
  SseRetryOptions,
  SseStream,
  SseStreamMethod,
  SseTransportConfig,
  SseUnknownFrame,
} from './types'

function isSseStream(value: unknown): value is SseStream<SseEvents> {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as SseStream<SseEvents>)[Symbol.asyncIterator] === 'function' &&
    typeof (value as SseStream<SseEvents>).close === 'function'
  )
}

/**
 * Open a typed stream from an SSE endpoint method.
 *
 * The endpoint is still called the usual way (`method(input, options)`), which
 * keeps every middleware, auth token and instrumentation hook in the path; the
 * helper only refines the static result from the endpoint's `events` map to a
 * discriminated union of frames.
 */
export async function sseStream<M extends SseStreamMethod>(
  method: M,
  input: Parameters<M>[0],
  options?: RequestOptions
): Promise<SseStream<M['endpoint']['events']>> {
  const value = await method(input, options)
  if (!isSseStream(value)) {
    throw new Error('[sse] sseStream() requires an SSE endpoint.')
  }
  return value as SseStream<M['endpoint']['events']>
}
