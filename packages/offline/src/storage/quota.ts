import { createIndexedDbStorage } from './indexeddb'
import { createLocalStorageStorage } from './local'
import { createMemoryStorage } from './memory'
import type { StorageAdapter } from './types'

/** Cache is disposable; the outbox is not. Anything that gives, gives on the cache side. */
export function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: unknown; code?: unknown; message?: unknown }
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    (typeof e.message === 'string' && /quota/i.test(e.message))
  )
}

function recordAge(value: unknown): number {
  const record = value as { dataUpdatedAt?: unknown; createdAt?: unknown } | null
  if (!record || typeof record !== 'object') return 0
  return typeof record.dataUpdatedAt === 'number'
    ? record.dataUpdatedAt
    : typeof record.createdAt === 'number'
      ? record.createdAt
      : 0
}

/**
 * Write through a quota failure by evicting the oldest cache records first.
 *
 * Never touches a key outside `cachePrefix`, so outbox entries — which live
 * under their own prefix — cannot be selected for eviction even when storage
 * is completely full. If evicting every cache record still does not make room,
 * the quota error propagates rather than silently dropping a write.
 */
export async function safeSet(
  storage: StorageAdapter,
  key: string,
  value: unknown,
  cachePrefix: string
): Promise<void> {
  try {
    await storage.set(key, value)
    return
  } catch (error) {
    if (!isQuotaError(error)) throw error
    const keys = (await storage.keys(cachePrefix)).filter((k) => k !== key)
    const cached = await Promise.all(
      keys.map(async (k) => ({ key: k, age: recordAge(await storage.get(k)) }))
    )
    cached.sort((a, b) => a.age - b.age || (a.key < b.key ? -1 : 1))
    for (const record of cached) {
      await storage.delete(record.key)
      try {
        await storage.set(key, value)
        return
      } catch (retryError) {
        if (!isQuotaError(retryError)) throw retryError
        error = retryError
      }
    }
    throw error
  }
}

export interface DefaultStorageOptions {
  /** Namespace used for the IndexedDB database name. */
  namespace?: string
  /** Override the fallback warning sink. */
  warn?: (message: string) => void
}

let warned = false

/**
 * Pick the best available storage for this runtime.
 *
 * IndexedDB in browsers; `localStorage` when IndexedDB is absent (private
 * windows, older embedded views); memory when neither exists, which is both
 * SSR and the test environment. Persistence degrades, writes still queue.
 */
export function createDefaultStorage(
  options: DefaultStorageOptions = {}
): StorageAdapter {
  if (typeof indexedDB !== 'undefined') {
    return createIndexedDbStorage({
      name: options.namespace ?? 'typewire-offline',
    })
  }
  if (typeof localStorage !== 'undefined') return createLocalStorageStorage()
  if (typeof window !== 'undefined' && !warned) {
    warned = true
    ;(options.warn ?? console.warn)(
      '[typewire-offline] No persistent storage available; using memory.'
    )
  }
  return createMemoryStorage()
}
