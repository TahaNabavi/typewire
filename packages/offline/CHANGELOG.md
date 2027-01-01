# @tahanabavi/typewire-offline

## 0.1.0

### Minor Changes

- 2171eea: Add `@tahanabavi/typewire-offline` — a persisted query cache and a durable
  mutation outbox for TypeWire. Zero runtime dependencies; peers are
  `@tahanabavi/typefetch-query-core` `^1.2.0` (required) and
  `@tahanabavi/typewire-sync` `^0.1.0` (optional, structural).

  - **Guarantee** — at-least-once delivery, ordered within a queue, with a stable
    `Idempotency-Key` per entry. Never at-most-once, never silently dropped,
    never merged. The README states first that a server ignoring the key will
    process duplicates.
  - **Persistence** — `persistQueryClient(client, { include, sources, version,
maxAge, throttleMs, namespace?, storage?, now? })` dehydrates successful
    query data on the cache event bus, debounced/coalesced per key. Hydration
    keeps records' original `dataUpdatedAt` (so restored data is stale and
    refetches when observed), discards version mismatches and expired records,
    clamps future timestamps, deletes persisted records on explicit removal only
    (GC leaves them), and never touches outbox entries. Returns `{ ready, flush,
clear, close }`. `include` is required.
  - **Outbox** — `createOutbox(client, { sources, storage?, tabs?, queues?,
maxAttempts?, onDead?, onConflict?, namespace?, retryDelay?, maxRetryDelay?,
probe?, now? })` attaches through query-core's `gate`, queues mutations when
    offline or on `kind: "network"`, and resolves the caller optimistically as
    `undefined`. Entries drain oldest first per queue (parallel across queues),
    with exponential backoff for retryable kinds and `onConflict` (`'retry' |
'drop' | { replace: input }`) for terminal kinds. Exhausted entries become
    `dead`, remain in storage, fire `onDead`, and roll back optimistic patches by
    invalidating affected keys. Boot recovers `sending` → `pending`, re-applies
    pending optimistic patches, then drains.
  - **Leader drain** — passing `tabs` from typewire-sync makes exactly one tab
    drain and wakes it over the `typewire-offline:wake` topic. An unreliable lock
    adapter fails closed (`skipped: 'unreliable'`); without `tabs` the single-tab
    caveat is documented.
  - **Storage** — `StorageAdapter` with `get` / `set` / `delete` / `keys` /
    transactional `transaction`; defaults to IndexedDB, then `localStorage`, then
    memory. Quota recovery evicts the oldest cache records first and never outbox
    entries. Ships `createDefaultStorage`, `createIndexedDbStorage`,
    `createLocalStorageStorage`, `createMemoryStorage` and `isQuotaError`.
  - **Size & docs** — fits the `size-budget.json` ceiling (`maxGzip: 5200`), is
    asserted dependency-free in `configs/dep-script.mjs`, and ships README,
    release notes, docs manifest and banner.
