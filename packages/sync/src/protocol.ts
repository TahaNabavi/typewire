/**
 * The wire protocol every channel adapter carries.
 *
 * Versioned on purpose: two tabs running different builds of an app must not
 * adopt each other's cache values. A message whose protocol or app version does
 * not match the local one is dropped, never negotiated and never applied.
 */
export const PROTOCOL_VERSION = 1 as const

export type SyncEnvelope = {
  /** Protocol version; a mismatch is dropped, never adopted. */
  p: typeof PROTOCOL_VERSION
  /** The consumer's own version, with the same mismatch rule as `p`. */
  app?: string
  /** Per-tab id, minted once. */
  tab: string
  /** The origin's timestamp — see rule 1 (time, not arrival order). */
  at: number
  /** Per-tab counter; breaks `at` ties. */
  seq: number
}

export type SyncBody =
  | { t: 'data'; key: string; id: string; data: unknown }
  | { t: 'hint'; key: string; id: string }
  | { t: 'invalidate'; ids: string[] }
  | { t: 'remove'; key: string; id: string }
  | { t: 'claim'; lock: string; released?: boolean }
  | {
      t: 'result'
      lock: string
      ok: boolean
      data?: unknown
      error?: unknown
    }
  | { t: 'leader'; state: 'claimed' | 'released' }
  | { t: 'user'; topic: string; payload: unknown }

export type SyncMessage = SyncEnvelope & SyncBody

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Structural guard used by every adapter before dispatching a message.
 *
 * Deliberately does not pin `p` to the local version: a future protocol's
 * message can still be structurally valid, and the tab-sync layer drops it by
 * version so that rule lives in one place instead of four adapters.
 */
export function isSyncMessage(value: unknown): value is SyncMessage {
  if (!isRecord(value)) return false
  if (typeof value.p !== 'number') return false
  if (typeof value.tab !== 'string' || value.tab.length === 0) return false
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return false
  if (typeof value.seq !== 'number' || !Number.isFinite(value.seq))
    return false
  if (value.app !== undefined && typeof value.app !== 'string') return false

  switch (value.t) {
    case 'data':
      return (
        typeof value.key === 'string' &&
        typeof value.id === 'string' &&
        'data' in value
      )
    case 'hint':
      return typeof value.key === 'string' && typeof value.id === 'string'
    case 'invalidate':
      return (
        Array.isArray(value.ids) &&
        value.ids.every((id) => typeof id === 'string')
      )
    case 'remove':
      return typeof value.key === 'string' && typeof value.id === 'string'
    case 'claim':
      return (
        typeof value.lock === 'string' &&
        (value.released === undefined || typeof value.released === 'boolean')
      )
    case 'result':
      return typeof value.lock === 'string' && typeof value.ok === 'boolean'
    case 'leader':
      return value.state === 'claimed' || value.state === 'released'
    case 'user':
      return typeof value.topic === 'string'
    default:
      return false
  }
}
