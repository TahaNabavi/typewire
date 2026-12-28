import type { LockAdapter, LockHandle } from './lock/types'
import type { SyncBody } from './protocol'

export interface Leader {
  isLeader(): boolean
  /** Runs once in exactly one tab; immediately if this tab is already leader. */
  whenLeader(fn: () => void): () => void
  subscribe(listener: (isLeader: boolean) => void): () => void
}

export type LeaderController = Leader & { close(): void }

export interface LeaderOptions {
  name: string
  locks: LockAdapter
  post: (body: SyncBody) => void
  /** Called with the local tab's leader state on every transition. */
  onChange?: (leader: boolean) => void
}

/**
 * Leader election implemented by holding a lock forever.
 *
 * Web Locks release automatically when the holding tab dies, so failover needs
 * no heartbeat and no timeout. `whenLeader` still fires under an unreliable
 * adapter — in the worst case in two tabs — so exactly-once work checks
 * `reliable` and refuses, while wasteful-when-doubled work (a poll) proceeds.
 */
export function createLeader(options: LeaderOptions): LeaderController {
  const { name, locks, post, onChange } = options
  const lockName = `${name}/leader`
  const controller = new AbortController()
  const pending = new Set<() => void>()
  const listeners = new Set<(isLeader: boolean) => void>()

  let closed = false
  let leader = false
  let held: LockHandle | null = null

  const notify = (isLeader: boolean) => {
    for (const listener of [...listeners]) {
      try {
        listener(isLeader)
      } catch (error) {
        console.error('[typewire-sync] leader listener threw', error)
      }
    }
  }

  const promote = (handle: LockHandle) => {
    if (closed) {
      handle.release()
      return
    }
    held = handle
    leader = true
    post({ t: 'leader', state: 'claimed' })
    onChange?.(true)
    notify(true)
    for (const fn of [...pending]) {
      pending.delete(fn)
      try {
        fn()
      } catch (error) {
        console.error('[typewire-sync] whenLeader callback threw', error)
      }
    }
  }

  const election = locks.acquire(lockName, { signal: controller.signal })
  election.then(
    (handle) => {
      if (!handle) return
      promote(handle)
    },
    (error: unknown) => {
      if (!closed) {
        console.error('[typewire-sync] leader election failed', error)
      }
    }
  )

  return {
    isLeader: () => leader,
    whenLeader(fn) {
      if (closed) return () => {}
      if (leader) {
        try {
          fn()
        } catch (error) {
          console.error('[typewire-sync] whenLeader callback threw', error)
        }
        return () => {}
      }
      pending.add(fn)
      return () => {
        pending.delete(fn)
      }
    },
    subscribe(listener) {
      if (closed) return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close() {
      if (closed) return
      closed = true
      controller.abort()
      pending.clear()
      listeners.clear()
      if (leader) {
        leader = false
        post({ t: 'leader', state: 'released' })
        onChange?.(false)
        notify(false)
      }
      if (held) {
        const handle = held
        held = null
        handle.release()
      }
    },
  }
}
