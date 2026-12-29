import type {
  AnySchema,
  InferSchemaOutput,
  RequestOptions,
  RichError,
} from '@tahanabavi/typefetch'

/**
 * SSE endpoint fields
 * ===================
 * Registered into typefetch's open `TransportRegistry`, exactly like the gRPC
 * and GraphQL adapters: `transport: "sse"` does not compile until this package
 * is installed, and once it is, an SSE route is checked against these fields.
 */
export type SseRetryOptions = {
  /** Maximum consecutive reconnects before giving up. Default 5. */
  maxAttempts?: number
  /** Base backoff for the first reconnect. Default 1000 ms. */
  backoffMs?: number
  /** Upper bound on any reconnect delay. Default 30000 ms. */
  maxBackoffMs?: number
}

export type SseEndpointFields = {
  /** URL path, e.g. `/chat/:id/stream`. */
  path: string
  /** HTTP method carrying the stream. Default `GET`. */
  method?: 'GET' | 'POST'
  /**
   * A schema per `event:` name. Each frame validates against the schema for
   * the event it names; the union of these schemas is the stream's frame type.
   */
  events: Record<string, AnySchema>
  /** Resume with `Last-Event-ID` after a transport drop. Default `true`. */
  resume?: boolean
  /** Give up after this long with no frame and no comment. Default 60000 ms. */
  idleTimeoutMs?: number
  /** Backoff and attempt limits for resume. */
  retry?: SseRetryOptions
}

export type SseTransportConfig = {
  /** Injectable fetch, mainly for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch
  /** Extra headers on every SSE request. */
  headers?: Record<string, string>
  /** Default idle timeout for endpoints that do not declare one. */
  idleTimeoutMs?: number
  /** Default retry policy for endpoints that do not declare one. */
  retry?: SseRetryOptions
}

export type SseEvents = Record<string, AnySchema>

/** One declared frame, narrowed by its event name. */
export type SseKnownFrame<E extends SseEvents> = {
  [K in keyof E & string]: {
    event: K
    data: InferSchemaOutput<E[K]>
    id?: string
    resumed?: true
    unknown?: undefined
    error?: undefined
    kind?: undefined
  }
}[keyof E & string]

export type SseUnknownFrame = {
  event: string
  data: unknown
  id?: string
  resumed?: true
  unknown: true
  error?: undefined
  kind?: undefined
}

export type SseInvalidFrame = {
  event: string
  data?: unknown
  id?: string
  resumed?: true
  unknown?: undefined
  /** The validation failure, with `kind: "validation"`. */
  error: RichError
  kind: 'validation'
}

export type SseFrame<E extends SseEvents> =
  | SseKnownFrame<E>
  | SseUnknownFrame
  | SseInvalidFrame

export type SseStream<E extends SseEvents> = AsyncIterable<SseFrame<E>> & {
  /** Abort the request and end the iterator without reconnecting. */
  close(): void
  /** Last event id seen, which a resume would send as `Last-Event-ID`. */
  readonly lastEventId: string | undefined
  /** How many reconnects succeeded for this stream. */
  readonly resumed: number
  /** Whether the stream has been closed or ended. */
  readonly closed: boolean
}

/** A generated typefetch method carrying an SSE endpoint definition. */
export type SseStreamMethod = {
  (input: any, options?: RequestOptions): Promise<unknown>
  readonly endpointId?: string
  readonly endpoint: { readonly events: SseEvents }
}

/** The endpoint method's static shape after `sseStream()` refines it. */
export type SseEndpointMethod<
  E extends SseEvents = SseEvents,
  TInput = any,
> = {
  (input: TInput, options?: RequestOptions): Promise<SseStream<E>>
  readonly endpointId: string
  readonly endpoint: { readonly events: E }
}

declare module '@tahanabavi/typefetch' {
  interface TransportRegistry {
    sse: SseEndpointFields
  }
}
