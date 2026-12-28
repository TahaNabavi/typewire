import type { ChannelAdapter } from '../channel/types'
import {
  isSyncMessage,
  PROTOCOL_VERSION,
  type SyncMessage,
} from '../protocol'
import { getTabId } from '../tab-id'
import type {
  LockAcquireOptions,
  LockAdapter,
  LockHandle,
} from './types'

export interface LeaseLockOptions {
  /** Identity used in claim heartbeats; defaults to the runtime tab id. */
  tabId?: string
  /** How long a claim is honoured without a heartbeat. Default 3000ms. */
  leaseMs?: number
  /** How often a held claim is refreshed. Default 1000ms. */
  heartbeatMs?: number
}

type Waiter = {
  resolve: (handle: LockHandle | null) => void
  signal?: AbortSignal
  onAbort?: () => void
}

type Held = {
  handle: LockHandle
  timer: ReturnType<typeof setInterval>
}

type Other = {
  tab: string
  expiresAt: number
}

/**
 * Heartbeat lease over the sync channel — the fallback when `navigator.locks`
 * is unavailable, and the `storage`-fallback lock.
 *
 * `reliable: false` on purpose: messages and timers can double-grant under
 * clock skew or a frozen background tab. Callers that need real mutual
 * exclusion act on `reliable` (writes fail closed; single-flight degrades).
 */
export function createLeaseLocks(
  channel: ChannelAdapter,
  options: LeaseLockOptions = {}
): LockAdapter {
  const tabId = options.tabId ?? getTabId()
  const leaseMs = options.leaseMs ?? 3_000
  const heartbeatMs = options.heartbeatMs ?? 1_000

  const held = new Map<string, Held>()
  const others = new Map<string, Other>()
  const waiters = new Map<string, Waiter[]>()
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let seq = 0

  const postClaim = (lock: string, released: boolean) => {
    seq += 1
    const message: SyncMessage = {
      p: PROTOCOL_VERSION,
      tab: tabId,
      at: Date.now(),
      seq,
      t: 'claim',
      lock,
      ...(released ? { released: true } : {}),
    }
    channel.post(message)
  }

  const cleanupWaiter = (waiter: Waiter) => {
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
  }

  const clearExpiryTimer = (lock: string) => {
    const timer = expiryTimers.get(lock)
    if (timer) {
      clearTimeout(timer)
      expiryTimers.delete(lock)
    }
  }

  const activeOther = (lock: string): boolean => {
    const other = others.get(lock)
    if (!other) return false
    if (Date.now() >= other.expiresAt) {
      others.delete(lock)
      clearExpiryTimer(lock)
      return false
    }
    return true
  }

  const scheduleExpiry = (lock: string) => {
    clearExpiryTimer(lock)
    const other = others.get(lock)
    if (!other) return
    const delay = Math.max(0, other.expiresAt - Date.now())
    const timer = setTimeout(() => {
      expiryTimers.delete(lock)
      if (!activeOther(lock)) drain(lock)
    }, delay)
    const unrefable = timer as unknown as { unref?: () => void }
    if (typeof unrefable.unref === 'function') unrefable.unref()
    expiryTimers.set(lock, timer)
  }

  const grant = (name: string): LockHandle => {
    let released = false
    const handle: LockHandle = {
      name,
      release() {
        if (released) return
        released = true
        const current = held.get(name)
        if (!current || current.handle !== handle) return
        clearInterval(current.timer)
        held.delete(name)
        postClaim(name, true)
        drain(name)
      },
    }

    const timer = setInterval(() => postClaim(name, false), heartbeatMs)
    const unrefable = timer as unknown as { unref?: () => void }
    if (typeof unrefable.unref === 'function') unrefable.unref()
    held.set(name, { handle, timer })
    postClaim(name, false)
    return handle
  }

  const drain = (name: string) => {
    if (held.has(name) || activeOther(name)) return
    const queue = waiters.get(name)
    if (!queue?.length) return
    const waiter = queue.shift()!
    cleanupWaiter(waiter)
    waiter.resolve(grant(name))
  }

  channel.subscribe((message) => {
    if (!isSyncMessage(message)) return
    if (message.p !== PROTOCOL_VERSION) return
    if (message.t !== 'claim') return
    if (message.tab === tabId) return
    const name = message.lock

    if (message.released) {
      const other = others.get(name)
      if (other?.tab === message.tab) {
        others.delete(name)
        clearExpiryTimer(name)
        drain(name)
      }
      return
    }

    // Another tab is claiming or refreshing this lock. Record its lease; a
    // local holder keeps its own grant (the lease is advisory by definition).
    if (held.has(name)) return
    others.set(name, { tab: message.tab, expiresAt: Date.now() + leaseMs })
    scheduleExpiry(name)
  })

  return {
    reliable: false,
    kind: 'lease',
    acquire(name: string, opts: LockAcquireOptions = {}) {
      if (opts.signal?.aborted) return Promise.resolve(null)

      const free =
        !held.has(name) &&
        !activeOther(name) &&
        !(waiters.get(name)?.length)

      if (opts.ifAvailable) {
        return Promise.resolve(free ? grant(name) : null)
      }
      if (free) return Promise.resolve(grant(name))

      return new Promise<LockHandle | null>((resolve) => {
        const queue = waiters.get(name) ?? []
        const waiter: Waiter = { resolve, signal: opts.signal }
        if (opts.signal) {
          waiter.onAbort = () => {
            const index = queue.indexOf(waiter)
            if (index >= 0) queue.splice(index, 1)
            cleanupWaiter(waiter)
            resolve(null)
          }
          opts.signal.addEventListener('abort', waiter.onAbort, { once: true })
        }
        queue.push(waiter)
        waiters.set(name, queue)
      })
    },
  }
}
