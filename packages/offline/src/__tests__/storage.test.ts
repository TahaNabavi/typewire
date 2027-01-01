import { createIndexedDbStorage } from '../storage/indexeddb'
import { createDefaultStorage } from '../storage/quota'
import { createLocalStorageStorage } from '../storage/local'
import { createMemoryStorage } from '../storage/memory'
import { safeSet } from '../storage/quota'
import type { StorageAdapter, StorageLike } from '../storage/types'

function fakeLocalStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    key(index) {
      return [...map.keys()][index] ?? null
    },
    getItem(key) {
      return map.get(key) ?? null
    },
    setItem(key, value) {
      map.set(key, value)
    },
    removeItem(key) {
      map.delete(key)
    },
  }
}

function quotaError(): Error {
  const error = new Error('storage quota exceeded')
  error.name = 'QuotaExceededError'
  return error
}

function createQuotaStorage(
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

describe('storage adapters', () => {
  it('memory storage clones values and filters keys by prefix', async () => {
    const storage = createMemoryStorage()
    const value = { a: 1, nested: { b: 2 } }
    await storage.set('ns:a', value)
    value.nested.b = 99
    await storage.set('other:x', 1)

    expect(await storage.get('ns:a')).toEqual({ a: 1, nested: { b: 2 } })
    expect(await storage.keys('ns:')).toEqual(['ns:a'])
    await storage.delete('ns:a')
    expect(await storage.get('ns:a')).toBeUndefined()
  })

  it('memory transaction rolls back when the callback throws', async () => {
    const storage = createMemoryStorage({ 'ns:a': 1 })
    await expect(
      storage.transaction(async (tx) => {
        await tx.set('ns:a', 2)
        await tx.set('ns:b', 3)
        throw new Error('abort')
      })
    ).rejects.toThrow('abort')
    expect(await storage.get('ns:a')).toBe(1)
    expect(await storage.get('ns:b')).toBeUndefined()
  })

  it('localStorage adapter round-trips and rolls transactions back', async () => {
    const local = fakeLocalStorage()
    const storage = createLocalStorageStorage({ storage: local, prefix: 'p:' })
    await storage.set('a', { n: 1 })
    expect(await storage.get('a')).toEqual({ n: 1 })
    expect(await storage.keys('')).toEqual(['a'])

    await expect(
      storage.transaction(async (tx) => {
        await tx.set('a', { n: 2 })
        await tx.set('b', 2)
        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')
    expect(await storage.get('a')).toEqual({ n: 1 })
    expect(await storage.get('b')).toBeUndefined()
  })

  it('falls back to memory when IndexedDB and localStorage do not exist', async () => {
    const warnings: string[] = []
    const storage = createDefaultStorage({ warn: (m) => warnings.push(m) })
    await storage.set('k', { ok: true })
    expect(await storage.get('k')).toEqual({ ok: true })
    expect(await storage.keys('k')).toEqual(['k'])

    const indexed = createIndexedDbStorage()
    await indexed.set('k2', 2)
    expect(await indexed.get('k2')).toBe(2)
    // Only a browser context warns about the memory fallback; Node SSR is quiet.
    expect(warnings.length).toBe(0)
  })
})

describe('quota pressure', () => {
  it('evicts the oldest cache record first and never touches outbox entries', async () => {
    const inner = createMemoryStorage()
    const storage = createQuotaStorage(inner, 3)

    await storage.set('ns:cache:old', { dataUpdatedAt: 100 })
    await storage.set('ns:cache:new', { dataUpdatedAt: 200 })
    await storage.set('ns:outbox:1', { id: '1' })

    await safeSet(storage, 'ns:cache:next', { dataUpdatedAt: 300 }, 'ns:cache:')

    const keys = (await storage.keys('')).sort()
    expect(keys).toEqual([
      'ns:cache:new',
      'ns:cache:next',
      'ns:outbox:1',
    ])
  })

  it('evicts cache records to make room for a new outbox entry', async () => {
    const inner = createMemoryStorage()
    const storage = createQuotaStorage(inner, 3)

    await storage.set('ns:cache:a', { dataUpdatedAt: 1 })
    await storage.set('ns:outbox:1', { id: '1' })
    await storage.set('ns:outbox:2', { id: '2' })

    await safeSet(storage, 'ns:outbox:3', { id: '3' }, 'ns:cache:')

    expect((await storage.keys('ns:outbox:')).sort()).toEqual([
      'ns:outbox:1',
      'ns:outbox:2',
      'ns:outbox:3',
    ])
    expect(await storage.keys('ns:cache:')).toEqual([])
  })

  it('propagates quota errors when only outbox entries remain', async () => {
    const inner = createMemoryStorage()
    const storage = createQuotaStorage(inner, 2)
    await storage.set('ns:outbox:1', { id: '1' })
    await storage.set('ns:outbox:2', { id: '2' })

    await expect(
      safeSet(storage, 'ns:outbox:3', { id: '3' }, 'ns:cache:')
    ).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await storage.keys('ns:outbox:')).toHaveLength(2)
  })
})
