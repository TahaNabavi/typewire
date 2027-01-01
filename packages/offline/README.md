# @tahanabavi/typewire-offline

![typewire-offline — a persisted query cache and a durable mutation outbox that survives reloads and replays in order](./docs/assets/offline-banner.png)

[![npm](https://img.shields.io/npm/v/%40tahanabavi%2Ftypewire-offline?color=8b5cf6)](https://www.npmjs.com/package/@tahanabavi/typewire-offline)
[![license](https://img.shields.io/badge/license-MIT-22d3ee)](./LICENSE)

**A persisted query cache and a durable mutation outbox for TypeWire.** A reload
stops flashing empty, and a write made offline survives a hard close and replays
in order. The guarantee is **at-least-once delivery, ordered within a queue,
with a stable `Idempotency-Key` per entry — never at-most-once, never silently
dropped, never merged.** That means a mutation can reach the server twice after
a crash between send and acknowledgement, and **a server that ignores the
`Idempotency-Key` will process duplicates**; wire the key onto the wire in your
transport, or make the endpoint idempotent. Nothing is hidden or retried into
oblivion: an entry that runs out of attempts becomes `dead` and calls `onDead`.

Zero runtime dependencies. `@tahanabavi/typefetch-query-core` (`^1.2.0`) is a
peer. `@tahanabavi/typewire-sync` (`^0.1.0`) is an **optional peer**, consumed
structurally only through the `tabs` option; without it the outbox still works
under the single-tab caveat documented below.

```bash
npm install @tahanabavi/typewire-offline
```

---

## Table of contents

- [Install](#install)
- [Quick start](#quick-start)
- [Guarantee](#guarantee)
- [Persistence](#persistence)
- [Outbox](#outbox)
- [Exactly one tab drains](#exactly-one-tab-drains)
- [Storage adapters](#storage-adapters)
- [Failure modes](#failure-modes)
- [API reference](#api-reference)
- [Examples & release notes](#examples--release-notes)
- [License](#license)

---

## Install

```bash
npm install @tahanabavi/typewire-offline @tahanabavi/typefetch-query-core

# optional: leader election so exactly one tab drains the outbox
npm install @tahanabavi/typewire-sync
```

The two features are independent: persistence works without the outbox, and the
outbox works without persistence. Most apps eventually use both, but a
read-only app only needs `persistQueryClient`.

---

## Quick start

Attach persistence to a `QueryClient` you already built. `include` is required —
persisting everything by default would write session data and other people's
records to disk on a shared machine.

```ts
import { persistQueryClient } from '@tahanabavi/typewire-offline'

const persisted = persistQueryClient(queryClient, {
  sources: api.modules, // maps a stored id back to its endpoint
  version: pkg.version, // mismatch discards, never migrates
  maxAge: 24 * 60 * 60 * 1000,
  include: ['catalog.*', 'user.getProfile'],
  throttleMs: 1_000,
})

await persisted.ready // hydration finished; safe to render from cache
await persisted.clear() // remove persisted cache (never the outbox)
```

Add the outbox on top. Queries pass straight through; mutations made while
offline (or failing with `kind: "network"`) are persisted and resolve
optimistically as `undefined` instead of rejecting.

```ts
import { createOutbox } from '@tahanabavi/typewire-offline'
import { createTabSync } from '@tahanabavi/typewire-sync'

const tabs = createTabSync({ name: 'acme-app' })

const outbox = createOutbox(queryClient, {
  sources: api.modules,
  tabs, // leader-only drain; unreliable locks fail closed
  queues: { 'cart.*': 'cart' }, // ids matched to a serial queue
  maxAttempts: 8,
  onDead: (entry) => notifyUser(entry),
  onConflict: (entry, error) =>
    error.kind === 'already_exists' ? 'drop' : 'retry',
})

await outbox.ready // stored entries recovered and patches re-applied
```

For optimistic state that survives the reload, declare the patch with the write:

```ts
await outbox.enqueue(api.modules.cart.addItem, input, {
  optimistic: (draft) =>
    draft.patch(api.modules.cart.getCart, { path: { id } }, add(item)),
})
```

---

## Guarantee

Everything below follows from one sentence:

> **At-least-once delivery, ordered within a queue, with an idempotency key per
> entry. Never at-most-once, never silently dropped, never merged.**

- **At-least-once** because the alternative is losing a write the user was told
  succeeded. A crash between "sent" and "acknowledged" is replayed on boot with
  the same id; the server deduplicates using the key. A server that ignores the
  key will see duplicates.
- **Ordered within a queue**, not globally. Independent writes drain in parallel
  across queues; writes mapped to the same queue run oldest first, one in flight
  at a time, and the next starts only after the previous settles.
- **Never silently dropped.** An entry that exhausts `maxAttempts` becomes
  `dead` (kept in storage), calls `onDead`, rolls its optimistic patch back, and
  can be inspected with `entries()` or removed with `clearDead()`. Only an
  explicit `onConflict` decision of `'drop'` removes a terminal conflict.
- **Never merged.** Conflict resolution needs to understand what the data means,
  which a contract library does not. The server arbitrates; the app gets
  `onConflict`.

Non-goals: no CRDTs, no operational transform, no local query engine, no schema
migration framework, no background sync worker. If two people edit the same
document offline, the answer is a sync engine, and it is not this package.

---

## Persistence

### What is written

One record per cached query, under `${namespace}:cache:${key}`:

```ts
type PersistRecord = {
  key: string
  endpointId: string
  input: unknown
  data: unknown
  dataUpdatedAt: number
  version: string
}
```

The error, fetch status and observer count are deliberately not stored — none
of them mean anything in a future process.

| Option       | Default             | Meaning                                                                                  |
| ------------ | ------------------- | ---------------------------------------------------------------------------------------- |
| `include`    | **required**        | Endpoint patterns to persist. Exact id, `"module.*"` or `"*"`                             |
| `sources`    | client resolver     | Resolver or `api.modules` map used to map a stored id back to an endpoint                |
| `version`    | `"1"`               | Cache shape version; a mismatch discards the cache, never migrates it                    |
| `maxAge`     | `86_400_000` (24 h) | Maximum age in ms measured from the stored `dataUpdatedAt`                               |
| `throttleMs` | `1_000`             | Debounce/coalesce window for writes                                                      |
| `namespace`  | `"typewire-offline"`| Key prefix; use a per-user namespace when caches must not cross sessions                 |
| `storage`    | `createDefaultStorage` | Injectable `StorageAdapter`                                                           |
| `now`        | `Date.now`          | Clock seam, mostly for tests                                                             |

### When it writes

On the cache event bus, for `added` / `updated` events on included endpoint ids
whose state is `success` with non-`undefined` data and an advanced
`dataUpdatedAt` (`> 0`). Writes are debounced by `throttleMs` and coalesced per
key, so a fast-updating query writes once per window rather than per keystroke.
An explicit removal (`reason: "explicit"`) deletes the persisted record; a GC
eviction (`reason: "gc"`) is local bookkeeping and leaves the persisted copy
alone. `flush()` writes any coalesced records immediately; `clear()` deletes
only cache records under the namespace, never outbox entries.

### Hydration

`ready` resolves after records are read, checked and written into the cache. The
order is deliberate:

1. Read records, drop any whose `version` differs, whose endpoint is not in
   `include`, or whose `dataUpdatedAt` is older than `maxAge`.
2. Write each remaining value with `setQueryData(..., { updatedAt })` using the
   **stored** timestamp, never `Date.now()`.
3. Resolve `ready`.

Hydrated data is therefore **stale by default**: it renders immediately and
refetches when something observes it. That is the point — content on screen in
the first frame, correctness a moment later. A future timestamp (a clock moving
backwards) is clamped to `now()` rather than treated as fresh forever.

---

## Outbox

### Enqueue through the gate seam

`createOutbox` attaches to query-core's `gate` and restores the previous gate on
`close()`. Queries pass through untouched. A mutation is intercepted when:

- `probe()` says offline, or
- the live call rejects with `kind: "network"`.

The gate persists an `OutboxEntry` and resolves the mutation with `undefined`
instead of rejecting. Other failures propagate to the caller unchanged, so
validation and permission errors are not swallowed into the queue.

Entries have this shape:

```ts
type OutboxEntry = {
  id: string // stable Idempotency-Key, unchanged across retries and restarts
  queue: string // "default" unless matched by `queues`
  endpointId: string
  input: unknown
  optimistic?: OptimisticPatch[]
  state: 'pending' | 'sending' | 'dead'
  attempts: number
  createdAt: number
  lastError?: { kind: ErrorKind; message: string }
}
```

`queues` maps endpoint ids to serial queues using the family's pattern
precedence: exact id → `"module.*"` → `"*"`. Unmatched endpoints use
`"default"`.

### Drain, ordering and retry

`drain()` returns `{ succeeded, failed, dead, dropped, replaced, skipped? }`.
Queues run in parallel; within a queue entries run oldest first, one in flight
at a time. `skipped` is `'unreliable' | 'not-leader' | 'offline' | 'closed'` when
nothing was attempted.

Failure handling is keyed on the transport-agnostic `ErrorKind`, never on a
status code:

| Failure kind                                                                | Behaviour                                                                                       |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `unavailable`, `deadline_exceeded`, `network`, `resource_exhausted`          | Retryable: backs off and stays at the head of its queue; later entries wait                      |
| Any unclassified kind (including `unknown`, `internal`, `cancelled`, …)     | Treated as retryable — an unclassified failure is never silently dropped                        |
| `invalid_argument`, `permission_denied`, `not_found`, `already_exists`       | Terminal: consults `onConflict` instead of wedging the queue                                     |

Default backoff is `1_000 ms × 2^(attempts - 1)`, capped by `maxRetryDelay`
(30 000 ms); `retryDelay` accepts a number or `(attempt) => ms`. After
`maxAttempts` (default 8), the entry is written as `dead`, `onDead(entry)` is
called, its optimistic patch is invalidated, and the drain continues to the
next queue — dead entries are kept in storage and skipped on later drains.

`onConflict(entry, error)` returns:

- `'retry'` — keep the same input and let the normal attempt budget govern it;
- `'drop'` — remove the entry, roll back its patch, and continue the queue;
- `{ replace: newInput }` — update the entry's input, count it as `replaced`,
  and retry (still bounded by `maxAttempts`).

With no `onConflict`, a terminal failure is dead-lettered. If `onConflict`
throws, the entry is dead-lettered with that error recorded.

### Idempotency key transport

Each entry's `id` is its `Idempotency-Key`. When the outbox invokes the source
during a drain it passes it as the second argument:

```ts
await source(input, { idempotencyKey: entry.id })
```

That option is the contract; forwarding it onto the wire is transport-specific.
`typefetch`'s `RequestOptions` does not currently turn `idempotencyKey` into an
HTTP header, so wrap the endpoint you pass to `sources` (or handle it in your
transport adapter / contract) to send `Idempotency-Key: <entry.id>`. The key is
stable across retries, tab failover and reloads.

### Optimistic patches that survive a reload

In-memory optimistic updates evaporate on refresh, leaving a queued write with
no trace on screen. The outbox therefore stores the patch on the entry:

```ts
type OptimisticPatch = {
  key: string
  endpointId: string
  input: unknown
  data: unknown
}
```

Boot runs in this order:

1. Hydrate the cache from persisted records.
2. Recover stored `sending` entries to `pending` (a crash between send and ack
   is replayed with the same idempotency key).
3. Re-apply every pending entry's optimistic patches on top of the hydrated
   cache (dead entries are not re-applied).
4. Start the drain — leader-only when `tabs` is supplied.

A dead entry rolls its patch back by invalidating the affected query keys, so
the next read comes from the server. Restoring a remembered previous value is
deliberately not done: it may be many refetches stale by then.

### Wake-up, probes and retries

Draining is triggered by `online` events, successful enqueues, leader changes,
retry timers and the `probe()` result. `probe()` is the source of truth — the
default is `navigator.onLine` when present, otherwise online. Override it to
check whether your API actually answers; `navigator.onLine` alone reports a
network, not reachability (a captive portal satisfies it). The `online` event is
only a wake-up signal, never proof of connectivity.

---

## Exactly one tab drains

A queue drained by every tab sends every write once per tab. Pass `tabs` (from
`@tahanabavi/typewire-sync`) to make exactly one tab own the drain:

```ts
const tabs = createTabSync({ name: 'acme-app' })
const outbox = createOutbox(client, { sources: api.modules, tabs })
```

With a reliable lock adapter (`tabs.reliable === true`):

- only the leader drains; `drain()` from a follower returns
  `{ skipped: 'not-leader', ... }`;
- `tabs.leader.whenLeader(() => ...)` schedules the drain when leadership
  changes;
- enqueueing broadcasts on the tab topic `typewire-offline:wake` (and
  subscribes to it), so a non-leading tab's write wakes the leader immediately.

With an unreliable lock adapter (`tabs.reliable === false`), the outbox
**refuses to drain** (`skipped: 'unreliable'`) rather than double-sending — the
same fail-closed rule `typewire-sync`'s `exclusive` policy follows. Duplicate
reads are a cost; duplicate writes are the thing this package exists to prevent.

Without `tabs` (or without `typewire-sync` installed), the outbox drains in the
tab that created it. That is safe for a single-tab app, but **if two tabs both
create an outbox on the same storage without a reliable leader, both can
drain**. Pass `tabs` in any multi-tab browser app. The `tabs` option is typed
structurally, so TypeWire Sync remains an optional peer and importing this
package never pulls it into the bundle.

---

## Storage adapters

```ts
export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(prefix: string): Promise<string[]>
  /** Bounded transaction — read-modify-write stays ordered. */
  transaction<T>(fn: (tx: StorageAdapter) => Promise<T>): Promise<T>
}
```

| Factory                                       | Backing store                         | Notes                                                                                                                           |
| --------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `createDefaultStorage(options?)`              | Best available                        | IndexedDB → `localStorage` → memory; warns once only in a browser with neither, stays quiet in SSR/Node tests                     |
| `createIndexedDbStorage(options?)`            | IndexedDB (`typewire-offline` / `kv`) | Default in browsers; each `transaction` is one real `IDBTransaction`, atomic across tabs; falls back to memory when `indexedDB` is absent |
| `createLocalStorageStorage(options?)`         | Web Storage (~5 MB, strings only)     | For small caches and private windows; JSON-encodes values; transactions snapshot and restore; falls back to memory when unavailable |
| `createMemoryStorage(initial?)`               | In-process `Map`                      | Clones on read/write, serialises operations, rolls transactions back; deterministic tests and SSR fallback                       |

Keys are namespaced as `${namespace}:cache:*` and `${namespace}:outbox:*`.
Hydration and `clear()` list only `:cache:` keys; quota recovery evicts only
oldest cache records by `dataUpdatedAt` (falling back to `createdAt`) and never
touches outbox entries. If evicting every cache record still does not make room
— for example the outbox itself fills storage — the quota error propagates
rather than silently dropping a write. `isQuotaError(error)` recognises
`QuotaExceededError`, Firefox's `NS_ERROR_DOM_QUOTA_REACHED`, legacy codes
22/1014, and messages mentioning quota.

A custom adapter only needs to honour the interface. `transaction` must be
atomic with respect to other operations on the same storage (or at least
serialise the callback and roll back on throw); the outbox uses it for bulk
operations such as `clearDead()`. Outbox writes run through the same quota-safe
setter, with the cache prefix as the only eviction target.

---

## Failure modes

| Mode                                | Behaviour                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| Crash between send and ack          | Entry stays `sending`; boot recovers it to `pending` and replays with the same idempotency key       |
| Server ignores the idempotency key  | Duplicates are processed — this is at-least-once, documented first, not buried                      |
| Entry exhausts `maxAttempts`        | Becomes `dead`, kept in storage, `onDead` called, optimistic patch invalidated; never silently dropped |
| Terminal error mid-queue            | Consults `onConflict`; `'drop'` or `{ replace }` lets the queue continue instead of wedging         |
| Storage quota exceeded              | Oldest cache records evicted first; outbox entries are never evicted; propagates if no cache remains  |
| IndexedDB unavailable               | `localStorage` if present, else memory with a browser warning; persistence degrades, writes still queue |
| Two tabs, no `typewire-sync`        | Single-tab drain without a lock; documented caveat — both tabs could drain                           |
| Unreliable lock adapter             | Drain refuses (`skipped: 'unreliable'`); automatic drains do not run                                 |
| Version mismatch on boot            | Persisted cache discarded; outbox kept — a queued write is not invalidated by a deploy               |
| Clock moves backwards               | `maxAge` uses stored `dataUpdatedAt` deltas; negative age treated as 0 and future timestamps clamped |
| Unknown mutation source on replay   | Entry dead-lettered with `kind: 'not_found'` naming the endpoint id                                 |

The quota and version rows share one rule: **cache is disposable, the outbox is
not.** Anything that has to give, gives on the cache side.

---

## API reference

**Root — `@tahanabavi/typewire-offline`**

| Export                                                                                         | Kind     | Purpose                                                                                     |
| ---------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------- |
| `persistQueryClient(client, options)`                                                          | function | Persist and hydrate the query cache; returns `{ ready, flush, clear, close }`                |
| `createOutbox(client, options?)`                                                               | function | Attach durable mutation queue through the gate; returns `{ ready, enqueue, drain, entries, clearDead, close }` |
| `createDefaultStorage(options?)` / `createIndexedDbStorage(options?)`                          | function | Browser storage with IndexedDB → localStorage → memory fallback                              |
| `createLocalStorageStorage(options?)` / `createMemoryStorage(initial?)`                        | function | Web Storage and in-process adapters                                                          |
| `isQuotaError(error)`                                                                          | function | Recognise browser quota errors                                                               |
| `PersistQueryClientOptions`, `PersistedQueryClient`, `PersistRecord`                           | types    | `include`, `sources`, `version`, `maxAge`, `throttleMs`, `namespace`, `storage`, `now`; persisted record shape |
| `OutboxOptions`, `Outbox`, `OutboxEntry`, `OutboxEntryState`, `OutboxDraft`, `EnqueueOptions`  | types    | Constructor options; entry; draft passed to `optimistic`; `{ optimistic? }`                   |
| `ConflictDecision`, `DrainResult`, `OptimisticPatch`, `OutboxTabs`                             | types    | `'retry' \| 'drop' \| { replace: unknown }`; drain counters and `skipped`; stored patch; structural sync subset |
| `StorageAdapter`, `StorageLike`, `MemoryStorage`                                                 | types    | Adapter seam, Web Storage subset, memory adapter with `snapshot()`                             |
| `DefaultStorageOptions`, `IndexedDbStorageOptions`, `LocalStorageOptions`                        | types    | Adapter factory options (`namespace`/`warn`, `name`/`factory`, `storage`/`prefix`)            |
| `SourcesInput`, `ErrorKind`                                                                      | types    | Resolver/`api.modules` union, normalised failure kinds                                         |

**`PersistQueryClientOptions` defaults:** `version "1"`, `maxAge` 24 h,
`throttleMs` 1000, `namespace "typewire-offline"`. `include` throws a
`TypeError` when omitted.

**`OutboxOptions` defaults:** `maxAttempts` 8, `queues` all `"default"`,
`retryDelay` 1000 ms doubling, `maxRetryDelay` 30 000 ms, `namespace`
`"typewire-offline"`, `probe` `navigator.onLine` (when present). `drain()`,
`entries()` and `clearDead()` await `ready` first; `close()` restores the
previous gate and stops timers/listeners.

**`ConflictDecision` note:** the design prose says `"replace"` with new input;
the concrete return shape is `{ replace: newInput }` so it is distinguishable
from the two string decisions.

`ErrorKind` is a structural mirror of typefetch's taxonomy (no runtime import):
`cancelled`, `invalid_argument`, `deadline_exceeded`, `not_found`,
`already_exists`, `permission_denied`, `unauthenticated`, `resource_exhausted`,
`failed_precondition`, `aborted`, `out_of_range`, `unimplemented`, `internal`,
`unavailable`, `data_loss`, `network`, `validation`, `unknown`. An error object
with a string `kind` is classified by it; an `AbortError` becomes `cancelled`.
`SourcesInput` accepts a resolver function, a prebuilt id→source map, or the
generated `api.modules` tree.

---

## Examples & release notes

|                                                              |                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- |
| [`docs/releases/v0.1.0.md`](./docs/releases/v0.1.0.md)       | First release: persistence, outbox, optimistic patches   |
| [`docs/OFFLINE.md`](../../docs/OFFLINE.md)                   | Design note, guarantees, failure modes and test matrix   |

---

## License

[MIT](./LICENSE) © Taha Nabavi
