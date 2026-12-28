import { isSyncMessage, type SyncMessage } from '../protocol'
import { createNoopChannel } from './memory'
import type { ChannelAdapter } from './types'

export interface BroadcastChannelOptions {
  /** Consumer/app namespace; becomes part of the channel name. */
  name?: string
  /** Override the full channel name when you need a custom namespace. */
  channelName?: string
}

/**
 * `BroadcastChannel` adapter. Structured clone keeps `Date`, `Map` and `Set`
 * intact, and delivery is same-origin only — the browser's boundary, not ours.
 */
export function createBroadcastChannel(
  options: BroadcastChannelOptions = {}
): ChannelAdapter {
  const Ctor = (globalThis as { BroadcastChannel?: typeof BroadcastChannel })
    .BroadcastChannel
  if (typeof Ctor !== 'function') return createNoopChannel()

  const name = options.channelName ?? `typewire-sync:${options.name ?? 'default'}`
  let channel: BroadcastChannel
  try {
    channel = new Ctor(name)
  } catch {
    return createNoopChannel()
  }

  const handlers = new Set<(message: SyncMessage) => void>()
  let closed = false

  channel.onmessage = (event: MessageEvent) => {
    if (closed) return
    const data: unknown = event.data
    if (!isSyncMessage(data)) return
    for (const handler of [...handlers]) handler(data)
  }

  return {
    kind: 'broadcast',
    post(message) {
      if (closed) return
      try {
        channel.postMessage(message)
      } catch {
        // Structured-clone failure (e.g. a function in user payload) must not
        // take down the app; the message is dropped like any undeliverable frame.
      }
    },
    subscribe(handler) {
      if (closed) return () => {}
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    close() {
      if (closed) return
      closed = true
      handlers.clear()
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // Already closed.
      }
    },
  }
}
