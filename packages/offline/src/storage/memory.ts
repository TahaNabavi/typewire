import { createSerialStorage, type StorageBackend } from './backend'
import type { StorageAdapter } from './types'

function clone<T>(value: T): T {
  if (value === undefined) return value
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

export interface MemoryStorage extends StorageAdapter {
  /** A structural copy of everything stored, for assertions in tests. */
  snapshot(): Record<string, unknown>
}

/**
 * In-process storage with the same serialisation boundary as a real backend
 * (values are cloned on the way in and out), plus a mutex around transactions
 * so the outbox's read-modify-write is serialised. The SSR fallback and the
 * deterministic test harness.
 */
export function createMemoryStorage(
  initial?: Record<string, unknown>
): MemoryStorage {
  const map = new Map<string, unknown>()
  if (initial) {
    for (const [key, value] of Object.entries(initial)) map.set(key, clone(value))
  }
  const copy = (): Map<string, unknown> => {
    const out = new Map<string, unknown>()
    for (const [key, value] of map) out.set(key, clone(value))
    return out
  }
  const backend: StorageBackend = {
    read: (key) => clone(map.get(key)),
    write: (key, value) => {
      map.set(key, clone(value))
    },
    remove: (key) => {
      map.delete(key)
    },
    keys: () => [...map.keys()],
    snapshot: copy,
    restore: (saved) => {
      map.clear()
      for (const [key, value] of saved) map.set(key, clone(value))
    },
  }
  const adapter = createSerialStorage(backend)
  return {
    ...adapter,
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(copy())
    },
  }
}
