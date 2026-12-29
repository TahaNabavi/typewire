# @tahanabavi/typefetch-sse

![typefetch-sse — typed Server-Sent Events: one schema per event, resumable streams, zero dependencies](./docs/assets/sse-banner.png)

[![npm](https://img.shields.io/npm/v/%40tahanabavi%2Ftypefetch-sse?color=14b8a6)](https://www.npmjs.com/package/@tahanabavi/typefetch-sse)
[![license](https://img.shields.io/badge/license-MIT-22d3ee)](./LICENSE)

**Typed Server-Sent Events for TypeWire contracts.** A schema per event name,
an `AsyncIterable` of discriminated frames, and resume by `Last-Event-ID` — over
ordinary `fetch`, so auth headers, `POST` bodies, middleware and instrumentation
all keep working.

`@tahanabavi/typefetch-sse` is another `TransportAdapter` for
[`@tahanabavi/typefetch`](../typefetch): contracts declare `transport: "sse"`,
the client is registered at the setup site exactly like gRPC and GraphQL, and
the daily call site stays the same. Zero runtime dependencies; peers are
`@tahanabavi/typefetch` and optional `zod` (any Standard Schema validator works).

```bash
npm install @tahanabavi/typefetch-sse
```

---

## Why fetch, not EventSource

The browser's `EventSource` cannot send an `Authorization` header, cannot POST,
and cannot carry a request body — which rules out every authenticated endpoint
and every "stream the answer to this prompt" call. Reading the HTTP response
body as a stream costs nothing extra and works identically in Node, Bun and
Deno.

WebSocket stays [typesocket's](../typesocket) job. The line: **server →
client only, over one HTTP request** is SSE; bidirectional and stateful is a
socket.

## Install

```bash
pnpm add @tahanabavi/typefetch-sse
```

`@tahanabavi/typefetch` `^2.2.0` is a peer dependency (the release that adds the
streaming seam), so an app already using the client has it. Zod is an optional
peer and the documented default; contracts may
use any Standard Schema validator. The package has **zero runtime dependencies**.

Register the transport explicitly at the setup site — a REST-only app never
pays for a wire it does not use:

```ts
import { ApiClient } from '@tahanabavi/typefetch'
import '@tahanabavi/typefetch-sse'
import { sseTransport } from '@tahanabavi/typefetch-sse'

const api = new ApiClient(
  { baseUrl: 'https://api.example.com', transports: [sseTransport()] },
  contracts
)
api.init()
```

## Quick start

```ts
import { z } from 'zod'
import { sseStream } from '@tahanabavi/typefetch-sse'

const contracts = {
  chat: {
    stream: {
      transport: 'sse',
      method: 'POST',
      path: '/chat/:id/stream',
      auth: true,
      request: z.object({
        path: z.object({ id: z.string() }),
        body: z.object({ prompt: z.string() }),
      }),
      events: {
        token: z.object({ text: z.string() }),
        usage: z.object({ input: z.number(), output: z.number() }),
        done: z.object({ reason: z.enum(['stop', 'length']) }),
      },
      response: z.void(), // no terminal body; the frames are the answer
    },
  },
} as const

const stream = await sseStream(api.modules.chat.stream, {
  path: { id },
  body: { prompt },
})

for await (const frame of stream) {
  switch (frame.event) {
    case 'token':
      append(frame.data.text) // frame.data: { text: string }
      break
    case 'usage':
      meter(frame.data)
      break
    case 'done':
      console.log(frame.data.reason)
      break
  }
}

stream.close() // abort the request; no reconnect
stream.lastEventId // where a resume would pick up
stream.resumed // number of successful reconnects
```

The endpoint is still called through the normal client method
(`api.modules.chat.stream(input, options)`), which keeps auth tokens, middleware,
retries and instrumentation in the path. `sseStream()` only refines the static
result to a discriminated union derived from the endpoint's `events` map — the
core never reads transport-specific fields.

## The contract

`transport: "sse"` augments typefetch's open `TransportRegistry` with:

| Field           | Type                                       | Meaning                                                                                  |
| --------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `path`          | `string`                                   | URL path template, e.g. `/chat/:id/stream`                                               |
| `method`        | `'GET' \| 'POST'`                          | HTTP method carrying the stream; default `GET`                                           |
| `events`        | `Record<string, StandardSchemaLike>`       | One schema per SSE `event:` name; the union is the stream's frame type                   |
| `resume`        | `boolean`                                  | Reconnect with `Last-Event-ID` after a transport drop; default `true`                    |
| `idleTimeoutMs` | `number`                                   | Give up after this long with no frame and no comment; default `60000`                    |
| `retry`         | `{ maxAttempts?, backoffMs?, maxBackoffMs? }` | Reconnect budget and backoff; defaults `5`, `1000 ms`, `30000 ms`                    |

Plus the normal contract fields (`request`, `response`, `auth`, `headers`,
`errors`, …). `response` stays required on every contract, so an SSE endpoint
uses `z.void()` as a placeholder; the adapter never validates a terminal body.

Validation happens once at client construction (`client.init()`), not on the
first call. It rejects an empty `events` map, an event name containing CR, LF or
NUL, an invalid `method`, a missing `path`, an unsupported event schema, and a
`responseType` field (a stream has no single body to decode).

`describe()` returns `{ protocol: 'SSE', operation: method ?? 'GET', target: path }`,
so `typewire list`, devtools rows and permission audit payloads keep working
without knowing this transport exists.

`request` is interpreted like HTTP's structured request model — `path`, `query`,
`body`, `headers` (or a flat body for flat schemas). `sseTransport()` options:

| Option          | Meaning                                                             |
| --------------- | ------------------------------------------------------------------- |
| `fetch`         | Injectable `fetch` implementation (defaults to the global `fetch`)   |
| `headers`       | Extra headers sent on every SSE request                             |
| `idleTimeoutMs` | Default idle timeout for endpoints that do not declare one          |
| `retry`         | Default retry policy for endpoints that do not declare one          |

The initial request sends `Accept: text/event-stream` and `Cache-Control:
no-cache`, JSON-encodes a `POST` body, applies endpoint headers and the client's
`Authorization: Bearer …` token. Middleware runs as it does on HTTP; the
transport implements `send()`, so reconnects replay the final,
middleware-processed request.

## Consuming frames

Each yielded value is one of three shapes, discriminated for TypeScript:

| Frame        | Shape                                                               | When                                                               |
| ------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| known        | `{ event, data, id?, resumed? }`                                    | The event name is declared and `data` matches its schema            |
| unknown      | `{ event, data: unknown, id?, unknown: true, resumed? }`            | The server sent an event name with no schema in the contract        |
| invalid      | `{ event, data, error: RichError, kind: 'validation', id?, resumed? }` | The frame failed its event schema; the stream continues          |

A malformed frame never kills the stream — the loop decides whether to skip,
log or retry. `data:` lines are JSON-parsed when possible and kept as text
otherwise; multiple `data:` lines join with newlines, and an event with no
`event:` line arrives as `event: "message"`. The parser handles LF, CRLF and
lone CR line endings, chunk boundaries, a leading BOM, byte-order marks and
ignores unknown fields as the SSE spec requires.

`for await` is the backpressure: the adapter reads from the response body only
as the consumer asks for the next frame, so a slow renderer slows the read
instead of growing an unbounded queue.

The returned stream also exposes:

| Member           | Behaviour                                                         |
| ---------------- | ----------------------------------------------------------------- |
| `close()`        | Aborts the active request, ends the iterator, never reconnects     |
| `lastEventId`    | Latest `id:` seen, which a resume would send as `Last-Event-ID`    |
| `resumed`        | Number of successful reconnects for this stream                    |
| `closed`         | Whether the stream has ended or been closed                        |

## Resume and idle timeouts

`EventSource` reconnects on its own, but generation state does not come back
with it, so a four-minute run that drops at minute three restarts at zero. This
adapter owns reconnect instead:

1. It tracks the latest `id:` from every frame and `id:` line.
2. On a transport-level drop (not `close()`, not an external abort), it waits
   `backoffMs × 2^attempt`, capped at `maxBackoffMs`. If the server sent
   `retry: <ms>`, that interval is honoured instead (still capped).
3. It re-issues the same request with `Last-Event-ID: <id>` when an id is known.
4. The first frame after a successful reconnect carries `resumed: true` once;
   `stream.resumed` increments once per reconnect, and the attempt budget resets
   after a frame arrives.
5. After `maxAttempts` consecutive failed reconnects it rejects with
   `kind: "unavailable"` (`SSE_RETRY_EXHAUSTED`). With `resume: false`, a drop
   fails immediately with `kind: "unavailable"` (`SSE_DROPPED`).

The server makes or breaks resume: one that ignores `Last-Event-ID` replays
from the start, and the package cannot fix that. What it does not do is hide it
— a server that never honoured the header shows up as a stream that starts over
while `stream.resumed` counts the reconnect.

`idleTimeoutMs` covers the other half: a connection that is open but silent is
indistinguishable from a working one until the timer fires. SSE comment lines
(`:heartbeat`) reset it without dispatching a frame, and every received frame
resets it too. When it expires the stream rejects with
`kind: "deadline_exceeded"` (`SSE_IDLE_TIMEOUT`).

## Failure modes

| Mode                           | Behaviour                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| Connection drops mid-stream    | Reconnect with `Last-Event-ID`, backoff, first frame carries `resumed: true`        |
| Server ignores `Last-Event-ID` | Frames repeat; `stream.resumed` says why. Documented, not hidden                    |
| Server never sends anything    | `idleTimeoutMs` fires → `kind: "deadline_exceeded"` (`SSE_IDLE_TIMEOUT`)             |
| One frame fails its schema     | That frame carries `kind: "validation"` and `error: RichError`; the stream continues |
| Unknown event name             | Delivered as `{ event, data, unknown: true }`, never silently dropped               |
| `close()` mid-stream           | Request aborted, iterator returns, no reconnect                                     |
| Non-2xx on open                | Normal `fail()` path — one `RichError` with `kind` from the HTTP status             |
| Wrong content type             | Fails at open with `kind: "internal"` (`SSE_BAD_CONTENT_TYPE`) naming the type received |
| External `AbortSignal`         | Rejects with `kind: "cancelled"` (`SSE_ABORTED`) and never reconnects                |

Non-2xx responses use the contract's `errors` map just like HTTP: a matching
status schema parses the body into `RichError.data`, and the status maps to the
usual `ErrorKind`. Timeouts configured on the endpoint or client **do not**
abort an open stream — the transport declares `capabilities.streaming`, so the
client leaves timing to `idleTimeoutMs` and retry. Response `parse`, wrappers
and response transforms are skipped for the same reason: there is no single
terminal body.

## API reference

| Export                                                               | Kind      | Purpose                                                        |
| -------------------------------------------------------------------- | --------- | -------------------------------------------------------------- |
| `sseTransport(config?)`                                               | function  | The `TransportAdapter<'sse'>` to register at the setup site     |
| `sseStream(method, input, options?)`                                  | function  | Call an SSE endpoint method and refine its frame union          |
| `SseFrameParser`                                                      | class     | The spec-shaped line parser (`feed()`, `end()`, `id`)           |
| `SseEndpointFields`, `SseTransportConfig`, `SseRetryOptions`          | types     | Contract fields and transport defaults                         |
| `SseStream`, `SseStreamMethod`, `SseEndpointMethod`, `SseEvents`      | types     | Stream handle and method refinements                           |
| `SseFrame`, `SseKnownFrame`, `SseUnknownFrame`, `SseInvalidFrame`     | types     | The discriminated frame union                                  |
| `RawSseFrame`, `SseParserHandlers`                                    | types     | Parser input/output                                            |

Registration augments typefetch's `TransportRegistry`:

```ts
declare module '@tahanabavi/typefetch' {
  interface TransportRegistry {
    sse: SseEndpointFields
  }
}
```

## Examples & release notes

|                                                              |                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- |
| [`docs/releases/v0.1.0.md`](./docs/releases/v0.1.0.md)       | First release: transport, typed streams, resume, NestJS  |
| [`docs/SSE.md`](../../docs/SSE.md)                           | Design note: rationale, resume rules, failure modes       |
| [`@tahanabavi/typewire-nestjs/sse`](../nestjs#server-sent-events-sse) | Serve the same SSE contract from NestJS                 |

## License

[MIT](../../LICENSE) © Taha Nabavi
