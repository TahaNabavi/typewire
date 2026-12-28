/**
 * @tahanabavi/typewire-sync
 * ==========================
 * The tab axis: mirror, lock and leader primitives for browser tabs, keyed on
 * the family's `"module.member"` ids over two replaceable seams —
 * `ChannelAdapter` and `LockAdapter`.
 *
 * Zero runtime dependencies. The query-engine binding lives behind the
 * separate `@tahanabavi/typewire-sync/query` entry so an app that only wants
 * the primitives never pulls query-core into its import graph.
 *
 * See ../../docs/SYNC.md.
 */

export { createTabSync } from './tab-sync'
export type {
  SyncEnvelopeMeta,
  TabSync,
  TabSyncLockOptions,
  TabSyncOptions,
} from './tab-sync'

export type { Leader } from './leader'

export type {
  SyncGateOutcome,
  SyncInstrumentationHook,
  TabSyncEvent,
} from './instrument'

export { PROTOCOL_VERSION, isSyncMessage } from './protocol'
export type {
  SyncBody,
  SyncEnvelope,
  SyncMessage,
} from './protocol'

export {
  effectivePolicy,
  isExcluded,
  matchesId,
  resolvePolicy,
} from './policy'
export type { PolicyMap, SyncPolicy } from './policy'

export { getTabId, mintTabId } from './tab-id'

export {
  createBroadcastChannel,
  createMemoryChannel,
  createNoopChannel,
  createStorageChannel,
} from './channel/index'
export type { ChannelAdapter } from './channel/types'
export type { BroadcastChannelOptions } from './channel/broadcast'
export type { MemoryChannelHub } from './channel/memory'
export type {
  StorageChannelOptions,
  StorageEventLike,
  StorageEventTargetLike,
  StorageLike,
} from './channel/storage'

export {
  createLeaseLocks,
  createMemoryLocks,
  createNoopLocks,
  createWebLocks,
} from './lock/index'
export type { LeaseLockOptions } from './lock/lease'
export type {
  LockAcquireOptions,
  LockAdapter,
  LockHandle,
  LockMode,
} from './lock/types'

export { createLockedError, createUnavailableError } from './errors'
export type {
  SyncErrorKind,
  SyncLockedError,
  SyncUnavailableError,
} from './errors'
