/**
 * Which **client** produced an event: `"http"` for typefetch, `"ws"` for
 * typesocket. Open string so a third client can be added.
 *
 * Not the wire. Since typefetch grew a transport registry one typefetch client
 * speaks REST, GraphQL and gRPC, and all three arrive here as `"http"`. Which
 * wire a call actually used is {@link InspectorEvent.transport}.
 *
 * The distinction is load-bearing rather than pedantic: `source` is the key
 * space for overrides and correlation ids, so it must stay stable per client. A
 * GraphQL override registered under `"graphql"` would never match, because the
 * connector that resolves it is typefetch's.
 */
export type InspectorSource = 'http' | 'ws' | (string & {})

/**
 * The reactivity contract, redeclared rather than imported from
 * `typefetch-query-core` so the bridge stays dependency-free. Structurally
 * identical, so anything binding one binds the other.
 */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/**
 * A generic, source-tagged inspector event. Each transport maps its own events
 * (typefetch `RequestEvent`, typesocket `SocketEvent`) into this shape so the
 * panel can render one unified timeline.
 */
export interface InspectorEvent {
  source: InspectorSource
  /** Transport-specific event name, e.g. `start`, `ack`, `dropped`. */
  kind: string
  /** Correlates related events: typefetch's `requestId`, typesocket's `frameId`. */
  id: string
  /** The `"module.member"` key — `endpointId` or `eventId`. */
  label: string
  /** Timestamp (ms). */
  ts: number
  /** The meaningful data for this event: the input, the result, or the error. */
  payload: unknown
  /** Elapsed time, on the events that conclude a call. */
  durationMs?: number
  /**
   * Which wire carried this call — `"http"`, `"graphql"`, `"grpc"`, or whatever
   * a third-party adapter names itself. Only the opening event of a call
   * (`start`, `outbound`) carries it; `selectEntries` hoists it onto the row.
   *
   * Optional because a client older than the transport registry emits none, and
   * because typesocket has exactly one wire and says so through `source`.
   */
  transport?: string
  /**
   * Which browser tab produced this event — the sync layer's axis. Only the
   * opening event of a call needs to carry it; `selectEntries` hoists it onto
   * the row exactly as it does `transport`.
   *
   * A separate axis on purpose: `source` is the client and `transport` is the
   * wire, while `tab` says *which runtime's* copy of that client produced the
   * call (which tab leads, which lock a write waited on, which value was
   * adopted rather than fetched).
   */
  tab?: string
  /**
   * Free-form tags attached to the row: sync directions, mirror policies,
   * lock actions, or anything a connector wants to surface as a chip/label.
   * Aggregated across a row's events by `selectEntries`.
   */
  tags?: string[]
  /** Transport-specific extras (`fromMock`, `queued`, `direction`, `by`, …). */
  meta?: Record<string, unknown>
}

/**
 * The most recent transfer progress for one in-flight call.
 *
 * Progress is stored latest-only, outside the event log. A single large upload
 * emits progress continuously; appending each tick would evict the entire real
 * event history from the ring buffer within one request, which is the opposite
 * of what an inspector is for.
 */
export interface InspectorProgress {
  phase: 'upload' | 'download'
  loaded: number
  total?: number
  percent?: number
  lengthComputable: boolean
  /** When this tick was recorded (ms). */
  ts: number
  /**
   * Present when the "transfer" is an SSE/HTTP stream: one row for the whole
   * stream, with its latest frame summarised here instead of bytes.
   */
  stream?: InspectorStreamProgress
}

/** The latest frame of a live stream, carried on the progress channel. */
export interface InspectorStreamProgress {
  /** The latest frame's event name. */
  event: string
  /** Frames delivered so far. */
  frames: number
  /** The latest frame's id, when the server sent one. */
  id?: string
  /** The latest frame was the first after a reconnect. */
  resumed?: boolean
  /** The latest frame's event name had no schema in the contract. */
  unknown?: boolean
  /** The latest frame failed its event schema. */
  invalid?: boolean
}

/**
 * How one collapsed timeline row looks: every event sharing a correlation id,
 * reduced to a single request/frame.
 */
