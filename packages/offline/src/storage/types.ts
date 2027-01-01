/**
 * The persistence seam. Every adapter — IndexedDB, `localStorage`, memory —
 * implements the same five operations plus a bounded transaction, so the
 * outbox's read-modify-write never depends on which store is underneath.
 *
 * Values are structured-cloned/serialised by adapters, never by reference: the
 * same object handed to `set` must not later changing in memory mutate what a
 * reload would read.
 */
export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(prefix: string): Promise<string[]>
  /** Bounded transaction — the outbox needs read-modify-write to stay ordered. */
  transaction<T>(fn: (tx: StorageAdapter) => Promise<T>): Promise<T>
}

/** The two methods of the Web Storage API this package needs. */
export interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}
