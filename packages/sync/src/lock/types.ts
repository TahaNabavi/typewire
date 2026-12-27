export type LockMode = 'exclusive' | 'shared'

export interface LockAcquireOptions {
  mode?: LockMode
  signal?: AbortSignal
  /** Never wait: resolve `null` if someone else holds the lock. */
  ifAvailable?: boolean
}

export interface LockHandle {
  release(): void
  readonly name: string
}

/**
 * The second seam: mutual exclusion. A lease built over messages and timers
 * can double-grant under clock skew or a frozen background tab, so every
 * adapter declares whether it can actually guarantee exclusivity.
 */
export interface LockAdapter {
  /**
   * Resolves when held. `null` means someone else has it and you said not to
   * wait, or the wait was aborted during teardown.
   */
  acquire(name: string, opts?: LockAcquireOptions): Promise<LockHandle | null>
  /** `false` when the implementation cannot guarantee mutual exclusion. */
  readonly reliable: boolean
  readonly kind?: 'web-locks' | 'lease' | 'memory' | 'noop'
}
