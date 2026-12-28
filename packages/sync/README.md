# @tahanabavi/typewire-sync

![typewire-sync — mirror, lock and leader across browser tabs, keyed on module.member ids](./docs/assets/sync-banner.png)

[![npm](https://img.shields.io/npm/v/%40tahanabavi%2Ftypewire-sync?color=8b5cf6)](https://www.npmjs.com/package/@tahanabavi/typewire-sync)
[![license](https://img.shields.io/badge/license-MIT-22d3ee)](./LICENSE)

**Mirror, lock and leader primitives for browser tabs.** One tab's query result
becomes every tab's result, one tab performs a write while the rest wait or
adopt, one tab leads a shared connection or poll — all keyed on the family's
`"module.member"` ids, over replaceable channel and lock adapters.

Zero runtime dependencies. `@tahanabavi/typefetch-query-core` is an **optional
peer** and is imported only through the separate
`@tahanabavi/typewire-sync/query` entry. The root entry is useful on its own.

```bash
npm install @tahanabavi/typewire-sync
```

---

## Table of contents

- [Install](#install)
- [Quick start](#quick-start)
- [Why three primitives](#why-three-primitives)
- [Policies](#policies)
- [Primitives](#primitives)
- [Adapters](#adapters)
- [Failure modes](#failure-modes)
- [API reference](#api-reference)
- [Examples & release notes](#examples--release-notes)
- [License](#license)

---

## Install

```bash
# primitives only — zero runtime dependencies
npm install @tahanabavi/typewire-sync

# with the query-core binding
npm install @tahanabavi/typewire-sync @tahanabavi/typefetch-query-core
```

`@tahanabavi/typefetch-query-core` (`^1.2.0`) is an optional peer: apps that only
import the root entry never resolve it.

---

## Quick start

**Tier 1 — one line.** Attach sync to a query client you already built:

```ts
import { syncQueryClient } from '@tahanabavi/typewire-sync/query'

const sync = syncQueryClient(queryClient)
```

Reads now mirror across tabs by default; `auth.*` degrades to `hint`
automatically. `sync.close()` detaches and restores the previous gate.

**Tier 2 — declare policy at the setup site,** beside `relations`. Contracts stay
untouched:

```ts
const sync = syncQueryClient(queryClient, {
  name: 'acme-app', // channel / leader namespace
  app: pkg.version, // mismatched tabs drop each other's messages
  exclude: ['draft.*'], // per-tab by design; never crosses
  policy: {
    'cart.checkout': 'exclusive', // one tab writes; the rest get a locked error
    'report.export': 'single-flight', // one request per key across all tabs
    'auth.*': 'hint', // keep session values out of the channel
  },
  maxPayloadBytes: 64 * 1024,
  takeoverAfter: 5_000,
  // channel: myChannelAdapter, // both seams are injectable
  // locks: myLockAdapter,
})

sync.close()
```

**Tier 3 — the primitives, with no query engine imported:**

```ts
import { createTabSync } from '@tahanabavi/typewire-sync'

const tabs = createTabSync({ name: 'acme-app' })

await tabs.lock('checkout', async () => {
  /* exactly one tab is ever in here */
})

const ran = await tabs.lock('checkout', fn, { ifAvailable: true }) // null if busy

tabs.emit('cart:changed', { id: 4 })
const off = tabs.on('cart:changed', (payload) => {
  /* runs in every other tab */
})

tabs.leader.whenLeader(() => startPolling()) // runs in one tab
tabs.leader.subscribe((isLeader) => setBadge(isLeader))
tabs.leader.isLeader()

tabs.reliable // false means exclusivity is advisory here
tabs.close()
```

`whenLeader` is the SharedWorker pattern without a SharedWorker: a Web Lock held
for the tab's lifetime elects one tab, failover happens the moment the holder
closes, and there is no heartbeat to tune.

---

## Why three primitives

"Sync my tabs" is usually three different problems:

| Problem           | What happens without sync                  | Primitive that solves it             |
| ----------------- | ------------------------------------------ | ------------------------------------ |
| Duplicate reads   | Four tabs issue the same request           | **lock** (`single-flight`)           |
| Stale reads       | Tab A mutates; Tab B keeps rendering stale | **mirror** / `hint` messages         |
| Duplicate writes  | Two tabs run `cart.checkout` at once       | **lock** (`exclusive` / `queue` / `adopt`) |
| Multiplied client | Every tab opens its own socket or poll     | **leader** (`whenLeader`)            |

Broadcasting cache state alone solves only the middle row. This package keeps
the three separate so you can use any one without the others.

Everything keys on the id the rest of the family already uses: `endpointId` in
typefetch, `eventId` in typesocket, and the `"module.member"` string both speak.
For per-input state the query binding forwards query-core's own
`endpointId|hash(input)` cache key — the package never invents a key format.

Non-goals: not a sync engine (no CRDTs, no merge semantics, no server), not
persistence (a reload empties everything), and not cross-origin or cross-device.

---

## Policies

Policies are per endpoint id, declared at the setup site. Resolution order is
exact id, then `"module.*"`, then `"*"` — most specific wins, the same order
`type-permission` uses. Exclusions are folded in as `local`.

Defaults, when nothing in the map matches:

| Endpoint kind                   | Default policy |
| ------------------------------- | -------------- |
| Query (`kind: "query"`)         | `mirror`       |
| Mutation (`kind: "mutation"`)   | `local`        |
| Anything starting with `auth.`  | `hint`         |

An explicit entry always beats the defaults, so `policy: { 'auth.me': 'local' }`
is honoured.

| Policy          | Reads                                                       | Writes                                                       | Loser gets                                             |
| --------------- | ----------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| `mirror`        | value broadcast and adopted if newer; no second request     | untouched                                                    | the value, with no request                             |
| `hint`          | only "this key changed" crosses; a displayed query refetches | untouched                                                    | invalidation, refetch under its own credentials        |
| `single-flight` | one request per key across tabs                             | untouched                                                    | the holder's result (or its error)                     |
| `exclusive`     | untouched                                                   | one tab may run it                                           | `{ kind: "aborted", locked: true, holder }` immediately |
| `queue`         | untouched                                                   | one at a time, in FIFO order                                 | its turn after the holder settles                      |
| `adopt`         | untouched                                                   | one tab runs, everyone else resolves with its result         | the same value the runner got                          |
| `local`         | never crosses                                               | never crosses                                                | nothing — per-tab by design                            |

**Time, not arrival order.** A `data` message is adopted only when its origin
timestamp `at` (ties broken by `seq`, then `tab`) is newer than the receiver's
`dataUpdatedAt` for that key. A throttled tab flushing a queued message cannot
overwrite a newer local write. Adopted values write through query-core's
`setQueryData(..., { updatedAt: at })`, so the origin timestamp survives.

**Garbage collection is not a removal.** Only `removed` events with
`reason: "explicit"` broadcast a `remove`; a `gcTime` eviction stays local.

**Payloads have a budget.** `maxPayloadBytes` defaults to 64 KB, measured before
posting. Over budget, `data` degrades to `hint`; a hint-only endpoint never
sends its value at all. On the receiving side a `hint` invalidates the local
query — an observed query refetches, an unmounted one is merely marked stale.

**Protocol and app versions are dropped, never negotiated.** Two tabs on
different builds (`p` mismatch, or different `app`) ignore each other's
messages.

**Exclusive fails closed.** When the lock adapter reports `reliable: false`, a
write policy (`exclusive`, `queue`, `adopt`) rejects with
`{ kind: "unavailable" }` rather than running unprotected. `single-flight`
degrades to a plain local fetch instead, because a duplicate read is a cost, not
a correctness bug.

---

## Primitives

`createTabSync(options?)` returns a `TabSync`:

| Member                          | Behaviour                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `tabs.tabId`                    | Per-tab id minted once (`tab_7f3a9c`); override with `options.tab` for deterministic tests  |
| `tabs.name`                     | Consumer namespace; defaults to `'typewire-sync'`                                            |
| `tabs.reliable`                 | Whether the active lock adapter can guarantee mutual exclusion                              |
| `tabs.lock(name, fn, opts?)`    | Run `fn` while holding `name`; `ifAvailable: true` resolves `null` when busy                 |
| `tabs.emit(topic, payload?)`    | Broadcast a user topic to every other tab                                                   |
| `tabs.on(topic, handler)`       | Receive topics from other tabs as `(payload, meta)`; returns an unsubscribe                  |
| `tabs.leader.whenLeader(fn)`    | Run `fn` once when this tab becomes leader (immediately if already leader); returns cancel   |
| `tabs.leader.subscribe(listener)` | Called with `true`/`false` on leader transitions; returns an unsubscribe                   |
| `tabs.leader.isLeader()`        | Current state                                                                               |
| `tabs.instrument(hook)`         | Observe messages, gate decisions and leader transitions; returns an unsubscribe              |
| `tabs.close()`                  | Release the leader lock, close the channel, stop listening                                  |

Leader election is implemented by holding the lock `${name}/leader` for the
tab's lifetime. Closing the tab releases it automatically, so the next waiter is
promoted with no timeout. Under an unreliable adapter `whenLeader` still fires —
in the worst case in two tabs — so exactly-once work should check
`tabs.reliable`, while wasteful-when-doubled work (a poll) can proceed.

User topics are delivered with a `SyncEnvelopeMeta`:
`{ tab, at, seq, app? }`.

## Instrumentation

Both `createTabSync` and `syncQueryClient` expose the same `instrument({ on })`
seam as typefetch and typesocket — zero cost when nobody is subscribed, and no
dependency on devtools:

```ts
const off = sync.instrument({
  on: (event) => {
    // 'message' | 'leader' | 'gate'
    console.log(event.type, event.tab, event.ts)
  },
})
off()
```

| Event     | Carries                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------ |
| `message` | `direction` (`out` / `in`) and the full `SyncMessage` (mirror, hint, invalidate, lock, leader…)   |
| `leader`  | `name` and the local `leader` boolean on every transition                                        |
| `gate`    | `kind`, `endpointId`, `key?`, `policy`, `outcome` (`ran` / `adopted` / `locked` / `unavailable` / `timeout`), `from?`, `holder?` |

This is what feeds the DevTools timeline: `connectSync(sync, bridge)` from
`@tahanabavi/type-devtools-core` maps these events to `source: "sync"` rows with
the tab id and action tags (`outbound`, `mirror`, `locked`, `from:tab_a`, …).

---

## Adapters

The package owns no browser API directly. Two seams keep it testable in Node:

```ts
export interface ChannelAdapter {
  post(message: SyncMessage): void
  subscribe(handler: (message: SyncMessage) => void): () => void
  close(): void
  readonly kind?: 'broadcast' | 'storage' | 'memory' | 'noop'
}

export interface LockAdapter {
  acquire(name: string, opts?: { mode?: 'exclusive' | 'shared'; signal?: AbortSignal; ifAvailable?: boolean }): Promise<LockHandle | null>
  readonly reliable: boolean
  readonly kind?: 'web-locks' | 'lease' | 'memory' | 'noop'
}
```

**Channel adapters**

| Factory                                         | Uses                                   | Notes                                                              |
| ----------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| `createBroadcastChannel({ name?, channelName? })` | `BroadcastChannel`                     | Structured clone keeps `Date`, `Map`, `Set`; same-origin only      |
| `createStorageChannel(options?)`                | `storage` event on `localStorage`      | JSON only; optional `serialize` / `deserialize` escape hatch       |
| `createNoopChannel()`                           | nothing                                | SSR / Node fallback; every operation resolves                     |
| `createMemoryChannel()`                         | in-process hub                         | `connect()` per simulated tab; `getMessages()` / `clearMessages()` |

**Lock adapters**

| Factory                                | Uses              | `reliable` | Notes                                                         |
| -------------------------------------- | ----------------- | ---------- | ------------------------------------------------------------- |
| `createWebLocks()`                     | `navigator.locks` | `true`     | Auto-released when the tab dies; supports shared/exclusive    |
| `createLeaseLocks(channel, options?)`  | channel heartbeats | `false`    | Fallback when Web Locks is absent; write policies fail closed |
| `createMemoryLocks()`                  | one registry      | `true`     | FIFO per lock name; the deterministic test harness            |
| `createNoopLocks()`                    | nothing           | `false`    | Always grants; the SSR fallback                               |

Without explicit adapters, `createTabSync` picks the default channel
(`BroadcastChannel`, then `storage`, then no-op) and the default lock adapter
(Web Locks, else a lease over that channel, else no-op). On the server there is
no `window`, the channel is a no-op, and every primitive resolves as if this tab
were alone.

**Testing N tabs in one process.** `createMemoryChannel()` returns a hub whose
`connect()` gives each simulated tab its own endpoint; `createMemoryLocks()`
returns one shared lock registry. Posting on one endpoint synchronously delivers
to every other endpoint, matching `BroadcastChannel`'s no-self-delivery rule:

```ts
const hub = createMemoryChannel()
const locks = createMemoryLocks()
const tabA = syncQueryClient(clientA, { channel: hub.connect(), locks, tab: 'tab_a' })
const tabB = syncQueryClient(clientB, { channel: hub.connect(), locks, tab: 'tab_b' })
```

---

## Failure modes

| Mode                                | Behaviour                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------- |
| Holder tab closed mid-flight        | Web Locks auto-releases; the next waiter fetches                          |
| Holder tab alive but wedged         | `takeoverAfter` (default 5 s) elapses; the waiter does the work itself    |
| Background tab throttled            | Timers slow, locks do not; leadership is unaffected                       |
| `BroadcastChannel` absent           | `storage` fallback; `exclusive` fails closed without Web Locks            |
| Message arrives out of order        | Rejected by `(at, seq, tab)` rule 1, not applied                          |
| Payload over budget                 | Degrades to `hint`; one refetch in tabs that display it                   |
| Two tabs on different app versions  | `p` / `app` mismatch — dropped, never adopted                             |
| Private window / partitioned storage| A separate channel namespace — the browser's boundary, not ours          |
| Holder fetch rejects                | Error serialized on `result`; waiters reject with it instead of refetching |
| SSR / Node, no browser APIs         | No-op channel and locks; everything resolves, local policies stay local   |

---

## API reference

**Root — `@tahanabavi/typewire-sync`**

| Export                                                         | Kind      | Purpose                                                               |
| -------------------------------------------------------------- | --------- | --------------------------------------------------------------------- |
| `createTabSync(options?)`                                      | function  | Tier 3 primitives (`lock`, `emit`/`on`, `leader`, `close`)            |
| `createMemoryChannel()` / `createMemoryLocks()`                | function  | Deterministic multi-tab test harness                                  |
| `createBroadcastChannel` / `createStorageChannel`              | function  | Browser channel adapters                                              |
| `createNoopChannel`                                            | function  | SSR channel fallback                                                  |
| `createWebLocks` / `createLeaseLocks` / `createNoopLocks`      | function  | Lock adapters                                                         |
| `PROTOCOL_VERSION` / `isSyncMessage`                           | const/fn  | Wire protocol version and structural guard                            |
| `resolvePolicy` / `effectivePolicy` / `matchesId` / `isExcluded` | function | Policy resolution (`exact` → `"module.*"` → `"*"`) and exclusions    |
| `getTabId` / `mintTabId`                                       | function  | Per-tab identity                                                      |
| `createLockedError` / `createUnavailableError`                 | function  | The two `SyncError` builders                                          |
| `TabSync`, `Leader`, `ChannelAdapter`, `LockAdapter`, `PolicyMap`, `SyncPolicy`, `SyncMessage`, `SyncBody`, `SyncEnvelope`, `SyncLockedError`, `SyncUnavailableError`, `SyncInstrumentationHook`, `TabSyncEvent`, `SyncGateOutcome`, `*Options` | types | Types for the seams and results |

**Query binding — `@tahanabavi/typewire-sync/query`**

| Export                                                | Kind     | Purpose                                                               |
| ----------------------------------------------------- | -------- | --------------------------------------------------------------------- |
| `syncQueryClient(queryClient, options?)`              | function | Attach mirror / single-flight / write policies through query-core's `gate` seam |
| `SyncQueryOptions`                                    | type     | `name`, `app`, `exclude`, `policy`, `maxPayloadBytes`, `takeoverAfter`, `channel`, `locks`, `tab` |
| `QuerySync`                                           | type     | `{ close(), tabs, reliable, instrument(hook) }`                       |

`SyncQueryOptions` defaults: `name` `'typewire-sync'`, `maxPayloadBytes` 64 KB,
`takeoverAfter` 5000 ms. `close()` restores the previous gate only if the sync
gate is still the installed one, so layers detach in stack order.

---

## Examples & release notes

|                                                              |                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- |
| [`docs/releases/v0.1.0.md`](./docs/releases/v0.1.0.md)       | First release: primitives, query binding and adapters    |
| [`docs/SYNC.md`](../../docs/SYNC.md)                         | Design note, algorithms and the §13 test matrix          |
| [`examples/sync`](../../examples/sync)                       | Runnable two-tab demo and self-asserting headless harness |

---

## License

[MIT](./LICENSE) © Taha Nabavi
