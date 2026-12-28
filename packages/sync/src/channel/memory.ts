import { isSyncMessage, type SyncMessage } from '../protocol'
import type { ChannelAdapter } from './types'

/**
 * In-process channel hub for tests: N simulated tabs in one Node process.
 *
 * Each `connect()` returns an endpoint bound to one simulated tab. Posting on
 * one endpoint synchronously delivers to every *other* endpoint, matching
 * `BroadcastChannel`'s no-self-delivery rule.
 */
export interface MemoryChannelHub {
  connect(): ChannelAdapter
  /** Number of currently open endpoints. */
  size(): number
  /** Every message posted through the hub, in order; useful for assertions. */
  getMessages(): readonly SyncMessage[]
  clearMessages(): void
}

type Endpoint = {
  handlers: Set<(message: SyncMessage) => void>
  closed: boolean
}

export function createMemoryChannel(): MemoryChannelHub {
  const endpoints = new Set<Endpoint>()
  const messages: SyncMessage[] = []

  return {
    connect(): ChannelAdapter {
      const endpoint: Endpoint = { handlers: new Set(), closed: false }
      endpoints.add(endpoint)

      return {
        kind: 'memory',
        post(message: SyncMessage) {
          if (endpoint.closed) return
          if (!isSyncMessage(message)) return
          messages.push(message)
          for (const other of [...endpoints]) {
            if (other === endpoint || other.closed) continue
            for (const handler of [...other.handlers]) handler(message)
          }
        },
        subscribe(handler) {
          if (endpoint.closed) return () => {}
          endpoint.handlers.add(handler)
          return () => {
            endpoint.handlers.delete(handler)
          }
        },
        close() {
          if (endpoint.closed) return
          endpoint.closed = true
          endpoint.handlers.clear()
          endpoints.delete(endpoint)
        },
      }
    },
    size: () => endpoints.size,
    getMessages: () => [...messages],
    clearMessages: () => {
      messages.length = 0
    },
  }
}

/**
 * No-op channel: the SSR / Node-without-browser fallback and the last row of
 * the environment table. Nothing throws and the tab behaves as if it were
 * alone, which on the server it is.
 */
export function createNoopChannel(): ChannelAdapter {
  return {
    kind: 'noop',
    post() {},
    subscribe() {
      return () => {}
    },
    close() {},
  }
}
