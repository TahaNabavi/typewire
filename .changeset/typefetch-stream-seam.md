---
"@tahanabavi/typefetch": minor
---

Add the additive streaming seam that `@tahanabavi/typefetch-sse` plugs into:

- `TransportCapabilities.streaming?: boolean` — the client skips request
  timeout arbitration for a wire whose adapter owns its own idle/retry timing.
- `TransportDecoded.stream?: true` — the client skips `endpoint.response.parse`,
  the response wrapper and response transforms; the adapter validates frames.
- `RequestEvent` gains a `stream` member `{ requestId, endpointId, event,
  frames, id?, resumed?, unknown?, invalid?, durationMs }`, emitted once per
  frame as the consumer pulls it. Instrumentation wraps the stream in a
  transparent proxy so `close()`, `lastEventId`, `resumed` and `closed` pass
  through, and the trace settles with `success`/`error` when the iterator ends
  or fails.

All changes are optional and additive; HTTP, gRPC and GraphQL behaviour and
zero runtime dependencies are unchanged.
