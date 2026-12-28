import type {
  LockAcquireOptions,
  LockAdapter,
  LockHandle,
  LockMode,
} from './types'

type Waiter = {
  mode: LockMode
  resolve: (handle: LockHandle | null) => void
  signal?: AbortSignal
  onAbort?: () => void
}

type Entry = {
  exclusive: LockHandle | null
  shared: Set<LockHandle>
  queue: Waiter[]
}

/**
 * In-process lock registry shared by N simulated tabs.
 *
 * Reliable (`true`): one process, one event loop, no clock skew — this is what
 * the deterministic test harness drives. FIFO is per lock name.
 */
export function createMemoryLocks(): LockAdapter {
  const entries = new Map<string, Entry>()

  const entryFor = (name: string): Entry => {
    let entry = entries.get(name)
    if (!entry) {
      entry = { exclusive: null, shared: new Set(), queue: [] }
      entries.set(name, entry)
    }
    return entry
  }

  const canGrant = (entry: Entry, mode: LockMode): boolean =>
    mode === 'exclusive'
      ? entry.exclusive === null && entry.shared.size === 0
      : entry.exclusive === null

  const cleanupWaiter = (waiter: Waiter) => {
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
  }

  const createHandle = (name: string, mode: LockMode): LockHandle => {
    const entry = entryFor(name)
    let released = false
    const handle: LockHandle = {
      name,
      release() {
        if (released) return
        released = true
        if (mode === 'exclusive') {
          if (entry.exclusive === handle) entry.exclusive = null
        } else {
          entry.shared.delete(handle)
        }
        drain(name)
      },
    }
    return handle
  }

  const grant = (name: string, mode: LockMode): LockHandle => {
    const entry = entryFor(name)
    const handle = createHandle(name, mode)
    if (mode === 'exclusive') entry.exclusive = handle
    else entry.shared.add(handle)
    return handle
  }

  const drain = (name: string) => {
    const entry = entries.get(name)
    if (!entry) return
    while (entry.queue.length > 0) {
      const head = entry.queue[0]!
      if (!canGrant(entry, head.mode)) return
      entry.queue.shift()
      cleanupWaiter(head)
      head.resolve(grant(name, head.mode))
      // An exclusive holder blocks everyone behind it; a shared grant may be
      // followed by more shared waiters, so keep walking.
      if (head.mode === 'exclusive') return
    }
  }

  return {
    reliable: true,
    kind: 'memory',
    acquire(name: string, opts: LockAcquireOptions = {}) {
      const mode = opts.mode ?? 'exclusive'
      if (opts.signal?.aborted) return Promise.resolve(null)

      const entry = entryFor(name)
      const free = canGrant(entry, mode) && entry.queue.length === 0
      if (opts.ifAvailable) {
        return Promise.resolve(free ? grant(name, mode) : null)
      }
      if (free) return Promise.resolve(grant(name, mode))

      return new Promise<LockHandle | null>((resolve) => {
        const waiter: Waiter = { mode, resolve, signal: opts.signal }
        if (opts.signal) {
          waiter.onAbort = () => {
            const index = entry.queue.indexOf(waiter)
            if (index >= 0) entry.queue.splice(index, 1)
            cleanupWaiter(waiter)
            resolve(null)
          }
          opts.signal.addEventListener('abort', waiter.onAbort, { once: true })
        }
        entry.queue.push(waiter)
      })
    },
  }
}

/**
 * No-op lock adapter: always grants, reports `reliable: false`.
 *
 * The SSR / no-browser-API fallback. Callers that need a real exclusivity
 * guarantee branch on `reliable` (which is why `exclusive` fails closed).
 */
export function createNoopLocks(): LockAdapter {
  return {
    reliable: false,
    kind: 'noop',
    acquire(name: string, opts: LockAcquireOptions = {}) {
      if (opts.signal?.aborted) return Promise.resolve(null)
      const handle: LockHandle = { name, release() {} }
      return Promise.resolve(handle)
    },
  }
}
