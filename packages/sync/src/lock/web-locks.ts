import { createNoopLocks } from './memory'
import type { LockAdapter, LockHandle } from './types'

type LockManagerLike = {
  request(
    name: string,
    options: {
      mode?: 'exclusive' | 'shared'
      signal?: AbortSignal
      ifAvailable?: boolean
    },
    callback: (lock: { name: string } | null) => unknown
  ): Promise<unknown>
}

function getLockManager(): LockManagerLike | undefined {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as { locks?: LockManagerLike })
      : undefined
  return nav?.locks
}

/** Whether this environment has a reliable Web Locks implementation. */
export function hasWebLocks(): boolean {
  return typeof getLockManager()?.request === 'function'
}

/**
 * `navigator.locks` adapter. The browser releases a held lock automatically
 * when the tab dies, so leader failover and wedged-holder recovery need no
 * heartbeat. `reliable: true`.
 */
export function createWebLocks(): LockAdapter {
  const locks = getLockManager()
  if (!locks?.request) return createNoopLocks()

  return {
    reliable: true,
    kind: 'web-locks',
    acquire(name, opts = {}) {
      const requestOptions: {
        mode?: 'exclusive' | 'shared'
        signal?: AbortSignal
        ifAvailable?: boolean
      } = {}
      if (opts.mode) requestOptions.mode = opts.mode
      if (opts.signal) requestOptions.signal = opts.signal
      if (opts.ifAvailable) requestOptions.ifAvailable = true

      return new Promise<LockHandle | null>((resolve, reject) => {
        let settled = false
        locks
          .request(name, requestOptions, (lock) => {
            if (!lock) {
              if (!settled) {
                settled = true
                resolve(null)
              }
              return
            }

            let releaseInner!: () => void
            const held = new Promise<void>((resolveHeld) => {
              releaseInner = resolveHeld
            })

            let released = false
            const handle: LockHandle = {
              name,
              release() {
                if (released) return
                released = true
                releaseInner()
              },
            }
            if (!settled) {
              settled = true
              resolve(handle)
            }
            // Hold the Web Lock until the caller releases the handle.
            return held
          })
          .catch((error: unknown) => {
            if (settled) return
            settled = true
            if (
              error &&
              typeof error === 'object' &&
              (error as { name?: string }).name === 'AbortError'
            ) {
              resolve(null)
            } else {
              reject(error)
            }
          })
      })
    },
  }
}
