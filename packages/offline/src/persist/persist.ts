import type {
  QueryCacheEvent,
  QueryClient,
} from '@tahanabavi/typefetch-query-core'

import {
  createSourceLookup,
  isIncluded,
  type SourcesInput,
} from '../pattern'
import { createDefaultStorage } from '../storage/quota'
import type { StorageAdapter } from '../storage/types'
import { buildRecord } from './dehydrate'
import { hydrateCache } from './hydrate'
import { createScheduler } from './schedule'

export const DEFAULT_NAMESPACE = 'typewire-offline'

export interface PersistQueryClientOptions {
  /** Map stored ids back to endpoints: a `SourceResolver` or `api.modules`. */
  sources?: SourcesInput
  /** Cache shape version; a mismatch discards the cache, it never migrates. */
  version?: string | number
  /** Maximum age of a record in ms, measured from its stored `dataUpdatedAt`. */
  maxAge?: number
  /**
   * Opt-in list of endpoint patterns (`"catalog.*"`, `"user.getProfile"`).
   * Required on purpose: a blanket "persist everything" default writes session
   * data and other people's records to disk on a shared machine.
   */
  include: readonly string[]
  /** Debounce/coalesce window for writes. Default 1000 ms. */
  throttleMs?: number
  /** Storage namespace; also separates per-user caches when supplied. */
  namespace?: string
  /** Injectable storage seam; defaults to the best available adapter. */
  storage?: StorageAdapter
  /** Clock seam, mostly for tests. Defaults to `Date.now`. */
  now?: () => number
}

export interface PersistedQueryClient {
  /** Resolves when hydration has finished; safe to render from the cache then. */
  ready: Promise<void>
  /** Write any coalesced records now. */
  flush(): Promise<void>
  /** Delete persisted cache records (never outbox entries). */
  clear(): Promise<void>
  /** Flush, unsubscribe and drop timers. */
  close(): Promise<void>
}

/**
 * Persist the query cache across reloads.
 *
 * Records keep their original `updatedAt`, so hydrated data is stale by
 * default: it renders immediately and refetches when observed. Writes are
 * coalesced on the cache event bus and go through quota recovery, which evicts
 * the oldest cache records first and never touches outbox entries.
 */
export function persistQueryClient(
  client: QueryClient,
  options: PersistQueryClientOptions
): PersistedQueryClient {
  if (!Array.isArray(options.include)) {
    throw new TypeError('persistQueryClient requires include')
  }

  const namespace = options.namespace ?? DEFAULT_NAMESPACE
  const storage = options.storage ?? createDefaultStorage({ namespace })
  const {
    include,
    maxAge = 86_400_000,
    throttleMs = 1_000,
    now = Date.now,
  } = options
  const version = String(options.version ?? '1')
  const cachePrefix = `${namespace}:cache:`
  const resolveSource = createSourceLookup(options.sources, client)

  const scheduler = createScheduler(storage, cachePrefix, throttleMs)
  const lastWritten = new Map<string, number>()
  let closed = false
  let unsubscribe: () => void = () => undefined

  const onEvent = (event: QueryCacheEvent): void => {
    if (closed) return

    if (event.type === 'removed') {
      // Only an explicit removal is intent to forget; a GC eviction is local
      // bookkeeping and the persisted copy should outlive the live cache.
      if (event.reason !== 'explicit' || !isIncluded(event.endpointId, include))
        return
      const storageKey = `${cachePrefix}${event.key}`
      scheduler.cancel(storageKey)
      lastWritten.delete(event.key)
      void storage.delete(storageKey).catch((error: unknown) => {
        console.error('[typewire-offline] persist delete failed', error)
      })
      return
    }
    if (event.type !== 'added' && event.type !== 'updated') return
    const { key, endpointId, state } = event
    if (
      !isIncluded(endpointId, include) ||
      state.status !== 'success' ||
      state.data === undefined ||
      state.dataUpdatedAt <= 0 ||
      state.dataUpdatedAt <= (lastWritten.get(key) ?? 0)
    )
      return
    const query = client.cache.get(key)
    if (!query) return

    lastWritten.set(key, state.dataUpdatedAt)
    scheduler.schedule(
      `${cachePrefix}${key}`,
      buildRecord({
        key,
        endpointId,
        input: query.input,
        data: state.data,
        dataUpdatedAt: state.dataUpdatedAt,
        version,
      })
    )
  }

  const ready = (async () => {
    const hydrated = await hydrateCache({
      client,
      storage,
      cachePrefix,
      include,
      version,
      maxAge,
      now,
      resolveSource,
    })
    for (const record of hydrated) {
      lastWritten.set(record.key, record.dataUpdatedAt)
    }
    if (!closed) unsubscribe = client.subscribe(onEvent)
  })()

  const flush = (): Promise<void> =>
    ready.then(() => scheduler.flush())

  const clear = async (): Promise<void> => {
    await ready
    scheduler.cancelAll()
    lastWritten.clear()
    await Promise.all(
      (await storage.keys(cachePrefix)).map((key) => storage.delete(key))
    )
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    unsubscribe()
    await ready.catch(() => undefined)
    await scheduler.flush().catch(() => undefined)
    scheduler.close()
  }

  return { ready, flush, clear, close }
}
