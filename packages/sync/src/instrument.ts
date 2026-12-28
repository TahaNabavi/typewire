import type { SyncPolicy } from './policy'
import type { SyncMessage } from './protocol'

/**
 * What the sync layer reports to observers (devtools, logging, custom panels).
 *
 * This is the same shape the typefetch/typesocket `instrument` seam exposes:
 * an optional callback, zero cost when nobody is listening, and no dependency
 * on devtools-core. Every event carries the emitting tab id and a wall-clock
 * timestamp so a consumer can put it on a shared timeline.
 */
export type TabSyncEvent =
  | {
      type: 'message'
      tab: string
      ts: number
      direction: 'out' | 'in'
      message: SyncMessage
    }
  | {
      type: 'leader'
      tab: string
      ts: number
      name: string
      leader: boolean
    }
  | {
      type: 'gate'
      tab: string
      ts: number
      kind: 'query' | 'mutation'
      endpointId: string
      key?: string
      policy: SyncPolicy
      outcome: SyncGateOutcome
      /** The tab that produced the value/result this call adopted or waited on. */
      from?: string
      /** The tab holding a lock when an exclusive write was rejected. */
      holder?: string
    }

export type SyncGateOutcome =
  | 'ran'
  | 'adopted'
  | 'hinted'
  | 'invalidated'
  | 'removed'
  | 'locked'
  | 'unavailable'
  | 'timeout'

export interface SyncInstrumentationHook {
  on?: (event: TabSyncEvent) => void
}
