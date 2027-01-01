import { createMemoryStorage } from './memory'
import type { StorageAdapter } from './types'

export interface IndexedDbStorageOptions {
  /** Database name. Defaults to `typewire-offline`. */
  name?: string
  /** Injectable factory, for tests or exotic runtimes. */
  factory?: IDBFactory
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    source.onsuccess = () => resolve(source.result)
    source.onerror = () => reject(source.error ?? Error('request failed'))
  })
}

const STORE = 'kv'
const DB_NAME = 'typewire-offline'

/**
 * IndexedDB adapter — the default when the browser has it.
 *
 * `transaction` runs every operation inside one real `IDBTransaction`, which
 * is what makes the outbox's read-modify-write atomic across tabs. A missing
 * IndexedDB (SSR, Node, a locked-down worker) degrades to memory instead of
 * throwing, so imports and setup stay safe everywhere.
 */
export function createIndexedDbStorage(
  options: IndexedDbStorageOptions = {}
): StorageAdapter {
  const factory =
    options.factory ??
    (typeof globalThis.indexedDB !== 'undefined'
      ? globalThis.indexedDB
      : undefined)
  if (!factory) return createMemoryStorage()
  const name = options.name ?? DB_NAME
  let opening: Promise<IDBDatabase> | null = null

  const open = (): Promise<IDBDatabase> => {
    if (!opening) {
      opening = new Promise<IDBDatabase>((resolve, reject) => {
        const openRequest = factory.open(name, 1)
        openRequest.onupgradeneeded = () => {
          const db = openRequest.result
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
        }
        openRequest.onsuccess = () => resolve(openRequest.result)
        openRequest.onerror = () => reject(openRequest.error ?? Error('open failed'))
        openRequest.onblocked = () => reject(Error('open blocked'))
      })
    }
    return opening
  }

  const onTransaction = (tx: IDBTransaction): StorageAdapter => {
    const store = tx.objectStore(STORE)
    const adapter: StorageAdapter = {
      get: (key) => request(store.get(key)),
      set: (key, value) => request(store.put(value, key)).then(() => undefined),
      delete: (key) => request(store.delete(key)).then(() => undefined),
      keys: (prefix) =>
        request<IDBValidKey[]>(store.getAllKeys()).then((keys) =>
          keys.filter(
            (key): key is string =>
              typeof key === 'string' && key.startsWith(prefix)
          )
        ),
      transaction: (fn) => fn(adapter),
    }
    return adapter
  }

  const run = async <T>(
    mode: IDBTransactionMode,
    fn: (tx: StorageAdapter) => Promise<T>
  ): Promise<T> => {
    const db = await open()
    const tx = db.transaction(STORE, mode)
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? Error('transaction aborted'))
      tx.onerror = () => reject(tx.error ?? Error('transaction failed'))
    })
    done.catch(() => undefined)
    try {
      const result = await fn(onTransaction(tx))
      await done
      return result
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // The transaction already finished; the original error is the useful one.
      }
      throw error
    }
  }

  return {
    get: (key) => run('readonly', (tx) => tx.get(key)),
    set: (key, value) => run('readwrite', (tx) => tx.set(key, value)),
    delete: (key) => run('readwrite', (tx) => tx.delete(key)),
    keys: (prefix) => run('readonly', (tx) => tx.keys(prefix)),
    transaction: (fn) => run('readwrite', fn),
  }
}
