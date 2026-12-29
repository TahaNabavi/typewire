# @tahanabavi/typefetch-sse

## 0.1.0

### Minor Changes

- 590fb84: Add `@tahanabavi/typefetch-sse` — typed Server-Sent Events over `fetch`, as
  another transport adapter on typefetch's open `TransportRegistry`.

  - **Contract fields** — `path`, optional `method: "GET" | "POST"`, `events:
Record<string, StandardSchemaLike>`, `resume` (default `true`),
    `idleTimeoutMs` (default 60 s) and `retry` (`maxAttempts`, `backoffMs`,
    `maxBackoffMs`). `validate()` runs at `init()` and rejects an empty `events`
    map, invalid event names, bad methods and `responseType`.
  - **`sseStream(method, input, options?)`** — calls the endpoint through its
    normal method (keeping auth, middleware, retries and instrumentation) and
    returns a typed async iterable of discriminated frames: known
    `{ event, data, id?, resumed? }`, unknown `{ event, data, unknown: true }`,
    and invalid `{ event, kind: "validation", error }`; the stream continues
    after a bad frame.
  - **Resume** — tracks `lastEventId`, reconnects with `Last-Event-ID` and
    exponential backoff capped by `maxBackoffMs` (honouring the server `retry:`),
    tags the first frame after reconnect with `resumed: true`, resets the attempt
    budget when a frame arrives, and fails with `unavailable` after
    `maxAttempts`. Comment heartbeats reset `idleTimeoutMs`; `close()` aborts
    without reconnecting.
  - **Spec parser & framing** — `SseFrameParser` handles LF/CRLF/CR, chunk
    boundaries, BOM, multi-line data and JSON-with-text-fallback; unknown fields
    are ignored. Non-2xx uses the normal `fail()`/`errors` path; a wrong content
    type fails at open with `internal` naming the received type.
  - **Shape** — zero runtime dependencies; peers are `@tahanabavi/typefetch`
    `^2.2.0` (the streaming seam) and optional `zod`.
