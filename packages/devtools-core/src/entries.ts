import type { InspectorEntry, InspectorEvent, InspectorProgress } from './types'

/**
 * Collapse a flat event log into one row per call.
 *
 * A pure function rather than state on the bridge: the panel re-derives rows
 * from whatever slice of the log it is showing, and the grouping stays testable
 * without a transport.
 *
 * `progress` is the bridge's separate latest-only snapshot
 * (`getProgressSnapshot()`), joined here by the same `${source}:${id}` key.
 * Optional, so a panel that does not render progress bars passes nothing and
 * behaves exactly as before.
 */
export function selectEntries(
  events: readonly InspectorEvent[],
  progress?: ReadonlyMap<string, InspectorProgress>
): InspectorEntry[] {
  const byKey = new Map<string, InspectorEntry>()
  const ordered: InspectorEntry[] = []

  for (const event of events) {
    const key = `${event.source}:${event.id}`
    let entry = byKey.get(key)
    if (!entry) {
      entry = {
        key,
        source: event.source,
        id: event.id,
        label: event.label,
        status: 'info',
        startedAt: event.ts,
        events: [],
      }
      byKey.set(key, entry)
      ordered.push(entry)
    }
    entry.events.push(event)
    // Only the opening event carries the wire, so the first one to name it wins
    // for the whole row rather than the last.
    if (entry.transport === undefined && event.transport !== undefined) {
      entry.transport = event.transport
    }
    if (entry.tab === undefined && event.tab !== undefined) {
      entry.tab = event.tab
    }
    if (event.tags?.length) {
      const existing = entry.tags ? [...entry.tags] : []
      const seen = new Set(existing)
      for (const tag of event.tags) {
        if (seen.has(tag)) continue
        seen.add(tag)
        existing.push(tag)
      }
      entry.tags = existing
    }
    apply(entry, event)
  }

  if (progress?.size) {
    for (const entry of ordered) {
      const tick = progress.get(entry.key)
      if (tick) entry.progress = tick
    }
  }

  return ordered
}

function apply(entry: InspectorEntry, event: InspectorEvent): void {
  switch (event.kind) {
    // typefetch
    case 'start':
      entry.status = 'pending'
      entry.input = event.payload
      entry.startedAt = event.ts
      return
    case 'success':
      entry.status = 'success'
      entry.output = event.payload
      entry.durationMs = event.durationMs
      return
    case 'error':
    case 'frame_error':
      entry.status = 'error'
      entry.error = event.payload
      entry.durationMs = event.durationMs ?? entry.durationMs
      // Read from `meta` rather than off `payload`, so a connector decides what
      // counts as the normalized kind for its transport and this stays a
      // transport-agnostic hoist.
      if (typeof event.meta?.kind === 'string')
        entry.errorKind = event.meta.kind
      return

    // typesocket
    case 'outbound':
      // A frame with no ack declared has nothing left to wait for, so it is
      // complete on send rather than perpetually pending.
      entry.status = event.meta?.expectsAck ? 'pending' : 'info'
      entry.input = event.payload
      entry.startedAt = event.ts
      return
    case 'ack':
      entry.status = 'success'
      entry.output = event.payload
      entry.durationMs = event.durationMs
      return
    case 'inbound':
      entry.status = 'info'
      entry.output = event.payload
      return
    case 'dropped':
      entry.status = 'dropped'
      return

    // sync layer: adopted values are a success with an output; locked and
    // unavailable writes are failures with a typed kind; the remaining
    // mirror/hint/lock/leader actions are informational and keep their payload.
    case 'adopted':
      entry.status = 'success'
      entry.output = event.payload
      return
    case 'locked':
    case 'unavailable':
      entry.status = 'error'
      entry.error = event.payload
      entry.errorKind =
        typeof event.meta?.kind === 'string' ? event.meta.kind : event.kind
      return
    case 'mirror':
    case 'hint':
    case 'invalidate':
    case 'remove':
    case 'lock':
    case 'result':
    case 'leader':
    case 'topic':
    case 'ran':
    case 'hinted':
    case 'invalidated':
    case 'removed':
    case 'timeout':
      entry.output = event.payload
      return

    default:
      // Lifecycle events (connect/disconnect/connect_error) and anything a
      // future source adds: recorded and shown, but they conclude nothing.
      return
  }
}
