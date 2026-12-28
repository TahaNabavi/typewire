import type { SyncMessage } from '../protocol'

/**
 * The one transport seam. A channel moves `SyncMessage`s between tabs; it
 * does not interpret them, does not require a browser, and is replaceable in
 * tests with `createMemoryChannel()`.
 */
export interface ChannelAdapter {
  post(message: SyncMessage): void
  subscribe(handler: (message: SyncMessage) => void): () => void
  close(): void
  /** Optional label for diagnostics and default-adapter selection. */
  readonly kind?: 'broadcast' | 'storage' | 'memory' | 'noop'
}
