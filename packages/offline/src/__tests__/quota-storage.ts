import type { StorageAdapter } from '../storage/types'

export type QuotaStorage = StorageAdapter

function quotaError(): Error {
  const error = new Error('storage quota exceeded')
  error.name = 'QuotaExceededError'
  return error
}

/** Wraps an adapter with a hard key-count ceiling that throws a quota error. */
export function createQuotaStorage(
  inner: StorageAdapter,
  limit: number
): StorageAdapter {
  const wrap = (base: StorageAdapter): StorageAdapter => ({
    ...base,
    async set(key, value) {
      const existing = await base.get(key)
      if (existing === undefined) {
        const keys = await base.keys('')
        if (keys.length >= limit) throw quotaError()
      }
      return base.set(key, value)
    },
    transaction(fn) {
      return base.transaction((tx) => fn(wrap(tx)))
    },
  })
  return wrap(inner)
}
