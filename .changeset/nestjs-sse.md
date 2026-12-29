---
"@tahanabavi/typewire-nestjs": minor
---

Add Server-Sent Events server support at the new
`@tahanabavi/typewire-nestjs/sse` entry point:

- **`@SseEndpoint(endpoint, options?)`** — binds a `transport: "sse"` contract's
  `path` and `method` (`GET` default, `POST` allowed) with Nest's `@Sse()`,
  always answers `200`, implies `@UseContract()`, `@SkipEnvelope()` and
  `@UseInterceptors(SseTransformInterceptor)`, and validates structured request
  input like HTTP while skipping terminal response validation/encryption.
- **`SseTransformInterceptor`** — accepts an `AsyncIterable`, RxJS `Observable`,
  array or promise; validates each frame's `data` against `events[event]`
  (stripping undeclared fields and JSON-encoding), permits comment-only
  `{ comment }` heartbeats, and rejects unknown event names or invalid `id` /
  `retry` / `comment` metadata with `ContractResponseViolationException`.
- **`@SseLastEventId()`** — reads the incoming `Last-Event-ID` header for
  resume-aware handlers.
- **Types** — `SseContractEndpoint`, `SseEndpointOptions`, `SseOutFrame`,
  `InferSseFrames`.

`@tahanabavi/typefetch-sse` is an optional peer for this entry only; the main
entry stays free of it. Existing HTTP, gRPC, GraphQL and socket routes are
unchanged.