export interface InspectorEntry {
  /** `${source}:${id}` — unique across transports. */
  key: string
  source: InspectorSource
  id: string
  label: string
  status: 'pending' | 'success' | 'error' | 'dropped' | 'info'
  startedAt: number
  durationMs?: number
  input?: unknown
  output?: unknown
  error?: unknown
  /**
   * Which wire carried the call, hoisted from the opening event. Absent when
   * the client never reported one.
   */
  transport?: string
  /**
   * Which tab produced the call, hoisted from the opening event. Absent when
   * the client or sync layer never reported one.
   */
  tab?: string
  /** All tags carried by the row's events, deduped in first-seen order. */
  tags?: string[]
  /**
   * The failure's normalized classification — typefetch's `ErrorKind`, hoisted
   * out of the error so a panel can show and filter on it without reaching into
   * a transport-specific body.
   *
   * This is what makes a mixed-transport timeline readable: `status: 404`,
   * gRPC code `5` and GraphQL `extensions.code: "NOT_FOUND"` all render as
   * `not_found`, so one glance answers "what went wrong" without first asking
   * "on which wire".
   */
  errorKind?: string
  /** Latest transfer progress, while the call is still in flight. */
  progress?: InspectorProgress
  events: InspectorEvent[]
}

/**
 * A transport-neutral override. Each connector translates the fields its
 * transport understands and ignores the rest, so a panel offers one control set
 * for HTTP and WS instead of two.
 */
export interface InspectorOverride {
  /** Answer locally: a mocked HTTP response, or a mocked WS ack. */
  mock?: unknown | ((input: unknown) => unknown)
  /** Force a failure. `status` is HTTP-only; `code`/`message` apply to both. */
  error?: { status?: number; code?: string; message?: string }
  /** Artificial latency (ms). */
  latencyMs?: number
  /** Discard the frame. WS-only — HTTP has no equivalent and ignores it. */
  drop?: boolean
}

/**
 * What a connector needs from a transport client: the `instrument` seam both
 * typefetch and typesocket ship. Structural, so neither package is imported.
 */
export interface Instrumentable<TEvent, TOverride> {
  instrument(hook: {
    on?: (event: TEvent) => void
    resolveOverride?: (id: string, input: unknown) => TOverride | undefined
  }): () => void
}

/** Options shared by the request connectors (`connectTypeFetch`, `connectTypeSocket`). */
export interface ConnectorOptions {
  /** Stamp every recorded event with the runtime's tab id (the sync axis). */
  tab?: string
  /** Extra tags attached to every row this connector produces. */
  tags?: string[]
}

/**
 * A cross-tab sync message, structurally. `typewire-sync` is not a dependency
 * of devtools-core (just like typefetch/typesocket), so the connector reads the
 * protocol's fields without importing the package.
 */
export interface SyncMessageLike {
  p?: number
  app?: string
  tab: string
  at?: number
  seq?: number
  t:
    | 'data'
    | 'hint'
    | 'invalidate'
    | 'remove'
    | 'claim'
    | 'result'
    | 'leader'
    | 'user'
  key?: string
  id?: string
  ids?: string[]
  data?: unknown
  lock?: string
  released?: boolean
  ok?: boolean
  error?: unknown
  state?: 'claimed' | 'released'
  topic?: string
  payload?: unknown
}

/** The sync layer's instrumentation event, structurally. */
export type SyncEventLike =
  | {
      type: 'message'
      tab: string
      ts: number
      direction: 'out' | 'in'
      message: SyncMessageLike
    }
  | {
      type: 'leader'
      tab: string
      ts: number
      name: string
      leader: boolean
    }
  | {
      type: 'gate'
      tab: string
      ts: number
      kind: 'query' | 'mutation'
      endpointId: string
      key?: string
      policy: string
      outcome: string
      from?: string
      holder?: string
    }

/**
 * What `connectSync` needs from a sync object: the same `instrument` seam the
 * transports expose, narrowed to the sync event stream. `createTabSync` and
 * `syncQueryClient` both satisfy it.
 */
export interface SyncLike {
  instrument(hook: { on?: (event: SyncEventLike) => void }): () => void
}

/**
 * typefetch's `ErrorLike`/`RichError`, structurally — only the fields the
 * inspector reads. The index signature keeps it assignable from the real thing,
 * which carries a transport-specific body alongside these.
 */
export interface TypeFetchErrorLike {
  message?: string
  status?: number
  code?: string
  /** typefetch's `ErrorKind`: the transport-independent classification. */
  kind?: string
  [key: string]: unknown
}

/** typefetch's `RequestEvent`, structurally. */
export type TypeFetchRequestEvent =
  | {
      type: 'start'
      requestId: string
      endpointId: string
      method: string
      url: string
      /** The adapter that served the call. Absent before the transport registry. */
      transport?: string
      input: unknown
      timestamp: number
    }
  | {
      type: 'success'
      requestId: string
      endpointId: string
      data: unknown
      durationMs: number
      fromMock: boolean
    }
  | {
      type: 'error'
      requestId: string
      endpointId: string
      status?: number
      error: TypeFetchErrorLike
      durationMs: number
    }
  | {
      type: 'progress'
      requestId: string
      endpointId: string
      phase: 'upload' | 'download'
      loaded: number
      total?: number
      percent?: number
      lengthComputable: boolean
      durationMs: number
    }
  | {
      type: 'stream'
      requestId: string
      endpointId: string
      event: string
      frames: number
      id?: string
      resumed?: boolean
      unknown?: boolean
      invalid?: boolean
      durationMs: number
    }

