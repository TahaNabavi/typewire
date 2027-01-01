/**
 * @tahanabavi/typewire-offline
 * ============================
 * Persistence and a queue with an owner: the query cache survives a reload,
 * and a write made offline becomes a durable outbox entry with a stable
 * `Idempotency-Key` that replays in order — at-least-once, ordered within a
 * queue, never silently dropped, never merged.
 *
 * Zero runtime dependencies. `@tahanabavi/typefetch-query-core` is a peer;
 * `@tahanabavi/typewire-sync` is an optional peer consumed structurally for
 * the leader primitive (without it the outbox drains in the creating tab).
 *
 * See ../../docs/OFFLINE.md.
 */

export { persistQueryClient } from './persist/persist'
export type {
  PersistQueryClientOptions,
  PersistedQueryClient,
} from './persist/persist'
export type { PersistRecord } from './persist/dehydrate'

export { createOutbox } from './outbox/queue'
export type { Outbox } from './outbox/queue'
export type {
  ConflictDecision,
  DrainResult,
  EnqueueOptions,
  OptimisticPatch,
  OutboxDraft,
  OutboxEntry,
  OutboxEntryState,
  OutboxOptions,
  OutboxTabs,
} from './outbox/entry'

export { createMemoryStorage } from './storage/memory'
export type { MemoryStorage } from './storage/memory'
export { createIndexedDbStorage } from './storage/indexeddb'
export type { IndexedDbStorageOptions } from './storage/indexeddb'
export { createLocalStorageStorage } from './storage/local'
export type { LocalStorageOptions } from './storage/local'
export { createDefaultStorage, isQuotaError } from './storage/quota'
export type { DefaultStorageOptions } from './storage/quota'
export type { StorageAdapter, StorageLike } from './storage/types'

export type { SourcesInput } from './pattern'
export type { ErrorKind } from './errors'
