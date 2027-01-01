import { createSerialStorage, type StorageBackend } from './backend'
import { createMemoryStorage } from './memory'
import type { StorageAdapter, StorageLike } from './types'

export interface LocalStorageOptions {
  /** Injectable Web Storage implementation; defaults to `globalThis.localStorage`. */
  storage?: StorageLike
  /** Physical key prefix so several namespaces can share one origin store. */
  prefix?: string
}

function defaultLocalStorage(): StorageLike | undefined {
  try {
    return typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : undefined
  } catch {
    // Accessing localStorage throws in some sandboxed/private contexts.
    return undefined
  }
}

/**
 * `localStorage` adapter: synchronous, string-only, ~5 MB. Kept for small
 * caches and private windows where IndexedDB is unavailable; the outbox
 * prefers IndexedDB because a quota error there must not take writes with it.
 *
 * Falls back to memory when Web Storage is absent (SSR/Node), so calling this
 * on a server is safe rather than a crash.
 */
export function createLocalStorageStorage(
  options: LocalStorageOptions = {}
): StorageAdapter {
  const storage = options.storage ?? defaultLocalStorage()
  if (!storage) return createMemoryStorage()
  const prefix = options.prefix ?? ''
  const physical = (key: string): string => `${prefix}${key}`
  const rawKeys = (): string[] => {
    const out: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key !== null && key.startsWith(prefix)) out.push(key)
    }
    return out
  }

  const backend: StorageBackend = {
    read: (key) => {
      const raw = storage.getItem(physical(key))
      return raw === null ? undefined : (JSON.parse(raw) as unknown)
    },
    write: (key, value) => {
      const raw = JSON.stringify(value)
      if (raw === undefined) storage.removeItem(physical(key))
      else storage.setItem(physical(key), raw)
    },
    remove: (key) => {
      storage.removeItem(physical(key))
    },
    keys: () => rawKeys().map((key) => key.slice(prefix.length)),
    snapshot: () =>
      new Map(rawKeys().map((key) => [key, storage.getItem(key)])),
    restore: (saved) => {
      for (const key of rawKeys()) {
        if (!saved.has(key)) storage.removeItem(key)
      }
      for (const [key, value] of saved) {
        if (typeof value === 'string') storage.setItem(key, value)
      }
    },
  }
  return createSerialStorage(backend)
}