/** typefetch's `Override`, structurally. */
export interface TypeFetchOverride {
  mock?: unknown | ((input: unknown) => unknown)
  error?: { status?: number; code?: string; message?: string; body?: unknown }
  latencyMs?: number
}

/** typesocket's `SocketEvent`, structurally. */
export type TypeSocketEvent =
  | { type: 'connect'; ts: number; socketId?: string; attempt: number }
  | { type: 'disconnect'; ts: number; reason: string }
  | { type: 'connect_error'; ts: number; error: unknown }
  | {
      type: 'outbound'
      frameId: string
      eventId: string
      event: string
      payload: unknown
      ts: number
      queued: boolean
      expectsAck: boolean
    }
  | {
      type: 'ack'
      frameId: string
      eventId: string
      data: unknown
      durationMs: number
      fromMock: boolean
    }
  | {
      type: 'inbound'
      frameId: string
      eventId: string
      event: string
      payload: unknown
      ts: number
      injected: boolean
    }
  | {
      type: 'dropped'
      frameId: string
      eventId: string
      direction: 'inbound' | 'outbound'
      by: 'middleware' | 'override'
      ts: number
    }
  | {
      type: 'frame_error'
      frameId: string
      eventId: string
      direction: 'inbound' | 'outbound'
      error: unknown
      ts: number
    }

/** typesocket's `SocketOverride`, structurally. */
export interface TypeSocketOverride {
  drop?: boolean
  latencyMs?: number
  ack?: unknown | ((input: unknown) => unknown)
  error?: { code?: string; message?: string }
}

// ── query-core, structurally ─────────────────────────────────────────────────
// The query engine is a peer, not a dependency: these mirror its public shape so
// the cache inspector reads and drives a `QueryClient` without importing one.

/** query-core's `QueryState`, structurally. */
export interface QueryStateLike {
  status: 'pending' | 'success' | 'error'
  fetchStatus: 'idle' | 'fetching'
  data: unknown
  error: unknown
  /** When `data` was last written (ms). `0` means never. */
  dataUpdatedAt: number
  /** When `error` was last written (ms). `0` means never. */
  errorUpdatedAt: number
  failureCount: number
  /** Set by `invalidateQueries`; the next read is treated as stale. */
  isInvalidated: boolean
}

/** A mutation's lifecycle, structurally. */
export type MutationStatusLike = 'idle' | 'pending' | 'success' | 'error'

/** query-core's `QueryCacheEvent`, structurally. */
export type QueryCacheEventLike =
  | { type: 'added'; key: string; endpointId: string; state: QueryStateLike }
  | { type: 'updated'; key: string; endpointId: string; state: QueryStateLike }
  | { type: 'removed'; key: string; endpointId: string }
  | {
      type: 'mutation'
      endpointId: string
      status: MutationStatusLike
      variables: unknown
      data: unknown
      error: unknown
    }

/** One live query in the cache, reduced to what the inspector reads. */
export interface QueryCacheEntryLike {
  readonly key: string
  readonly endpointId: string
  readonly input: unknown
  getState(): QueryStateLike
}

/** Which queries an action targets. A subset of query-core's `QueryFilters`. */
export interface QueryFiltersLike {
  endpointId?: string | string[]
  input?: unknown
}

/**
 * A `QueryClient`, reduced to the seam the cache inspector uses: subscribe to
 * the cache bus, enumerate live queries, and drive the three actions a panel
 * offers. Structural, so devtools-core never imports the query engine.
 */
export interface QueryClientLike {
  subscribe(listener: (event: QueryCacheEventLike) => void): () => void
  readonly cache: { getAll(): QueryCacheEntryLike[] }
  invalidateQueries(filters?: QueryFiltersLike): void
  refetchQueries(filters?: QueryFiltersLike): Promise<void>
  removeQueries(filters?: QueryFiltersLike): void
}

/** One row in the cache view: a live query with its current state. */
export interface QuerySnapshot {
  key: string
  endpointId: string
  input: unknown
  state: QueryStateLike
}

/** A recent mutation, kept in a small ring for the cache view's activity list. */
export interface MutationSnapshot {
  /** Synthetic id — mutations carry no cache key. */
  id: string
  endpointId: string
  status: MutationStatusLike
  variables: unknown
  data: unknown
  error: unknown
  ts: number
}

/** The whole cache, as the panel sees it. Replaced wholesale on every change. */
export interface QueryInspectorSnapshot {
  queries: QuerySnapshot[]
  mutations: MutationSnapshot[]
}
