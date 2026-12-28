# @tahanabavi/typewire-sync

## 0.1.0

### Minor Changes

- 6a82614: Add `@tahanabavi/typewire-sync` — mirror, lock and leader primitives for browser
  tabs, keyed on the family's `module.member` ids.

  - **Layer 0** — `ChannelAdapter` (`BroadcastChannel`, `storage`, memory hub,
    no-op) and `LockAdapter` (Web Locks, channel lease, memory registry, no-op),
    with a versioned protocol that drops mismatched builds instead of negotiating.
  - **`createTabSync`** — `lock` (`ifAvailable`, shared/exclusive, abort signal),
    `emit`/`on` user topics, and `leader.whenLeader` / `subscribe` / `isLeader`
    backed by a lifetime Web Lock. Zero runtime dependencies.
  - **Instrumentation** — `tabs.instrument({ on })` / `sync.instrument({ on })`
    observes `message`, `leader` and `gate` events (mirror/hint/adopt/lock
    outcomes, origin and holder tab ids) without adding a devtools dependency.
  - **`@tahanabavi/typewire-sync/query`** — `syncQueryClient(client, options?)`
    attaches to an existing query client through query-core's `gate` seam: reads
    `mirror` by value (origin timestamp wins), `hint` by invalidation,
    `single-flight` one request per key; writes `exclusive` (typed locked error),
    `queue` (FIFO), or `adopt` (everyone gets the runner's result); `local` never
    crosses; `auth.*` defaults to `hint`. GC evictions stay local, explicit
    removals cross, payloads over `maxPayloadBytes` degrade to `hint`, and writes
    fail closed with `{ kind: "unavailable" }` on an unreliable lock adapter.
