<div align="center">

<img src="./docs/assets/typewire-banner.png" alt="TypeWire — Typed contracts. Any transport." width="100%" />

<br/>

**One Zod contract, validated end-to-end — across HTTP, WebSocket, and the server.**

[![typefetch](https://img.shields.io/npm/v/%40tahanabavi%2Ftypefetch?label=typefetch&color=3b82f6)](https://www.npmjs.com/package/@tahanabavi/typefetch)
[![typesocket](https://img.shields.io/npm/v/%40tahanabavi%2Ftypesocket?label=typesocket&color=8b5cf6)](https://www.npmjs.com/package/@tahanabavi/typesocket)
[![license](https://img.shields.io/badge/license-MIT-22d3ee)](./LICENSE)
[![pnpm](https://img.shields.io/badge/maintained%20with-pnpm-f69220?logo=pnpm&logoColor=white)](https://pnpm.io)
[![Zod](https://img.shields.io/badge/contracts-Zod%204-3e67b1?logo=zod&logoColor=white)](https://zod.dev)

[Packages](#packages) · [Quick start](#quick-start) · [Examples](#examples) · [Why TypeWire](#why-typewire) · [Architecture](#architecture) · [Development](#development) · [Roadmap](#roadmap)

</div>

---

## What is TypeWire?

**TypeWire** is a family of small, strongly-typed packages that all speak one
language: **contracts**. You describe an endpoint once with [Zod](https://zod.dev)
— method, path, request, response — and every package in the ecosystem consumes
that same object:

- the **client** validates on the way out,
- the **server** validates on the way in,
- a **query layer** caches it, and
- **devtools** inspect it.

The route can't drift from the client, the client can't drift from the types, and
the types can't drift from what's validated at runtime. Everything ships under the
`@tahanabavi/*` npm scope.

## Packages

| Package                                                      | Status     | What it does                                                                                                                                                               |
| ------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@tahanabavi/typefetch`](./packages/typefetch)              | 📦 `2.0.0` | Strongly-typed **contract client** with pluggable transports — middleware, retries, mock mode, typed errors, normalized error kinds. **Zero runtime dependencies.**        |
| [`@tahanabavi/typefetch-graphql`](./packages/graphql)        | 📦 `0.1.0` | **GraphQL** transport — selection sets generated from your Zod `response` schema, so they cannot drift.                                                                    |
| [`@tahanabavi/typefetch-grpc`](./packages/grpc)              | 📦 `0.1.0` | **gRPC** transport — Connect unary JSON by default, binary grpc-web behind a codec seam, no protobuf runtime.                                                              |
| [`@tahanabavi/typefetch-sse`](./packages/sse)                | 🚧 `0.1.0` | **SSE** transport — typed Server-Sent Events over `fetch`: a schema per event name, async iteration, resume by `Last-Event-ID`. **Zero runtime dependencies.**           |
| [`@tahanabavi/typefetch-encryption`](./packages/encryption)  | 📦 `0.1.0` | Field-level **encryption** middleware (AES · DES · RSA · Base64 · custom).                                                                                                 |
| [`@tahanabavi/typewire-cli`](./packages/cli)                 | 📦 `0.1.0` | The **`typewire` CLI** — project-detecting `init` wizard, contract test runner, endpoint listing, `snapshot` + `diff` breaking-change gate, one `typewire.config.ts` for every package. |
| [`@tahanabavi/typesocket`](./packages/typesocket)            | 📦 `2.2.0` | Contract-driven **Socket.IO / WebSocket** client — direction-tagged events, validated acks, middleware, queued emits, instrumentation.                                     |
| [`@tahanabavi/typewire-nestjs`](./packages/nestjs)           | 📦 `4.0.0` | **NestJS** backend — serve the same contracts over **every wire**: REST, gRPC (Connect JSON), GraphQL and typesocket gateways (was `typefetch-nestjs`).                    |
| [`@tahanabavi/typefetch-query-core`](./packages/query-core)  | 📦 `1.1.0` | Framework-agnostic **query engine** — cache, dedup, staleness, mutations, auto-invalidation.                                                                               |
| [`@tahanabavi/typefetch-react`](./packages/react)            | 📦 `1.1.0` | Thin **React** adapter — `useQuery` / `useMutation` / `TypeFetchProvider`.                                                                                                 |
| [`@tahanabavi/type-devtools-core`](./packages/devtools-core) | 📦 `1.2.0` | **Transport-agnostic** inspector bridge + query-cache mirror — one timeline for REST, GraphQL, gRPC **and** WS, plus a `QueryClient` view, with runtime overrides.         |
| [`@tahanabavi/type-devtools`](./packages/devtools)           | 📦 `1.1.0` | **React inspector panel** — timeline badged by wire, normalized failure kinds, live transfer bars, query cache, override editor, colored JSON tree. Renders any bridge.    |
| [`@tahanabavi/type-permission`](./packages/permission)       | 📦 `0.1.0` | **Framework-less** capability permissions — one shared bit map, evaluated identically on client and server; layered resolution, codecs, lock file, optional contract link. |
| [`@tahanabavi/typewire-sync`](./packages/sync)               | 🚧 `0.1.0` | **Cross-tab** mirror, lock and leader primitives — one browser, many tabs, over replaceable channel and lock adapters, with a `syncQueryClient` binding.                   |
| [`@tahanabavi/typewire-offline`](./packages/offline)         | 🚧 `0.1.0` | **Persisted cache + durable outbox** — the cache survives a reload, offline mutations replay in order with a stable `Idempotency-Key`, one leader tab drains. **Zero runtime dependencies.** |

📦 = the version on npm today; 🚧 = implemented here, awaiting its first publish.
Every package in the table is published or queued for publication, and the
workspace version never trails the registry version, which is what `pnpm verify`
and the site's registry check assert rather than claim.

> More packages are on the [roadmap](#roadmap), each specified before it is
> built.

## Quick start

**The fast path** — the CLI reads your project, asks what it needs, and wires it up:

```bash
npx typewire init
```

It detects your framework, language and package manager, offers only what
applies (no devtools panel in an Express app), then scaffolds the client,
contracts, query cache, provider and devtools bridge — with the right env
accessor and, for Next.js, the `"use client"` directives that make it build.

The rest of this section is what it generates, by hand.

**1. Define the contract once** — this file is imported by frontend _and_ backend:

```ts
// contracts.ts
import { z } from 'zod'

export const contracts = {
  user: {
    getUser: {
      method: 'GET',
      path: '/users/:id',
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: z.object({ id: z.string(), name: z.string() }),
    },
  },
} as const
```

**2. Consume it on the frontend** with `typefetch`:

```ts
import { ApiClient } from '@tahanabavi/typefetch'
import { contracts } from './contracts'

const client = new ApiClient({ baseUrl: 'https://api.example.com' }, contracts)
client.init()

const user = await client.modules.user.getUser({ path: { id: '123' } })
//    ^? { id: string; name: string } — input & output validated with Zod
```

**3. Implement it on the backend** with `typewire-nestjs` — same contract, no drift:

```ts
import { Controller } from '@nestjs/common'
import {
  TypeFetchEndpoint,
  ContractInput,
  InferRequest,
  InferResponse,
} from '@tahanabavi/typewire-nestjs'
import { contracts } from './contracts'

@Controller()
export class UserController {
  @TypeFetchEndpoint(contracts.user.getUser) // GET /users/:id — wired from the contract
  async getUser(
    @ContractInput() input: InferRequest<typeof contracts.user.getUser>
  ): Promise<InferResponse<typeof contracts.user.getUser>> {
    return { id: input.path.id, name: 'Taha' }
  }
}
```

**Realtime?** The same idea, over Socket.IO with `typesocket` — one contract,
each event tagged with the direction it travels, so the _same object_ drives the
client and the server:

```ts
import {
  createSocketClient,
  defineSocketContracts,
} from '@tahanabavi/typesocket'
import { z } from 'zod'

const wsContracts = defineSocketContracts({
  chat: {
    sendMessage: {
      direction: 'client->server',
      request: z.object({ text: z.string() }),
      ack: z.object({ id: z.string() }),
    },
    message: {
      direction: 'server->client',
      payload: z.object({ text: z.string(), user: z.string() }),
    },
  },
})

const socket = createSocketClient({ url: 'http://localhost:3001' }, wsContracts)

socket.modules.chat.message.on((m) => console.log(m.user, m.text)) // m is typed
const { id } = await socket.modules.chat.sendMessage({ text: 'hello' }) // ack validated
```

## Examples

Runnable demos live in [`examples/`](./examples) and build against the local
packages, so they can't drift from the source.

| Example                               | What it shows                                                                                                                                                                                                                       |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`basic`](./examples/basic)           | typesocket in four files — contract, server, client, run. Prints an annotated frame log and exits.                                                                                                                                  |
| [`transports`](./examples/transports) | One client, three wires — REST, GraphQL and gRPC on a single contract, against a real server that speaks all three. The GraphQL query is generated from the Zod schema, and all three failure shapes normalize to one `error.kind`. |
| [`chat`](./examples/chat)             | A real app: multi-room chat with presence, typing, history, and a live frame inspector built purely on `instrument()`.                                                                                                              |
| [`query`](./examples/query)           | The query layer end to end — `useQuery` / `useMutation` over HTTP **and** WebSocket, declared invalidation, and the devtools panel showing both transports in one timeline.                                                         |
| [`sync`](./examples/sync)             | Cross-tab sync on one `QueryClient` — mirrored cache values, single-flight reads, an exclusive write lock and a leader tab, across real browser tabs with a headless harness that asserts each one.                           |

```bash
pnpm --filter @typewire-examples/basic start
pnpm --filter @typewire-examples/transports start  # headless, asserts and exits
pnpm --filter @typewire-examples/chat dev
pnpm --filter @typewire-examples/query dev     # React app + devtools panel
pnpm --filter @typewire-examples/query start   # headless, asserts and exits
pnpm --filter @typewire-examples/sync dev      # React app — open two tabs
pnpm --filter @typewire-examples/sync start    # headless, asserts and exits
```

Each command builds the example's workspace dependencies first, so a fresh
clone needs nothing but `pnpm install`.

## Why TypeWire?

- **One source of truth.** The contract is a plain object. Client, server, cache,
  and devtools all read the _same_ one — nothing to keep in sync.
- **Runtime-validated, not just typed.** Every request and response is checked
  with Zod, so a wrong shape fails loudly instead of corrupting state silently.
- **Transport-agnostic devtools.** REST, GraphQL, gRPC and WebSocket traffic land
  in one live timeline, each row badged by the wire it used and each failure
  named by the same taxonomy, with runtime overrides to force a mock, an error,
  latency, or a swapped schema — without touching the contract.
- **Framework-agnostic core.** The query engine is pure logic behind a
  `subscribe`/`getSnapshot` contract — React today; Vue, Angular, and Svelte by
  design.
- **Zero-cost when unused.** Instrumentation, overrides, and every advanced
  feature are additive — the base clients behave exactly as before without them.

## Architecture

```mermaid
flowchart TD
  C["Zod contract · single source of truth"]
  C --> F["typefetch · contract client"]
  C --> S["typesocket · WS client"]
  C --> N["typewire-nestjs · server<br/>http · grpc · graphql · ws"]
  C --> L["typewire-cli<br/>init · list · test · snapshot · diff"]
  G["typefetch-grpc"] ==> F
  H["typefetch-graphql"] ==> F
  F --> Q["query-core → react<br/>cache · mutations · invalidation"]
  F --> D["type-devtools<br/>one timeline, any transport"]
  S --> D
  P["type-permission<br/>one bit map, both ends"] -.-> F
  P -.-> S
  P -.-> N
```

The thick edges are **transports**: `http` ships inside typefetch, while gRPC
and GraphQL are separate installs that merge into an open `TransportRegistry`.
A transport's contract fields only typecheck once its package is a dependency,
registration is explicit at the setup site, and unused transports tree-shake
out — which is how the core stays at **zero runtime dependencies**.

The dotted edges are the **optional** contract link: an endpoint may carry a
`permission` requirement that the server guard enforces and the client pre-checks
— the _same_ bit map, evaluated on both ends, never drifting.

Every one of these keys on the same `"module.member"` id, which is why adding a
transport needed no change to query-core, devtools or the React adapter.

Three design laws keep the ecosystem coherent: the **contract stays untouched**,
the **daily API stays tiny**, and **features compose as independent modules**.
Full details in [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

## Development

A [pnpm workspaces](https://pnpm.io/workspaces) monorepo; releases are managed with
[Changesets](https://github.com/changesets/changesets) and each package versions
and publishes independently.

```bash
pnpm install        # install every workspace package
pnpm -r build       # build all (topological order)
pnpm -r test        # run all test suites
pnpm -r typecheck   # typecheck everything
pnpm changeset      # record a change for the next release
```

Cross-package dependencies use the `workspace:*` protocol locally and are rewritten
to real semver ranges at publish — installing any package from npm pulls only that
package.

### Release & CI rules

A change to one package can't silently break another:

1. **Breakage alert.** On every PR, [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)
   runs `pnpm -r build → typecheck → test` in **topological order**. Because
   dependents typecheck against their dependency's freshly built types, a breaking
   change in (say) `query-core` fails the `react` build — the check goes red.
2. **No broken publish.** [`.github/workflows/release.yml`](./.github/workflows/release.yml)
   re-runs the same gate before `changeset publish`, and Changesets bumps every
   internal dependent so npm consumers always resolve compatible versions.

Every PR that changes a package's source must include a changeset.

## Roadmap

- [x] Monorepo + shared tooling (pnpm · Changesets · CI gates)
- [x] `typefetch` runtime instrumentation & overrides (the devtools seam)
- [x] `typefetch-query-core` + `typefetch-react` — the React-Query-like layer
- [x] `type-devtools-core` + `type-devtools` — the cross-transport inspector
- [x] `type-permission` — framework-less capability permissions + optional contract link (NestJS guard)
- [x] **Pluggable transports** — the open `TransportRegistry`, `typefetch-grpc`, `typefetch-graphql`, and a core at zero dependencies
- [x] **`typewire-cli`** — `typewire.config.ts`, the project-detecting `init` wizard, multi-API `projects`
- [x] **`typewire-nestjs` beyond HTTP** — gRPC (Connect JSON), GraphQL, and `typesocket` WS gateways, all from the same contract file
- [x] **query-core seams** — `gate` · `sources` · `updatedAt` · `reason`: four additive hooks, no behaviour change, that unblock the two packages below. [`docs/SYNC.md`](./docs/SYNC.md) §9
- [x] **`typewire-sync`** — cross-tab coordination: mirrored cache writes, cross-tab single-flight, and one leader tab owning the socket. [`docs/SYNC.md`](./docs/SYNC.md) · [release notes](./packages/sync/docs/releases/v0.1.0.md)
- [x] **Standard Schema** — accept any Standard Schema validator (Zod 4, Valibot, ArkType, Effect) wherever a contract takes a schema, with zod still the default. S1–S4 shipped in the 2.1.0 family; S5 (the `/zod` subpath and optional peer) rides typefetch v3. Design in [`docs/SCHEMA.md`](./docs/SCHEMA.md)
- [x] **`typefetch-sse`** — typed Server-Sent Events and HTTP streaming: a schema per event name, `AsyncIterable` responses, resume by `Last-Event-ID`. [`docs/SSE.md`](./docs/SSE.md) · [release notes](./packages/sse/docs/releases/v0.1.0.md)
- [x] **`typewire-offline`** — a persisted cache and a durable mutation outbox that survives a reload and replays in order on reconnect. [`docs/OFFLINE.md`](./docs/OFFLINE.md) · [release notes](./packages/offline/docs/releases/v0.1.0.md)
- [x] `typewire snapshot` + `diff` — breaking-change detection against a committed API-surface lockfile. [release notes](./packages/cli/docs/releases/v0.3.0.md)
- [ ] `typewire lint` · `doctor` · `explain` · `mock` · `generate openapi`
- [ ] **`typewire generate mcp`** — the same contracts as an MCP tool server, so an agent calls the validated endpoint instead of a hand-written wrapper. Design in [`docs/MCP.md`](./docs/MCP.md)
- [ ] `type-permission` client pre-flight middleware + Vue/React binding recipes
- [ ] `typewire-vue` / `typewire-angular` query adapters
- [ ] Connect conformance runner in CI — see [`docs/ROADMAP.md`](./docs/ROADMAP.md) for why it is still open

Full sequencing in [`docs/ROADMAP.md`](./docs/ROADMAP.md); the CLI's design in
[`docs/CLI.md`](./docs/CLI.md). Every planned package is specified before it is
built — [`SYNC.md`](./docs/SYNC.md) · [`SCHEMA.md`](./docs/SCHEMA.md) ·
[`SSE.md`](./docs/SSE.md) · [`OFFLINE.md`](./docs/OFFLINE.md) ·
[`MCP.md`](./docs/MCP.md).

## Installing from GitHub Packages

Every package is published to **npm** — the default source, no setup required:

```bash
pnpm add @tahanabavi/typefetch
```

The same versions are also mirrored to
[**GitHub Packages**](https://github.com/TahaNabavi/typewire/packages). GitHub's
npm registry requires authentication _even for public packages_, so to install
from it you need a [personal access token](https://github.com/settings/tokens)
with the `read:packages` scope and an `.npmrc` that routes the `@tahanabavi`
scope to GitHub:

```ini
# .npmrc
@tahanabavi:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Then export the token and install as usual:

```bash
export GITHUB_TOKEN=<your PAT with read:packages>
pnpm add @tahanabavi/typefetch
```

> For most users, plain `pnpm add @tahanabavi/*` from npm is the easiest path —
> GitHub Packages is here for teams that prefer to consume everything through
> GitHub.

## License

[MIT](./LICENSE) © Taha Nabavi
