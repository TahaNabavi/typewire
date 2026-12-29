# TypeFetch

![TypeFetch — any wire, one client: typed contracts over REST, gRPC and GraphQL, with zero runtime dependencies](./docs/assets/typefetch-banner.png)

**TypeFetch** is a strongly typed HTTP client for TypeScript projects, built around **Standard Schema** contracts. Zod is the documented default, and Valibot, ArkType and any other Standard Schema v1 validator work without an adapter.

Define your API once with schemas, then TypeFetch generates a fully typed client with request validation, response validation, middleware support, retries, mock data, response wrappers, token handling, structured request support, contract-driven API testing, CLI workflows, and report generation.

```ts
const user = await api.user.getUser({
  path: { id: '123' },
})
```

> **Using NestJS on the backend?** [`@tahanabavi/typefetch-nestjs`](https://github.com/tahanabavi/typefetch-nestjs) validates the same contracts server-side. See [Backend (NestJS)](#backend-nestjs).

---

## Features

- End-to-end TypeScript inference from any Standard Schema (Zod by default)
- Runtime request and response validation, with a vendor-neutral `ValidationError`
- Standard Schema v1 contracts: Zod 4, Valibot, ArkType, Zod 3 via `safeParse`
- Structured request model: `{ path, query, body, headers }`
- Automatic path parameter injection
- Automatic query string generation
- JSON and `form-data` request bodies
- JSON, text, blob, arrayBuffer, formData, file, stream and raw response types
- Upload progress (via `XMLHttpRequest`) and download progress
- Middleware pipeline
- Built-in retry engine with backoff strategies
- Timeout and `AbortController` support
- Static tokens and dynamic token providers
- Mock mode for development and testing
- Response wrapper support for API envelopes
- Normalized error handling with `RichError`
- Typed per-endpoint error responses via an optional `errors` map
- Stable endpoint identifiers and contract metadata on every generated method
- Runtime instrumentation with structured request lifecycle events
- Per-request runtime overrides for mock, error, latency, and schema swapping
- Pluggable transports — HTTP built in, gRPC, GraphQL and SSE as optional packages
- Streaming seam — adapters can return frames via `AsyncIterable` and emit frame ticks from instrumentation
- Normalized error taxonomy (`RichError.kind`) shared across every transport
- Zero runtime dependencies
- Field-level encryption middleware (optional package)
- Backward-compatible flat request schemas
- Contract-driven API test runner
- Automatic test input generation from JSON Schema (Standard JSON Schema or Zod 4)
- Schema, mock, live, and full API test modes
- Markdown, HTML, and JSON test reports
- CLI commands for project setup, endpoint listing, API testing, and release documentation (optional package)
- Versioned release documentation under `docs/releases`

---

## What's New in v2.2.0

**Streaming as an additive transport capability.** The client can now hand an
open stream back to the caller instead of expecting one terminal response body.
`@tahanabavi/typefetch-sse` is the first adapter to use the seam; the core stays
transport-agnostic.

- `TransportCapabilities.streaming` tells the client to skip the request timeout
  for a wire whose adapter owns its own idle and retry timing.
- `TransportDecoded.stream` tells the client the adapter already validates each
  frame, so `endpoint.response.parse`, response wrappers and response transforms
  are skipped — there is no single terminal body.
- `RequestEvent` gains a `stream` member carrying `event`, `frames`, `id`,
  `resumed`, `unknown`, `invalid` and `durationMs` for one frame. Instrumentation
  wraps the stream transparently, so `close()`, `lastEventId`, `resumed` and
  `closed` pass through, and the call settles with `success`/`error` when the
  iterator ends, fails or closes.

HTTP, gRPC and GraphQL are unchanged: both capabilities are optional and only
read when set. See [`docs/releases/v2.2.0.md`](./docs/releases/v2.2.0.md) and
[`@tahanabavi/typefetch-sse`](../sse).

---

## What's New in v2.1.0

**Any Standard Schema validator, not only Zod.** Contracts can now be written
with Valibot, ArkType, Zod Mini - anything implementing Standard Schema v1 -
and Zod 3 contracts keep working through the `safeParse` fallback. Validation
failures throw a shared `ValidationError` (`kind: 'validation'`) built from the
vendor's issues, so two copies of Zod can no longer misclassify a failure as
`unknown`. GraphQL selection sets, OpenAPI generation and tester auto-input read
Standard JSON Schema through one `jsonSchemaOf()` helper, and the tester's input
generator walks JSON Schema instead of Zod internals.

Zod remains the documented default and existing contracts behave identically.
See [`docs/releases/v2.1.0.md`](./docs/releases/v2.1.0.md) and
[Standard Schema](#standard-schema).

---

## What's New in v2.0.0

**Pluggable transports.** TypeFetch spoke one wire; it now speaks any. gRPC and
GraphQL ship as separate installable packages that feed the same contract, the
same middleware chain, the same `onError` and the same devtools timeline — so
application code stops caring which wire it is on.

```ts
import { ApiClient } from '@tahanabavi/typefetch'
import { graphqlTransport } from '@tahanabavi/typefetch-graphql'
import { grpcTransport } from '@tahanabavi/typefetch-grpc'

const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    transports: [graphqlTransport(), grpcTransport()],
  },
  contracts
)
```

```ts
// http — unchanged; omitting `transport` means "http"
getUser:  { method: "GET", path: "/users/:id", request, response },

// grpc
getUser:  { transport: "grpc", service: "user.v1.UserService", rpc: "GetUser",
            request, response },

// graphql — the selection set is generated from `response`
getUser:  { transport: "graphql", operation: "query", root: "user",
            request: z.object({ id: z.string() }), response: User },
```

`transport: "grpc"` does not compile until the package is installed: transports
merge themselves into an open `TransportRegistry`, so installing one is what
unlocks its contract shape — and its required fields are then fully checked.

**Errors normalize across every wire.** `RichError.kind` classifies every failure
into one shared taxonomy, so a single handler covers all three protocols:

```ts
client.onError((error) => {
  if (error.kind === 'unauthenticated') redirectToLogin() // 401 · gRPC 16 · UNAUTHENTICATED
})
```

**Zero runtime dependencies.** `crypto-js`, `node-forge` and `jiti` moved to
`@tahanabavi/typefetch-encryption` and `@tahanabavi/typewire-cli`.

**Fixed:** a request input that failed its own `request` schema used to escape as
a raw `ZodError` — no `kind`, never passed to `onError`, invisible to
instrumentation — while a bad _response_ one line later did all four. Both ends
of the contract now fail identically.

See [`docs/releases/v2.0.0.md`](./docs/releases/v2.0.0.md) for the full migration
table and the behaviour changes to plan for.

---

## What's New in v1.9.0

Two additions, both fully backward compatible.

**1. Response types.** An endpoint can declare how its body is decoded:

```ts
downloadPdf: {
  method: "GET",
  path: "/reports/:id/pdf",
  responseType: "blob",   // ← new: json | text | blob | arrayBuffer
  response: zBlob(),      //   | formData | file | stream | response
}
```

`responseType: "file"` goes one step further and hands back
`{ blob, filename, contentType, size }`, with `filename` already parsed out of
`Content-Disposition`. See [Response Types](#response-types).

**2. Upload and download progress**, as per-request options:

```ts
await api.media.upload(input, {
  onUploadProgress: ({ percent }) => setProgress(percent ?? 0),
})
```

`fetch` has no upload-progress API, so passing `onUploadProgress` switches that
request to `XMLHttpRequest` — middleware is unaffected, and requests without it
keep the unchanged `fetch` path. In React, `useMutation(endpoint, {
trackProgress: "upload" })` puts it directly in the mutation's state. See
[Upload and Download Progress](#upload-and-download-progress).

**Two fixes**, both behavior changes worth reading before upgrading:

- Failed responses are no longer decoded with `res.json()` before their status is
  checked, so an HTML 502 or an empty 401 now produces a `RichError` carrying
  `status` instead of a raw `SyntaxError`. See
  [Non-JSON error bodies](#non-json-error-bodies).
- `onError` now fires **once per failed request** instead of once per layer that
  saw the error — a request with `maxRetries: 2` called it four times. See
  [Error Handling](#error-handling).

---

## What's New in v1.8.0

An endpoint may now carry an optional **`permission`** requirement, declared once
on the contract — the flag names your frontend and backend both check:

```ts
export const contracts = {
  message: {
    remove: {
      method: 'DELETE',
      path: '/messages/:id',
      permission: { require: ['chat.MANAGE_MESSAGES'] }, // ← new, optional
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: z.object({ removed: z.string() }),
    },
  },
}
```

`PermissionRequirement` is `{ require?, any?, reason? }` — `require` needs _all_
listed flags, `any` needs _at least one_. A server guard
([`@tahanabavi/typewire-nestjs`](../nestjs)) reads it off the contract and rejects
with a typed **403** naming the missing flags; the client can read the same key to
pre-block a call before it leaves the browser. The flag names reference a
[`@tahanabavi/type-permission`](../permission) bit map, but the type is
**redeclared structurally**, so TypeFetch gains **no new dependency** — exactly
how `type-devtools-core` redeclares transport types.

Purely additive: endpoints without a `permission` key behave byte-for-byte as
before. See [`docs/releases/v1.8.0.md`](./docs/releases/v1.8.0.md).

---

## What's New in v1.7.0

TypeFetch adds an **additive instrumentation layer**. Every generated method now
carries stable metadata (`endpointId` + the original `endpoint`), and
`client.instrument(...)` exposes structured lifecycle events (with parsed input
and parsed output) plus optional per-request **overrides** — force a mock,
simulate an error/latency, or swap the request/response schema at runtime,
without touching the contract.

When no hook is registered, request handling is byte-for-byte identical to
before. See [Instrumentation & Runtime Overrides](#instrumentation--runtime-overrides)
and [`docs/releases/v1.7.0.md`](./docs/releases/v1.7.0.md).

---

## What's New in v1.6.0

TypeFetch now includes a contract-driven testing layer and CLI tooling.

### Testing runner

The testing runner can discover endpoints from your contracts, generate valid request inputs, run schema/mock/live checks, validate responses, and export reports.

Supported modes:

- `schema` — validates generated or custom request input without network calls
- `mock` — validates endpoint `mockData` against the response schema
- `live` — executes real requests through `ApiClient`
- `full` — runs schema, mock, and live phases where applicable

### CLI

The CLI provides a simple workflow for setting up and running contract tests. It
ships as a separate dev dependency, so a production bundle never carries it:

```bash
npm install -D @tahanabavi/typewire-cli
```

> **Moved in v2.0.0.** The CLI bin used to live in the core package (as
> `typefetch`; the command is now `typewire`),
> which meant every consumer installed `jiti` to get a client library.

```bash
npx typewire init
npx typewire test --mode full --format markdown,json,html --output ./typefetch-report/report
npx typewire list
```

### Endpoint test metadata

Endpoints can now include optional `test` metadata for custom inputs, tags, expected errors, destructive endpoint safety, and context-based flows.

```ts
getUserById: {
  method: "GET",
  path: "/users/:id",
  request: z.object({
    path: z.object({
      id: z.string(),
    }),
  }),
  response: z.object({
    id: z.string(),
    name: z.string(),
  }),
  test: {
    tags: ["user", "smoke"],
    input: {
      path: {
        id: "user-1",
      },
    },
  },
}
```

---

## Installation

```bash
npm install @tahanabavi/typefetch zod
```

Or with Yarn:

```bash
yarn add @tahanabavi/typefetch zod
```

Or with pnpm:

```bash
pnpm add @tahanabavi/typefetch zod
```

`zod` is the documented default and remains the only peer dependency in v2.x.
Contracts from any Standard Schema vendor work; the core itself has **zero
runtime dependencies**.

### Optional packages

Install only what you use — nothing below is bundled unless you register it.

| Package                            | Add when you need      |
| ---------------------------------- | ---------------------- |
| `@tahanabavi/typefetch-graphql`    | GraphQL routes         |
| `@tahanabavi/typefetch-grpc`       | gRPC / Connect routes  |
| `@tahanabavi/typefetch-encryption` | `encryptionMiddleware` |
| `@tahanabavi/typewire-cli`         | the `typewire` command |

---

## Quick Start

```ts
import { z } from 'zod'
import { ApiClient } from '@tahanabavi/typefetch'

const contracts = {
  user: {
    getUser: {
      method: 'GET',
      path: '/users/:id',
      auth: true,
      request: z.object({
        path: z.object({
          id: z.string(),
        }),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },
  },
} as const

const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    tokenProvider: async () => 'your-token',
  },
  contracts
)

client.init()

const api = client.modules

const user = await api.user.getUser({
  path: { id: '123' },
})

console.log(user.name)
```

---

## Defining API Contracts

A TypeFetch contract is a grouped object of modules and endpoints.

```ts
const contracts = {
  user: {
    getUser: {
      method: 'GET',
      path: '/users/:id',
      request: z.object({
        path: z.object({
          id: z.string(),
        }),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },

    createUser: {
      method: 'POST',
      path: '/users',
      request: z.object({
        body: z.object({
          name: z.string(),
          email: z.string().email(),
        }),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
      }),
    },
  },
} as const
```

After calling `client.init()`, TypeFetch generates typed methods:

```ts
await api.user.getUser({
  path: { id: '123' },
})

await api.user.createUser({
  body: {
    name: 'Taha',
    email: 'taha@example.com',
  },
})
```

---

## Standard Schema

Contracts accept any [Standard Schema v1](https://standardschema.dev) validator:
Zod 4, Valibot, ArkType, Zod Mini, or a hand-written object carrying
`~standard.validate`. Zod remains the documented default and the examples in
this README still use it, but nothing in validation is Zod-specific:

```ts
import * as v from 'valibot' // or arktype, zod, ...

const contracts = {
  user: {
    getUser: {
      method: 'GET',
      path: '/users/:id',
      request: v.object({ path: v.object({ id: v.string() }) }),
      response: v.object({ id: v.string(), name: v.string() }),
    },
  },
}
```

Resolution order inside `validate()`:

1. `schema['~standard'].validate` - Standard Schema v1.
2. `schema.safeParse` - Zod 3 and other Zod-shaped schemas.
3. Otherwise the client throws at `client.init()`, naming the endpoint, rather
   than failing on the first request.

Validation failures throw `ValidationError` with `kind: 'validation'`, the
vendor's `issues`, and the schema's `vendor` name. The client converts that into
a `RichError` with `code: 'VALIDATION_ERROR'` and `errors` grouped by the first
issue-path segment, regardless of which vendor produced the issues. Issue paths
may use plain keys or `{ key }` segments; both normalize to the same shape.

`~standard.validate` may return a promise. TypeFetch's call sites are
synchronous, so `validate()` detects a thenable and throws a clear
"validates asynchronously" error instead of returning the promise as parsed
data. Call `validateAsync()` directly for schemas that genuinely need async
validation.

Shape-reading features - GraphQL selection sets, OpenAPI generation and the
tester's auto-input - go through `jsonSchemaOf(schema, target, io, options)`:

1. `schema['~standard'].jsonSchema` - Standard JSON Schema v1.
2. A direct `schema.toJSONSchema()` method when present.
3. Zod 4's `toJSONSchema()`, loaded without a static import, for Zod 4.0/4.1.
4. Otherwise an error naming the vendor and the escape hatch: `document` for
   GraphQL, an explicit `input` for the tester.

```ts
import {
  jsonSchemaOf,
  validate,
  ValidationError,
} from '@tahanabavi/typefetch'

const parsed = validate(schema, input)
const json = jsonSchemaOf(schema, 'draft-2020-12', 'input')
```

The module also exports `validateAsync`, `AnySchema`, `StandardSchemaV1`,
`StandardJSONSchemaV1`, `InferSchemaInput`, `InferSchemaOutput`,
`validationIssuesOf`, `normalizeIssuePath`, `formatIssuePath` and
`fieldErrorsFromIssues`.

> **Still Zod at the edges in v2.x.** The Zod schema helpers (`zBlob`, `zFile`,
> `makeRequestSchema`, ...) remain on the root entry until the v3 `/zod`
> subpath; `zod` remains the only peer dependency; and the NestJS package's
> request-shape detection and wire coercion still inspect Zod internals. See
> [Backend (NestJS)](#backend-nestjs).

---

## Structured Request Model

The recommended request shape is:

```ts
z.object({
  path: z.object({}).optional(),
  query: z.object({}).optional(),
  body: z.any().optional(),
  headers: z.record(z.string(), z.string()).optional(),
})
```

Each section has a specific purpose.

| Key       | Purpose                                    |
| --------- | ------------------------------------------ |
| `path`    | Replaces path parameters like `/users/:id` |
| `query`   | Builds the query string                    |
| `body`    | Sent as the JSON or `form-data` body       |
| `headers` | Per-request headers                        |

Example:

```ts
const contracts = {
  user: {
    updateUser: {
      method: 'PATCH',
      path: '/users/:id',
      request: z.object({
        path: z.object({
          id: z.string(),
        }),
        query: z
          .object({
            notify: z.boolean().optional(),
          })
          .optional(),
        body: z.object({
          name: z.string(),
        }),
        headers: z.record(z.string(), z.string()).optional(),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },
  },
} as const
```

Usage:

```ts
await api.user.updateUser({
  path: { id: '123' },
  query: { notify: true },
  headers: {
    'X-Tenant': 'main',
  },
  body: {
    name: 'Taha',
  },
})
```

TypeFetch sends:

```ts
PATCH /users/123?notify=true
```

With body:

```json
{
  "name": "Taha"
}
```

---

## Request Schema Helper

You can use `makeRequestSchema` to make structured request schemas easier to write.

```ts
import { z } from 'zod'
import { makeRequestSchema } from '@tahanabavi/typefetch'

const updateUserRequest = makeRequestSchema<
  { id: z.ZodString },
  { notify: z.ZodOptional<z.ZodBoolean> },
  z.ZodObject<{
    name: z.ZodString
  }>
>()({
  path: z.object({
    id: z.string(),
  }),
  query: z.object({
    notify: z.boolean().optional(),
  }),
  body: z.object({
    name: z.string(),
  }),
  headers: z.record(z.string(), z.string()).optional(),
})
```

Use it inside an endpoint:

```ts
const contracts = {
  user: {
    updateUser: {
      method: 'PATCH',
      path: '/users/:id',
      request: updateUserRequest,
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },
  },
} as const
```

---

## Backward Compatibility

Flat request schemas are still supported.

```ts
const contracts = {
  user: {
    createUser: {
      method: 'POST',
      path: '/users',
      request: z.object({
        name: z.string(),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },
  },
} as const
```

Usage:

```ts
await api.user.createUser({
  name: 'Taha',
})
```

For non-`GET` requests, the full flat input is sent as the JSON body.

For `GET` requests, flat input is validated but no body is sent.

---

## Creating the Client

```ts
import { ApiClient } from '@tahanabavi/typefetch'

const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
  },
  contracts
)

client.init()

const api = client.modules
```

Always call `client.init()` before using `client.modules`.

---

## Client Configuration

```ts
const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    token: 'static-token',
    tokenProvider: async () => 'dynamic-token',
    useMockData: false,
    mockDelay: {
      min: 200,
      max: 1000,
    },
  },
  contracts
)
```

| Option          | Type                              | Description            |
| --------------- | --------------------------------- | ---------------------- |
| `baseUrl`       | `string`                          | Base API URL           |
| `token`         | `string`                          | Static bearer token    |
| `tokenProvider` | `() => string \| Promise<string>` | Dynamic token provider |
| `useMockData`   | `boolean`                         | Enables mock mode      |
| `mockDelay`     | `{ min: number; max: number }`    | Simulated mock latency |

When both `token` and `tokenProvider` are provided, `tokenProvider` takes priority.

---

## Transports

An endpoint's `transport` decides which wire it travels over. HTTP is built in
and is the default, so **omitting `transport` means `"http"`** and every contract
written before v2.0.0 is unchanged.

```ts
export const contracts = {
  user: {
    // http — the default; no `transport` key needed
    getUser: {
      method: 'GET',
      path: '/users/:id',
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: User,
    },

    // grpc — needs @tahanabavi/typefetch-grpc
    syncUser: {
      transport: 'grpc',
      service: 'user.v1.UserService',
      rpc: 'SyncUser',
      request: z.object({ id: z.string() }),
      response: User,
      deadlineMs: 5_000,
    },

    // graphql — needs @tahanabavi/typefetch-graphql
    userProfile: {
      transport: 'graphql',
      operation: 'query',
      root: 'user',
      request: z.object({ id: z.string() }),
      response: User,
    },

    // sse — needs @tahanabavi/typefetch-sse
    streamChat: {
      transport: 'sse',
      method: 'POST',
      path: '/chat/:id/stream',
      request: z.object({
        path: z.object({ id: z.string() }),
        body: z.object({ prompt: z.string() }),
      }),
      events: {
        token: z.object({ text: z.string() }),
        done: z.object({ reason: z.string() }),
      },
      response: z.void(),
    },
  },
}
```

### Registering

Adapters are passed explicitly at the setup site, so an app that never registers
a transport never ships a byte of it:

```ts
import { ApiClient } from '@tahanabavi/typefetch'
import { graphqlTransport } from '@tahanabavi/typefetch-graphql'
import { grpcTransport } from '@tahanabavi/typefetch-grpc'
import { sseTransport } from '@tahanabavi/typefetch-sse'

const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    transports: [
      graphqlTransport({ url: 'https://api.example.com/graphql' }),
      grpcTransport({ baseUrl: 'https://grpc.example.com' }),
      sseTransport(),
    ],
  },
  contracts
)

client.init()
```

A route naming a transport with no adapter registered fails at `init()` with the
endpoint id in the message — never on the first call in production. Each adapter
also validates its own routes there, so a gRPC endpoint missing `service`, or a
GraphQL response schema whose selection set cannot be generated, stops the client
being built.

### Why the type only appears once installed

Transports merge themselves into an open registry:

```ts
// inside @tahanabavi/typefetch-grpc
declare module '@tahanabavi/typefetch' {
  interface TransportRegistry {
    grpc: {
      service: string
      rpc: string
      deadlineMs?: number
      codec?: GrpcCodec
    }
  }
}
```

So `transport: "grpc"` is a type error until the package is a dependency, and
once it is, the route is fully checked — including that a gRPC route may **not**
carry `path`, `method`, `bodyType` or `responseType`. None of those mean anything
for a unary RPC.

### What is shared

Everything except the four things that genuinely differ per wire. Retry, `auth`
and token providers, `timeout`, `AbortSignal`, mock mode, forced mocks,
`instrument()` events and overrides, and the entire middleware chain are
transport-independent.

`endpointId` is also unchanged, which is why `typefetch-query-core` and
`type-devtools` work with every transport without knowing any of them exist.

### Identifying a route

Tooling must never read `method` or `path` directly, since those exist only on
HTTP routes. Ask the transport instead:

```ts
import { describeEndpoint } from '@tahanabavi/typefetch'

describeEndpoint(contracts.user.syncUser)
// { protocol: "gRPC", operation: "unary", target: "user.v1.UserService/SyncUser" }
```

### Capabilities

A transport declares what it cannot do, so the client warns rather than silently
doing nothing. `onUploadProgress` on a gRPC or GraphQL route logs a warning
instead of leaving a progress bar frozen at zero.

Streaming is declared through the same capability object. Setting
`capabilities.streaming` delegates timing to the adapter — the client's
`timeout` no longer aborts an open stream — and `decode()` returning
`{ stream: true, ... }` tells the client not to run `endpoint.response.parse`,
the response wrapper or response transforms on an iterator of frames. An adapter
that validates frames itself handles both; everything else stays unchanged.

### `driver` — pinning the sender on an http route

`fetch` cannot report upload progress, so the client switches to
`XMLHttpRequest` for any request that asks for it. `driver` makes that choice
explicit per endpoint:

```ts
uploadAvatar: {
  method: "POST",
  path: "/avatar",
  driver: "xhr",     // always XHR, so progress works without a per-call handler
  request, response,
}
```

| `driver`             | Behaviour                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `"auto"` _(default)_ | `fetch`, switching to XHR only when a call asks for upload progress                       |
| `"fetch"`            | Always `fetch` — pins the modern path when a proxy or polyfill makes the swap undesirable |
| `"xhr"`              | Always `XMLHttpRequest` where it exists, falling back to `fetch` with a one-time warning  |

XHR has no equivalent for `cache`, `mode`, `redirect`, `referrerPolicy`,
`integrity` or `duplex`, so those `RequestInit` fields are dropped on the XHR
path rather than silently misapplied.

---

## Authentication

Set `auth: true` on endpoints that require an authorization token.

```ts
const contracts = {
  user: {
    getProfile: {
      method: 'GET',
      path: '/profile',
      auth: true,
      request: z.object({}),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
    },
  },
} as const
```

Use a static token:

```ts
const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    token: 'my-token',
  },
  contracts
)
```

Or use a dynamic token provider:

```ts
const client = new ApiClient(
  {
    baseUrl: 'https://api.example.com',
    tokenProvider: async () => {
      return localStorage.getItem('token') ?? ''
    },
  },
  contracts
)
```

You can also set the token provider later:

```ts
client.setTokenProvider(async () => 'new-token')
```

---

## Permissions

Where `auth` answers _"is there a token?"_, `permission` answers _"is this actor
allowed?"_ — declared once on the contract, enforced on the server and mirrored
on the client. It is optional and additive: endpoints without it are unaffected.

```ts
const contracts = {
  message: {
    remove: {
      method: 'DELETE',
      path: '/messages/:id',
      auth: true,
      permission: { require: ['chat.MANAGE_MESSAGES'] },
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: z.object({ removed: z.string() }),
    },
  },
} as const
```

The `permission` value is a `PermissionRequirement`:

| Field     | Type                | Meaning                                                |
| --------- | ------------------- | ------------------------------------------------------ |
| `require` | `readonly string[]` | The actor must hold **all** of these flags (`hasAll`). |
| `any`     | `readonly string[]` | The actor must hold **at least one** (`hasAny`).       |
| `reason`  | `string`            | Human message, surfaced in the 403 body / audit log.   |

The flag names reference a [`@tahanabavi/type-permission`](../permission) bit
map. To keep TypeFetch dependency-free, `PermissionRequirement` is **redeclared
structurally** here — it is structurally identical to that package's type, so
`P.authorize(perms, endpoint.permission)` type-checks with no adapter.

**Server** — [`@tahanabavi/typewire-nestjs`](../nestjs) ships
`createPermissionGuard({ getPermissions, authorize })` that reads the requirement
off the contract and rejects with a `403` naming the missing flags.

**Client** — register `createPermissionMiddleware` once and every endpoint with a
`permission` key is pre-blocked before the request leaves the browser. It's the
mirror of the server guard — inject where the bits are (`getPermissions`) and how
to evaluate (`authorize`), and it stays dependency-free:

```ts
import { createPermissionMiddleware } from '@tahanabavi/typefetch'
import { P } from './permissions'

client.use(
  createPermissionMiddleware({
    getPermissions: () => store.getSnapshot().global, // keep it cheap; runs per request
    authorize: P.authorize,
    onDeny: ({ decision }) => console.warn('denied', decision.missing),
  })
)

// throws PermissionDeniedError *before* sending — only when the contract
// declares a permission the user lacks; other endpoints are untouched:
await api.message.remove({ path: { id } })
```

`PermissionDeniedError` carries `{ status: 403, missing, missingAny? }`, so a
client block reads like the server's 403. The check is **UX only** — the server
recomputes from the session and remains the real enforcement point. Same
declaration, both ends. Full details in
[`docs/releases/v1.8.0.md`](./docs/releases/v1.8.0.md).

---

## Middleware System

TypeFetch supports middleware for logging, authentication, caching, retries, encryption, and custom request behavior.

```ts
client.use(async (ctx, next) => {
  console.log('Request:', ctx.url)

  const response = await next()

  console.log('Response:', response.status)

  return response
})
```

Middlewares run in registration order before the request, then unwind in reverse order after the response.

```ts
client.use(firstMiddleware)
client.use(secondMiddleware)
```

Execution flow:

```txt
firstMiddleware before
secondMiddleware before
fetch
secondMiddleware after
firstMiddleware after
```

---

## Built-in Middlewares

Depending on how you export your middlewares, they can be registered directly or as factories.

Direct middleware example:

```ts
client.use(loggingMiddleware, {
  debug: true,
  logRequest: true,
  logResponse: true,
})
```

Factory middleware example:

```ts
client.use(cacheMiddleware({ ttl: 60_000 }))
client.use(retryMiddleware({ maxRetries: 3, delay: 300 }))
```

---

## Retry Engine

TypeFetch includes a built-in retry engine on the client.

```ts
client.setRetryConfig({
  maxRetries: 3,
  backoff: 'exponential',
  retryCondition: (error, attempt) => {
    return error.status !== undefined && error.status >= 500
  },
})
```

Supported backoff strategies:

| Strategy      | Behavior                       |
| ------------- | ------------------------------ |
| `fixed`       | Same delay each retry          |
| `linear`      | Delay increases linearly       |
| `exponential` | Delay doubles after each retry |

Example:

```ts
client.setRetryConfig({
  maxRetries: 3,
  backoff: 'fixed',
})
```

---

## Timeout and Abort Support

Each request can receive per-call options.

```ts
await api.user.getUser(
  {
    path: { id: '123' },
  },
  {
    timeout: 5000,
  }
)
```

You can also pass an external `AbortSignal`.

```ts
const controller = new AbortController()

await api.user.getUser(
  {
    path: { id: '123' },
  },
  {
    signal: controller.signal,
  }
)

controller.abort()
```

---

## Mock Mode

Mock mode lets you return endpoint-level mock data instead of calling the network.

```ts
const contracts = {
  user: {
    getUser: {
      method: 'GET',
      path: '/users/:id',
      request: z.object({
        path: z.object({
          id: z.string(),
        }),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
      mockData: {
        id: 'mock-1',
        name: 'Mock User',
      },
    },
  },
} as const
```

Enable mock mode:

```ts
client.setMockMode(true, {
  min: 200,
  max: 1000,
})
```

Dynamic mock data is also supported:

```ts
mockData: () => ({
  id: crypto.randomUUID(),
  name: 'Dynamic Mock User',
})
```

Mock responses are still validated against the endpoint response schema.

---

## Response Wrappers

Many APIs return wrapped responses.

```json
{
  "success": true,
  "data": {
    "id": "123",
    "name": "Taha"
  },
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

TypeFetch can validate and unwrap these responses.

```ts
import { z } from 'zod'

client.setResponseWrapper((successResponse) =>
  z.union([
    z.object({
      success: z.literal(true),
      data: successResponse,
      timestamp: z.string().optional(),
      requestId: z.string().optional(),
    }),
    z.object({
      success: z.literal(false),
      message: z.string(),
      code: z.number().optional(),
      timestamp: z.string().optional(),
      requestId: z.string().optional(),
    }),
  ])
)
```

Successful responses return only `data`.

Failed wrapped responses throw `RichError`.

---

## Error Handling

TypeFetch normalizes errors into `RichError`.

```ts
client.onError((error) => {
  console.error(error.message)
  console.error(error.status)
  console.error(error.code)
})
```

`RichError` may include:

```ts
{
  message: string;
  status?: number;
  code?: string;
  title?: string;
  detail?: string;
  errors?: Record<string, string[]>;
}
```

Handled error types include:

- HTTP errors
- Validation errors
- Wrapped API errors
- Missing token errors
- Network errors
- Timeout errors
- Retry exhaustion

`onError` fires **exactly once per failed request** — after retries are
exhausted, not once per attempt.

> **Changed in v1.9.0.** It previously fired once per layer that saw the error on
> its way out: twice for a plain HTTP failure, and once per attempt plus one when
> retries were configured (a request with `maxRetries: 2` called it four times).
> If you were compensating for the duplicates, remove that.

Example:

```ts
try {
  await api.user.getUser({
    path: { id: 'missing' },
  })
} catch (error) {
  if (error instanceof RichError) {
    console.error(error.status, error.message)
  }
}
```

### Non-JSON error bodies

A failed response is read as text and _then_ parsed, never with `res.json()`
directly. Real failures are frequently not JSON — a 502 from a proxy is an HTML
page, a 401 from a gateway is often empty — and the HTTP status is the single
most useful fact about them.

- JSON body → parsed, and `data` typed against the endpoint's `errors` map.
- Anything else → the raw text lands in `error.detail`.
- Empty body → still a `RichError` carrying `status`.

`message` falls back through the body's `message`, then `statusText`, then
`HTTP <status>`.

This applies whatever the endpoint's `responseType` is: a `blob` endpoint still
reports its 404 as JSON.

> **Changed in v1.9.0.** Before this, the body was decoded with `res.json()`
> _before_ the status was checked, so any non-JSON failure threw a raw
> `SyntaxError` and the status never reached the caller. If you have a `catch`
> that special-cases that `SyntaxError`, it now receives a `RichError` instead.

---

## Typed Error Responses

An endpoint declares its **success** (`2xx`) body via `response`. You can optionally declare the body of **error** responses with an `errors` map keyed by HTTP status code. Each value is a schema (any Standard Schema; Zod by default).

```ts
createUser: {
  method: "POST",
  path: "/users",
  request: z.object({ body: z.object({ email: z.string().email() }) }),
  response: z.object({ id: z.string() }),
  errors: {
    409: z.object({ code: z.literal("EMAIL_TAKEN"), conflictField: z.string() }),
    422: z.object({ code: z.literal("INVALID"), issues: z.array(z.string()) }),
  },
}
```

This is fully backward compatible: endpoints without `errors` behave exactly as before.

### Typed error bodies on the client

When a request fails and a schema is declared for the response status, the client parses the body and attaches it to `RichError.data`. Use the `isContractError` guard to narrow a caught error to a specific status and get a fully typed `data`.

```ts
import { isContractError } from '@tahanabavi/typefetch'
import { contracts } from './contracts'

try {
  await api.user.createUser({ body: { email } })
} catch (e) {
  if (isContractError(contracts.user.createUser, e, 409)) {
    e.data.conflictField // fully typed from the 409 schema
  }
}
```

`isContractError(endpoint, error, status)` returns `true` only when `error` is a `RichError` whose `status` matches **and** whose body actually validated against the declared schema (`RichError.dataParsed === true`). This keeps the narrowed type honest: if the server returns that status with a body that doesn't match the contract, the guard returns `false` instead of claiming `error.data` has a shape it doesn't.

### Fail-open parsing

Error typing never masks the real error:

- If no schema is declared for the status, `RichError.data` holds the **raw** JSON body and `RichError.dataParsed` is `false`.
- If the body does not match the declared schema, `RichError.data` falls back to the **raw** JSON body and `RichError.dataParsed` is `false`.
- Only when a schema is declared and the body passes it is `RichError.dataParsed` `true` and `RichError.data` the parsed, typed body.
- All existing `RichError` fields (`message`, `status`, `code`, `title`, `detail`, `errors`) are unchanged.

### Type helpers

```ts
import type { InferError, InferErrors } from '@tahanabavi/typefetch'

type Conflict = InferError<typeof contracts.user.createUser, 409>
// { code: "EMAIL_TAKEN"; conflictField: string }

type AllErrors = InferErrors<typeof contracts.user.createUser>
// { 409: {...}; 422: {...} }
```

External tools (such as [`@tahanabavi/typefetch-nestjs`](https://github.com/tahanabavi/typefetch-nestjs)) can iterate `endpoint.errors` to emit an OpenAPI `responses[status]` entry per declared error and validate error bodies against the contract.

---

## File Uploads

Set `bodyType: "form-data"` on an endpoint.

```ts
const contracts = {
  user: {
    uploadAvatar: {
      method: 'POST',
      path: '/users/:id/avatar',
      bodyType: 'form-data',
      request: z.object({
        path: z.object({
          id: z.string(),
        }),
        body: z.object({
          file: z.instanceof(File),
          alt: z.string().optional(),
        }),
      }),
      response: z.object({
        uploaded: z.boolean(),
      }),
    },
  },
} as const
```

Usage:

```ts
await api.user.uploadAvatar({
  path: { id: '123' },
  body: {
    file,
    alt: 'Profile avatar',
  },
})
```

When using `form-data`, TypeFetch does not force the `Content-Type: application/json` header.

For a progress bar on the upload, see [Upload and Download Progress](#upload-and-download-progress).

---

## Response Types

By default a response body is read as JSON. Set `responseType` on the endpoint to
read it as something else:

```ts
import { z } from 'zod'
import { zBlob, zFile } from '@tahanabavi/typefetch'

const contracts = {
  report: {
    downloadPdf: {
      method: 'GET',
      path: '/reports/:id/pdf',
      responseType: 'blob', // ← new
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: zBlob(),
    },
  },
} as const

const pdf = await api.report.downloadPdf({ path: { id: '42' } })
// pdf: Blob
```

| `responseType`  | Resolves to                             | Schema helper    |
| --------------- | --------------------------------------- | ---------------- |
| `"json"`        | parsed JSON _(default)_                 | any schema       |
| `"text"`        | `string`                                | `z.string()`     |
| `"blob"`        | `Blob`                                  | `zBlob()`        |
| `"arrayBuffer"` | `ArrayBuffer`                           | `zArrayBuffer()` |
| `"formData"`    | `FormData`                              | `zFormData()`    |
| `"file"`        | `{ blob, filename, contentType, size }` | `zFile()`        |
| `"stream"`      | `ReadableStream \| null` _(undrained)_  | `zStream()`      |
| `"response"`    | the whole `Response` _(untouched)_      | `zResponse()`    |

`responseType` lives on the **contract**, not on the call. The decoded value is
what the endpoint's `response` schema validates, so a per-call override would
silently invalidate the endpoint's inferred return type.

### Schema helpers

Write `response: zBlob()`, not `response: z.instanceof(Blob)`. The latter reads
the global when the module is _evaluated_, so merely importing a contract that
uses it throws a `ReferenceError` anywhere `Blob` is absent — older Node, and any
server-side render that loads your shared contract file. Every helper here defers
that lookup into the validator, so the schema is always constructible. These
helpers construct Zod schemas; they stay on the root entry until v3.

### Downloading a file

`responseType: "file"` returns the blob together with the metadata you would
otherwise re-derive from the response headers by hand:

```ts
const { blob, filename, contentType, size } = await api.report.downloadFile({
  path: { id: '42' },
})

const url = URL.createObjectURL(blob)
Object.assign(document.createElement('a'), {
  href: url,
  download: filename ?? 'report.pdf',
}).click()
URL.revokeObjectURL(url)
```

`filename` is parsed from `Content-Disposition`, preferring the RFC 5987
`filename*` form, with any directory component stripped. It is `undefined` when
the header is absent — **including** the common cross-origin case where the
server did not send `Access-Control-Expose-Headers: Content-Disposition`, which
makes the header invisible to the browser even though it was sent. Always keep a
fallback name.

### What is skipped for non-JSON types

`setResponseWrapper` and `useResponseTransform` apply to `"json"` and `"text"`
only. Unwrapping an envelope from a `Blob`, or spreading one into a transform
written for records, would corrupt exactly the payloads these response types
exist for.

Error responses ignore `responseType` entirely. A 404 from a blob endpoint is
still JSON, so failures are always read defensively — see
[Error Handling](#error-handling).

---

## Upload and Download Progress

Pass `onUploadProgress` / `onDownloadProgress` as **per-request** options —
progress is a call-site concern, not a contract fact:

```ts
await api.media.upload(
  { body: { file } },
  {
    onUploadProgress: ({ percent, loaded, total }) => {
      setProgress(percent ?? 0)
    },
  }
)
```

Each tick is a `TransferProgress`:

```ts
type TransferProgress = {
  phase: 'upload' | 'download'
  loaded: number // bytes so far
  total?: number // only when the length is known
  percent?: number // 0–100, two decimals, only when known
  lengthComputable: boolean // false → render an indeterminate bar
}
```

### How upload progress works

**`fetch` cannot report upload progress** — there is no such API, and the
streaming-request-body workaround (`ReadableStream` body + `duplex: "half"`) is
Chromium-only and requires HTTP/2.

So when — and only when — you pass `onUploadProgress`, TypeFetch swaps the final
transport for `XMLHttpRequest`, which can. Your middleware is unaffected: the
chain still receives the same context and is still handed a `Response`. A request
without the handler takes the unchanged `fetch` path.

Three consequences worth knowing:

- **Node and SSR have no `XMLHttpRequest`.** The request still runs over `fetch`
  and the handler is never called. TypeFetch warns once so the silence isn't
  mistaken for a stalled upload.
- **Some `RequestInit` fields have no XHR equivalent** and are not carried over:
  `cache`, `mode`, `redirect`, `referrerPolicy`, `integrity`. `credentials:
"include"` maps to `withCredentials`.
- **Retries restart progress.** Each attempt re-sends the whole body and begins
  with a `loaded: 0` tick, so a bar visibly resets rather than appearing stuck.

### Download progress and CORS

Download progress runs on the normal `fetch` path by counting bytes off
`res.body`. `total` and `percent` require a readable `Content-Length` — and
cross-origin, that means the server must also list it in
`Access-Control-Expose-Headers`. Without it you still get `loaded` ticks, with
`lengthComputable: false`.

It is ignored for `responseType: "stream"` and `"response"`, which hand you the
undrained body — counting bytes there would consume the stream you asked to own.

### In React

`@tahanabavi/typefetch-react` reads progress straight off the mutation's state,
so no `useState` of your own:

```tsx
const upload = useMutation(api.media.upload, { trackProgress: 'upload' })

;<progress value={upload.progress?.upload?.percent ?? 0} max={100} />
```

`trackProgress` accepts `true` (both directions), `"upload"`, or `"download"`.
It is off by default because neither side is free: upload tracking moves the
request to XHR, download tracking re-streams the response body.

---

## Encryption Middleware

Field-level encryption is available through `encryptionMiddleware`, which ships
as a separate package so the core stays dependency-free:

```bash
npm install @tahanabavi/typefetch-encryption
```

> **Moved in v2.0.0.** This used to be exported from `@tahanabavi/typefetch`,
> which meant every consumer installed `crypto-js` and `node-forge` whether or
> not they encrypted anything.

It can:

- Encrypt selected request body fields
- Decrypt selected response fields
- Process deeply nested objects
- Process arrays
- Use different encryption methods per field
- Support custom encryption and decryption handlers

Supported methods:

```ts
type EncryptionMethod = 'AES' | 'DES' | 'RSA' | 'Base64' | 'Custom'
```

### Registering the Middleware

```ts
import { encryptionMiddleware } from '@tahanabavi/typefetch-encryption'

client.use(encryptionMiddleware, {
  keyProvider: async () => ({
    type: 'symmetric',
    key: 'my-secret-key',
  }),
})
```

### Endpoint Encryption Config

```ts
const contracts = {
  secure: {
    createSecret: {
      method: 'POST',
      path: '/secure',
      request: z.object({
        body: z.object({
          secret: z.string(),
          profile: z.object({
            pin: z.string(),
          }),
        }),
      }),
      response: z.object({
        id: z.string(),
        token: z.string(),
      }),
      encryption: {
        method: 'AES',
        request: {
          secret: true,
          profile: {
            pin: 'Base64',
          },
        },
        response: {
          token: true,
        },
      },
    },
  },
} as const
```

Usage:

```ts
await api.secure.createSecret({
  body: {
    secret: 'private-value',
    profile: {
      pin: '1234',
    },
  },
})
```

Before the request is sent:

- `secret` is encrypted with AES
- `profile.pin` is encoded with Base64

After the response is received:

- `token` is decrypted with AES

### Separate Request and Response Methods

```ts
encryption: {
  method: {
    request: "RSA",
    response: "AES",
  },
  request: {
    password: true,
  },
  response: {
    token: true,
  },
}
```

### Custom Encryption

```ts
client.use(encryptionMiddleware, {
  keyProvider: async () => ({
    type: 'symmetric',
    key: 'custom-key',
  }),
  customHandlers: {
    encrypt: async (value, key) => {
      return `encrypted:${value}`
    },
    decrypt: async (value, key) => {
      return value.replace('encrypted:', '')
    },
  },
})
```

Endpoint config:

```ts
encryption: {
  method: "Custom",
  request: {
    secret: true,
  },
  response: {
    token: true,
  },
}
```

### Fail-Closed Behavior

By default, encryption should fail closed.

That means if request encryption fails, the request is not sent as plaintext.

```ts
client.use(encryptionMiddleware, {
  keyProvider: async () => ({
    type: 'symmetric',
    key: 'secret',
  }),
  failClosed: true,
})
```

For debugging, you may disable fail-closed behavior:

```ts
client.use(encryptionMiddleware, {
  keyProvider: async () => ({
    type: 'symmetric',
    key: 'secret',
  }),
  failClosed: false,
})
```

Use `failClosed: false` carefully.

---

## Encryption Maps

Encryption maps describe which fields should be transformed.

```ts
encryption: {
  method: "AES",
  request: {
    password: true,
    profile: {
      ssn: true,
    },
    metadata: {
      publicValue: false,
    },
  },
}
```

Map values:

| Value      | Behavior                             |
| ---------- | ------------------------------------ |
| `true`     | Encrypt/decrypt using default method |
| `false`    | Skip field                           |
| `"AES"`    | Use AES for this field               |
| `"DES"`    | Use DES for this field               |
| `"RSA"`    | Use RSA for this field               |
| `"Base64"` | Use Base64 for this field            |
| `"Custom"` | Use custom handler                   |
| `{ ... }`  | Recursively process object           |
| `[ ... ]`  | Process array items                  |

Array example:

```ts
encryption: {
  method: "AES",
  request: {
    users: [
      {
        password: true,
      },
    ],
  },
}
```

This applies the first array map to every item unless an index-specific map exists.

---

## Endpoint-Level Headers

Headers can be defined on the endpoint.

```ts
const contracts = {
  user: {
    createUser: {
      method: 'POST',
      path: '/users',
      request: z.object({
        body: z.object({
          name: z.string(),
        }),
      }),
      response: z.object({
        id: z.string(),
        name: z.string(),
      }),
      headers: {
        'X-App': 'typefetch',
      },
    },
  },
} as const
```

Headers can also be generated from input:

```ts
headers: (input) => ({
  'X-Tenant': input.headers?.['X-Tenant'] ?? 'default',
})
```

Per-request headers can be passed through the structured request input:

```ts
await api.user.createUser({
  headers: {
    'X-Request-ID': 'req-123',
  },
  body: {
    name: 'Taha',
  },
})
```

---

## Custom Middleware

A middleware receives:

```ts
type Middleware = (
  ctx: MiddlewareContext,
  next: () => Promise<Response>,
  options?: unknown
) => Promise<Response>
```

Example:

```ts
client.use(async (ctx, next) => {
  const startedAt = Date.now()

  const response = await next()

  console.log(`${ctx.init.method} ${ctx.url} took ${Date.now() - startedAt}ms`)

  return response
})
```

With options:

```ts
const timingMiddleware = async (ctx, next, options) => {
  const response = await next()

  if (options?.debug) {
    console.log('Timing middleware enabled')
  }

  return response
}

client.use(timingMiddleware, {
  debug: true,
})
```

---

## Instrumentation & Runtime Overrides

Beyond middleware (which only sees the raw `Response`), TypeFetch exposes an
optional instrumentation layer that reports the **parsed** input and **parsed**
output of every request and can override a request at runtime. It's designed for
tooling — a devtools/inspector or a query layer — and is fully additive: with no
hook registered, request handling is unchanged.

### Endpoint metadata

Every generated method carries stable, read-only metadata:

```ts
const api = client.modules

api.user.getUser.endpointId // "user.getUser"
api.user.getUser.endpoint // the original contract def (schemas, method, path, ...)
```

### Lifecycle events

Register a hook with `client.instrument(...)`; it returns an unsubscribe
function.

```ts
const stop = client.instrument({
  on(event) {
    // event.type: "start" | "success" | "error" | "progress" | "stream"
    // start:    { requestId, endpointId, method, url, input, timestamp }
    // success:  { requestId, endpointId, data, durationMs, fromMock }
    // error:    { requestId, endpointId, status?, error, durationMs }
    // progress: { requestId, endpointId, phase, loaded, total?, percent?,
    //             lengthComputable, durationMs }
    // stream:   { requestId, endpointId, event, frames, id?, resumed?,
    //             unknown?, invalid?, durationMs }
    console.log(event.type, event.endpointId)
  },
})

stop() // detach later
```

`requestId` correlates a request's `start` with its `success`/`error`.

`progress` events are emitted **only** for requests that were given an
`onUploadProgress` / `onDownloadProgress` handler. Attaching instrumentation
never causes progress tracking on its own — opening devtools must not change
which transport a request uses or re-stream a body nobody asked to measure.

`stream` events are emitted for each frame of a streaming transport (SSE
today) as the consumer pulls it, correlated by the same `requestId`; the call's
`success` or `error` settles when the iterator ends, fails or is closed. Like
`progress`, frames are high-frequency observational data, not event-log rows:
`type-devtools-core` routes them onto the progress channel so a stream occupies
one timeline row whose summary updates in place.

### Runtime overrides

A hook can resolve a per-request `Override` to change what a single request does
**without mutating the contract**. The first hook to return an override wins.

```ts
client.instrument({
  resolveOverride(endpointId, input) {
    if (endpointId === 'user.getUser') {
      return { mock: { id: 'forced', name: 'Forced User' } }
    }
  },
})
```

```ts
type Override = {
  mock?: unknown | ((input: unknown) => unknown) // force mock, bypass network
  error?: { status?: number; code?: string; message?: string; body?: unknown } // simulate failure
  latencyMs?: number // inject latency
  request?: AnySchema // swap request schema at runtime
  response?: AnySchema // swap response schema at runtime
}
```

- `mock` bypasses the network regardless of mock mode and is still validated
  against the (possibly overridden) response schema.
- `error` throws a `RichError` and fires `onError`, like a real failing endpoint.
- `latencyMs` is awaited before the request resolves.
- `request` / `response` swap the validation schema for that request only, so you
  can test structural changes at runtime.

Fields are independent and compose. Full details in
[`docs/releases/v1.7.0.md`](./docs/releases/v1.7.0.md).

---

## Type Inference

TypeFetch infers endpoint input and output types automatically from the contract schemas - Zod, Valibot, ArkType, or any Standard Schema v1 validator.

```ts
const user = await api.user.getUser({
  path: {
    id: '123',
  },
})
```

`user` is inferred as:

```ts
{
  id: string
  name: string
}
```

Invalid input fails at compile time when possible and at runtime through `validate()`. Validation failures normalize to `RichError` with `kind: 'validation'`, `code: 'VALIDATION_ERROR'`, and `errors` grouped by the first issue-path segment.

---

Example:

```ts
// api/client.ts
import { ApiClient } from '@tahanabavi/typefetch'
import { contracts } from './contracts'

export const client = new ApiClient(
  {
    baseUrl: import.meta.env.VITE_API_URL,
    tokenProvider: async () => localStorage.getItem('token') ?? '',
  },
  contracts
)

client.init()

export const api = client.modules
```

---

## Testing

TypeFetch is designed to be easy to test with mocked `fetch`.

Example:

```ts
global.fetch = vi.fn()

;(fetch as any).mockResolvedValueOnce({
  ok: true,
  json: async () => ({
    id: '1',
    name: 'Taha',
  }),
})

const user = await api.user.getUser({
  path: {
    id: '1',
  },
})

expect(user.name).toBe('Taha')
```

Contract-driven API testing can also be run through the TypeFetch CLI
(`@tahanabavi/typewire-cli`).

```bash
npx typewire init
npx typewire test --mode schema
npx typewire test --mode mock
npx typewire test --mode live --base-url http://localhost:3000
```

Generated reports can be exported as Markdown, HTML, or JSON:

```bash
npx typewire test --mode full --format markdown,json,html --output ./typefetch-report/report
```

Recommended test coverage:

- Request validation
- Response validation
- Path parameter handling
- Query string generation
- JSON body serialization
- Header merging
- Auth token injection
- Token provider behavior
- Middleware execution order
- Retry behavior
- Timeout and abort behavior
- Mock mode
- Response wrappers
- Error normalization
- Encryption middleware
- Instrumentation events (start / success / error)
- Runtime overrides (mock / error / latency / schema swap)

---

## Backend (NestJS)

The official companion package [`@tahanabavi/typefetch-nestjs`](https://github.com/tahanabavi/typefetch-nestjs) lets you import the **same** `contracts` object on a NestJS backend to bind routes and validate request input and response output against each contract's `request`/`response` schemas (any Standard Schema; Zod remains the default). One contract, end-to-end type-and-runtime safety — the route can't drift from the client.

Compatible with TypeFetch `>= 1.6.0`.

### Installation

```bash
npm i @tahanabavi/typefetch-nestjs @tahanabavi/typefetch zod
```

Peer dependencies: `@nestjs/common`, `@nestjs/core`, `rxjs`, `reflect-metadata`, and `zod@^4`.

### Example

```ts
import { Controller } from '@nestjs/common'
import {
  TypeFetchEndpoint,
  ContractInput,
  InferRequest,
  InferResponse,
} from '@tahanabavi/typefetch-nestjs'
import { contracts } from './contracts'

@Controller()
export class UserController {
  @TypeFetchEndpoint(contracts.user.getUser) // GET /users/:id from the contract
  async getUser(
    @ContractInput() input: InferRequest<typeof contracts.user.getUser>
  ): Promise<InferResponse<typeof contracts.user.getUser>> {
    return { id: input.path.id, name: 'Taha' }
  }
}
```

### Core API

| Export                                                                            | Purpose                                                                                 |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `@TypeFetchEndpoint(contract)`                                                    | Binds the HTTP method and path from the contract and wires request/response validation. |
| `@UseContract(contract)`                                                          | Validation-only decorator for retrofitting existing `@Get`/`@Post` routes.              |
| `@ContractInput()`                                                                | Injects the full validated, typed input, shaped exactly like what the client passed.    |
| `@ContractPath()` / `@ContractQuery()` / `@ContractBody()` / `@ContractHeaders()` | Inject an individual validated input section.                                           |
| `InferRequest<T>` / `InferResponse<T>`                                            | Type helpers for a contract's input and output.                                         |
| `TypeFetchModule.forRoot({ ... })`                                                | Global options.                                                                         |
| `getContractEndpoint(ctx)`                                                        | Lets a guard read the contract, e.g. to honor its `auth` flag.                          |

Query and path strings are auto-coerced to the contract's declared types (numbers, booleans, dates, arrays), mirroring the client's `URLSearchParams` serialization. Validation failures return a `RichError`-compatible `400` (`{ message, code, errors }`), so the client's `RichError` surfaces field errors directly.

### Mirrored features

The backend mirrors TypeFetch's client capabilities:

- **OpenAPI 3.0 / Swagger** generation from your contracts (`setupContractSwagger`, `buildOpenApiDocument`).
- **Multipart / file-upload** validation for `bodyType: "form-data"` contracts.
- **Response envelope** matching the client's `setResponseWrapper` (`{ success, data }` / `{ success, message }`).
- **Field-level encryption** mirroring `encryptionMiddleware` — decrypts request fields before validation, encrypts response fields after — byte-compatible via `crypto-js`/`node-forge`.

Full documentation lives at [`@tahanabavi/typefetch-nestjs` on GitHub](https://github.com/tahanabavi/typefetch-nestjs) and on [npm](https://www.npmjs.com/package/@tahanabavi/typefetch-nestjs).

---

## Versioned Release Documentation

Starting with v1.6.0, detailed documentation for larger updates is stored separately under `docs/releases`.

The main README stays focused on quick usage and core concepts, while release files contain deeper implementation notes, migration details, CLI examples, test strategy, and full feature explanations.

Recommended structure:

```txt
docs/
  releases/
    v1.6.0.md
    v1.6.7.md
    v1.7.0.md
    v1.8.0.md
    v1.9.0.md
    v2.0.0.md
    v2.1.0.md
```

The v2.0.0 document carries the full migration table for pluggable transports and
the package split — read it before upgrading.

## Notes

- Always call `client.init()` before using `client.modules`.
- All request inputs are validated with the contract's Standard Schema.
- All successful responses are validated with the contract's Standard Schema.
- Zod is the documented default and remains the only peer dependency in v2.x.
- Structured request schemas are recommended for new APIs.
- Flat request schemas are still supported for backward compatibility.
- `GET` requests do not send a body.
- `form-data` endpoints should use `bodyType: "form-data"`.
- Auth tokens are only required for endpoints with `auth: true`.
- Mock data bypasses network calls but still validates responses.
- Every generated method exposes `endpointId` and `endpoint` metadata.
- Instrumentation is opt-in; with no hook registered, request handling is unchanged.
- Runtime overrides change a single request without mutating the contract.
- Use `npx typewire test --mode schema` for fast contract validation.
- Keep detailed release documentation in `docs/releases`.

---

## License

MIT
