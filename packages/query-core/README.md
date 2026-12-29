# @tahanabavi/typefetch-query-core

![typefetch-query-core — framework-agnostic query engine: cache, dedup, staleness, mutations, auto-invalidation](./docs/assets/type-query-core-banner.png)

A framework-agnostic **query engine** for TypeWire contracts — cache, dedup,
staleness, mutations, and **declared invalidation** — over HTTP **and**
WebSocket alike, because it needs nothing but a callable endpoint carrying a
stable id.

It imports no framework and no transport. Pair it with an adapter
([`@tahanabavi/typefetch-react`](../react)) for hooks, or drive it directly
through its `Observable` contract (`subscribe` / `getSnapshot`) — the same seam a
Vue or Angular adapter would bind.

```bash
pnpm add @tahanabavi/typefetch-query-core
```

## Setup

The client is the whole setup surface. Declare invalidation **once**, here — no
call site downstream ever names a cache key:

```ts
import { QueryClient } from '@tahanabavi/typefetch-query-core'
import { api } from './api' // a typefetch ApiClient

const client = new QueryClient({
  relations: { 'user.updateUser': ['user.getUser'] },
})
```

`relations` reads `"<mutation id>": ["<query id>", …]`. The id is the contract's
own stable `endpointId` (typesocket calls it `eventId`) — the engine resolves
either, which is exactly why the same client drives both transports.

### Cross-tab seams

Two more options exist for adapters that mirror the cache across tabs or replay
it offline. Both are additive — leave them off and the engine runs exactly as
above.

```ts
import { collectSources } from '@tahanabavi/typefetch-query-core'

const client = new QueryClient({
  // Wrap every fetch and mutation. Run the request, or resolve without it to
  // hand back a value another tab already broadcast.
  gate: (ctx, run) => run(),
  // Turn an endpoint id back into its endpoint, so an inbound mirror can write
  // through the typed `setQueryData` — even for an endpoint this tab has yet to
  // mount. `collectSources` builds the map from a client's `.modules` tree.
  sources: collectSources(api.modules),
})
```

`setQueryData` takes a matching `{ updatedAt }` so a mirrored value keeps the
origin's timestamp rather than looking freshly fetched. Each of these is a hook
a sync or offline adapter attaches to; none is needed to use the engine on its
own.

An adapter can also attach **after** the client exists, which is what
`syncQueryClient(client)` does:

```ts
const previousGate = client.setGate((ctx, run) => run())
client.getGate() // the installed gate, if any

const previousSources = client.setSources({ 'user.getUser': getUser })
client.getSources() // the installed resolver, if any

client.setGate(previousGate) // restore the prior layer on detach
client.setSources(previousSources)
```

`setGate` reaches every query already in the cache (and future ones) and is read
at call time by mutations already created, so installing later cannot miss an
in-flight observer. `resolveSource(id)` first asks the configured resolver, then
falls back to the endpoint the cache last saw for that id — so a mounted
endpoint resolves even when no `sources` map was configured.

## Reading

```ts
// Imperative: fetch (dedups an in-flight request for the same key), or read the
// cache without triggering one.
await client.prefetchQuery(api.modules.user.getUser, { path: { id: '1' } })
const user = client.getQueryData(api.modules.user.getUser, {
  path: { id: '1' },
})

// Reactive: an observer is what an adapter wraps — subscribe + getSnapshot.
const observer = client.watchQuery(api.modules.user.getUser, {
  path: { id: '1' },
})
const unsubscribe = observer.subscribe(() => render(observer.getSnapshot()))
```

Two arguments — endpoint and input — no query key, no query function.

## Writing

A mutation runs the write and then triggers whatever the client declared for it:

```ts
const rename = client.watchMutation(api.modules.user.updateUser)
await rename.mutateAsync({ path: { id: '1' }, body: { name: 'Ada' } })
// "user.getUser" is invalidated automatically; any watching query refetches.
```

Because the engine only calls `endpoint(input)` and reads its id, the same
`watchMutation` drives a typesocket acked event without changing anything:

```ts
const send = client.watchMutation(socket.modules.chat.sendMessage)
```

## What's in it

- **Cache & dedup** — one entry per endpoint + input; concurrent fetchers for the
  same key share a single request.
- **Staleness** — `staleTime` / `gcTime`; a stale entry refetches on the next
  observe, an unused one is garbage-collected.
- **Mutations & declared invalidation** — the `relations` map (static or a
  function of `{ variables, data }`), plus per-call `invalidates` — never a
  hand-written key.
- **Retry** — configurable `retry` / `retryDelay` on queries and mutations, with a
  `CancelledError` for aborted in-flight work.
- **`Observable` contract** — every observer, and the cache itself, expose
  `subscribe` / `getSnapshot`, so `useSyncExternalStore` (or any framework's
  equivalent) binds without a shim.
- **Filters** — `invalidateQueries` / `refetchQueries` / `cancelQueries` /
  `removeQueries` take `{ endpointId, input, predicate }`.
- **A cache event bus** — `client.subscribe(event => …)` powers devtools,
  persistence, and logging without wrapping the engine.
- **Cross-tab seams** — a `gate` wraps every fetch and mutation (installable via
  `setGate`), `sources` resolves an id back to its endpoint (with a
  last-seen-cache fallback and `setSources`), and the `removed` event carries a
  `reason` (`"gc"` vs `"explicit"`). The hooks a sync or offline adapter needs,
  all zero-cost when unused.

## Streams

**A stream is not a query.** Query-core caches one value per endpoint + input;
an SSE endpoint's answer is an open connection and a sequence of frames. Caching
the stream object would cache a live handle, and folding frames into a cached
"accumulated value" would make the cache own application state (a chat
transcript, a job log) whose update rules belong to the app.

So streams are **out of scope** for query-core: call
[`sseStream()`](../sse) directly and keep the accumulated result in your own
state, keyed however your UI needs it. You still get query-core for every
request/response endpoint around it — invalidating the history query after a
stream's `done` frame is an ordinary `invalidateQueries` call. A `reduce`-style
helper is deferred until a real example justifies its API.

## Adapters

- [`@tahanabavi/typefetch-react`](../react) — `useQuery` / `useMutation` /
  `TypeFetchProvider`.
- [`@tahanabavi/type-devtools-core`](../devtools-core) — `connectQueryClient`
  mirrors the cache into an inspector panel.

Vue and Angular adapters are the same `Observable` contract — by design.

## License

[MIT](../../LICENSE) © Taha Nabavi
