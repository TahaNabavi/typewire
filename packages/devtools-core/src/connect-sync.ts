import type { InspectorBridge } from './bridge'
import type {
  InspectorEvent,
  SyncEventLike,
  SyncLike,
  SyncMessageLike,
} from './types'

/**
 * Feed a sync layer's cross-tab activity into a bridge.
 *
 * Both `createTabSync` and `syncQueryClient` expose the same `instrument` seam
 * as the transport clients, so attaching sync to the timeline is one call:
 *
 * ```ts
 * connectTypeFetch(api, bridge, { tab: sync.tabs.tabId })
 * connectSync(sync, bridge)
 * ```
 *
 * The connector types the sync object structurally, so devtools-core still
 * imports neither typewire-sync nor query-core. Every row carries `source:
 * "sync"`, the emitting `tab`, and tags describing the action (mirror / hint /
 * lock / leader / policy outcome) so the panel can render them beside the call.
 */
export function connectSync(
  sync: SyncLike,
  bridge: InspectorBridge
): () => void {
  let seq = 0
  const nextId = () => `sync-${(seq += 1)}`
  const record = (event: InspectorEvent) => bridge.record(event)

  return sync.instrument({
    on: (event) => {
      if (event.type === 'message') {
        const message = event.message
        const mapped = mapMessage(event.direction, message)
        const tags = new Set<string>([mapped.directionTag, message.t, ...mapped.tags])
        if (event.direction === 'in') tags.add(`from:${message.tab}`)
        record({
          source: 'sync',
          kind: mapped.kind,
          id: nextId(),
          label: mapped.label,
          ts: event.ts,
          payload: message,
          tab: event.tab,
          tags: [...tags],
          meta: {
            direction: event.direction,
            messageType: message.t,
          },
        })
        return
      }

      if (event.type === 'leader') {
        const tags = new Set<string>([
          'leader',
          event.leader ? 'elected' : 'released',
        ])
        record({
          source: 'sync',
          kind: 'leader',
          id: nextId(),
          label: event.name,
          ts: event.ts,
          payload: { name: event.name, leader: event.leader },
          tab: event.tab,
          tags: [...tags],
        })
        return
      }

      const tags = new Set<string>([
        event.kind,
        event.policy,
        event.outcome,
      ])
      if (event.from !== undefined) tags.add(`from:${event.from}`)
      if (event.holder !== undefined) tags.add(`holder:${event.holder}`)
      const failed = event.outcome === 'locked' || event.outcome === 'unavailable'
      record({
        source: 'sync',
        kind: event.outcome,
        id: nextId(),
        label: event.endpointId,
        ts: event.ts,
        payload: failed
          ? {
              message:
                event.outcome === 'locked'
                  ? `another tab holds the lock${event.holder ? ` (${event.holder})` : ''}`
                  : 'lock adapter is unreliable; write refused',
              kind: event.outcome,
              endpointId: event.endpointId,
              key: event.key,
              holder: event.holder,
            }
          : {
              endpointId: event.endpointId,
              key: event.key,
              kind: event.kind,
              policy: event.policy,
              outcome: event.outcome,
              from: event.from,
            },
        tab: event.tab,
        tags: [...tags],
        meta: {
          kind: failed ? event.outcome : event.kind,
          policy: event.policy,
          outcome: event.outcome,
        },
      })
    },
  })
}

function mapMessage(
  direction: 'out' | 'in',
  message: SyncMessageLike
): { kind: string; label: string; directionTag: string; tags: string[] } {
  const directionTag = direction === 'in' ? 'inbound' : 'outbound'
  switch (message.t) {
    case 'data':
      return {
        kind: 'mirror',
        label: message.id ?? message.key ?? 'data',
        directionTag,
        tags: ['mirror'],
      }
    case 'hint':
      return {
        kind: 'hint',
        label: message.id ?? message.key ?? 'hint',
        directionTag,
        tags: ['hint'],
      }
    case 'invalidate':
      return {
        kind: 'invalidate',
        label: message.ids?.join(', ') || 'invalidate',
        directionTag,
        tags: ['invalidate'],
      }
    case 'remove':
      return {
        kind: 'remove',
        label: message.id ?? message.key ?? 'remove',
        directionTag,
        tags: ['remove'],
      }
    case 'claim':
      return {
        kind: 'lock',
        label: message.lock ?? 'lock',
        directionTag,
        tags: ['lock', message.released ? 'released' : 'claimed'],
      }
    case 'result':
      return {
        kind: 'result',
        label: message.lock ?? 'result',
        directionTag,
        tags: ['lock', message.ok ? 'ok' : 'error'],
      }
    case 'leader':
      return {
        kind: 'leader',
        label: 'leader',
        directionTag,
        tags: ['leader', message.state ?? 'leader'],
      }
    case 'user':
      return {
        kind: 'topic',
        label: message.topic ?? 'topic',
        directionTag,
        tags: ['topic'],
      }
  }
}

// Keep the event union referenced so a change to the structural type is a
// compile error here rather than a silent mismatch in the mapping above.
export type SyncConnectorEvent = SyncEventLike
