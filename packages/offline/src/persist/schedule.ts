import { safeSet } from '../storage/quota'
import type { StorageAdapter } from '../storage/types'
import type { PersistRecord } from './dehydrate'

export interface PersistScheduler {
  schedule(storageKey: string, record: PersistRecord): void
  cancel(storageKey: string): void
  cancelAll(): void
  flush(): Promise<void>
  close(): void
}

/**
 * Debounces/throttles persistence writes and coalesces them per key, so a
 * fast-updating query writes once per window rather than once per keystroke.
 */
export function createScheduler(
  storage: StorageAdapter,
  cachePrefix: string,
  throttleMs: number,
  onError: (error: unknown) => void = (error) => {
    console.error('[typewire-offline] persist write failed', error)
  }
): PersistScheduler {
  const pending = new Map<string, PersistRecord>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain: Promise<void> = Promise.resolve()
  let closed = false

  const stop = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  const flush = (): Promise<void> => {
    stop()
    const batch = [...pending.entries()]
    pending.clear()
    if (!batch.length) return chain
    const run = async () => {
      for (const [storageKey, record] of batch) {
        await safeSet(storage, storageKey, record, cachePrefix)
      }
    }
    return (chain = chain.then(run, run))
  }

  return {
    schedule(storageKey, record) {
      if (closed) return
      pending.set(storageKey, record)
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        void flush().catch(onError)
      }, Math.max(0, throttleMs))
      const unrefable = timer as unknown as { unref?: () => void }
      if (typeof unrefable.unref === 'function') unrefable.unref()
    },
    cancel: (storageKey) => pending.delete(storageKey) as never,
    cancelAll() {
      pending.clear()
      stop()
    },
    flush,
    close() {
      closed = true
      pending.clear()
      stop()
    },
  }
}
