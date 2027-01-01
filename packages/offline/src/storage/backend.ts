import type { StorageAdapter } from './types'

/** Synchronous key/value operations behind a serialised adapter. */
export interface StorageBackend {
  read(key: string): unknown
  write(key: string, value: unknown): void
  remove(key: string): void
  keys(): string[]
  /** A restorable copy of the whole backend, used to roll back a transaction. */
  snapshot(): Map<string, unknown>
  restore(saved: Map<string, unknown>): void
}

function createMutex(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve()
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * Turns synchronous key/value operations into a `StorageAdapter`: every
 * operation runs under one mutex, and a transaction snapshots the backend and
 * restores it if the callback throws.
 */
export function createSerialStorage(backend: StorageBackend): StorageAdapter {
  const lock = createMutex()
  const inner: StorageAdapter = {
    get: async <T>(key: string) => backend.read(key) as T | undefined,
    set: async (key, value) => backend.write(key, value),
    delete: async (key) => backend.remove(key),
    keys: async (prefix) =>
      backend.keys().filter((key) => key.startsWith(prefix)),
    transaction: (fn) => fn(inner),
  }
  const op = <T>(fn: () => T): Promise<T> => lock(async () => fn())

  return {
    get: <T>(key: string) => op(() => backend.read(key) as T | undefined),
    set: (key, value) => op(() => backend.write(key, value)),
    delete: (key) => op(() => backend.remove(key)),
    keys: (prefix) =>
      op(() => backend.keys().filter((key) => key.startsWith(prefix))),
    transaction<T>(fn: (tx: StorageAdapter) => Promise<T>): Promise<T> {
      return lock(async () => {
        const saved = backend.snapshot()
        try {
          return await fn(inner)
        } catch (error) {
          backend.restore(saved)
          throw error
        }
      })
    },
  }
}
