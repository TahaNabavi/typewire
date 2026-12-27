import { isSyncMessage, type SyncMessage } from '../protocol'
import { createNoopChannel } from './memory'
import type { ChannelAdapter } from './types'

/** Minimal storage surface, structural so Node tests need no DOM lib. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

/** Minimal window surface for the `storage` event. */
export interface StorageEventTargetLike {
  addEventListener(
    type: 'storage',
    listener: (event: StorageEventLike) => void
  ): void
  removeEventListener(
    type: 'storage',
    listener: (event: StorageEventLike) => void
  ): void
}

export type StorageEventLike = {
  key: string | null
  newValue: string | null
}

export interface StorageChannelOptions {
  name?: string
  /** Override the localStorage key. */
  storageKey?: string
  /** Injectable, for tests or a non-browser storage implementation. */
  storage?: StorageLike
  target?: StorageEventTargetLike
  serialize?: (message: SyncMessage) => string
  deserialize?: (raw: string) => unknown
}

/**
 * `storage` event fallback for browsers without `BroadcastChannel`.
 *
 * Only JSON survives localStorage, so `Date`/`Map`/`Set` are lossy here — the
 * optional `serialize`/`deserialize` pair is the escape hatch. The storage
 * event never fires in the writing tab, which is exactly the cross-tab
 * delivery shape we want.
 */
export function createStorageChannel(
  options: StorageChannelOptions = {}
): ChannelAdapter {
  const g = globalThis as {
    localStorage?: StorageLike
    window?: StorageEventTargetLike
  }
  const storage = options.storage ?? g.localStorage
  const target = options.target ?? g.window
  if (!storage || !target?.addEventListener) return createNoopChannel()

  const key =
    options.storageKey ?? `typewire-sync:${options.name ?? 'default'}`
  const serialize =
    options.serialize ?? ((message: SyncMessage) => JSON.stringify(message))
  const deserialize =
    options.deserialize ??
    ((raw: string): unknown => {
      try {
        return JSON.parse(raw)
      } catch {
        return undefined
      }
    })

  const handlers = new Set<(message: SyncMessage) => void>()
  let listening = false
  let closed = false

  const onStorage = (event: StorageEventLike) => {
    if (closed || event.key !== key || !event.newValue) return
    const parsed = deserialize(event.newValue)
    if (!isSyncMessage(parsed)) return
    for (const handler of [...handlers]) handler(parsed)
  }

  const ensureListener = () => {
    if (listening || closed) return
    target.addEventListener('storage', onStorage)
    listening = true
  }

  const maybeStopListener = () => {
    if (!listening || handlers.size > 0) return
    target.removeEventListener('storage', onStorage)
    listening = false
  }

  return {
    kind: 'storage',
    post(message) {
      if (closed) return
      try {
        storage.setItem(key, serialize(message))
      } catch {
        // Quota / private-mode storage failures drop the frame, not the app.
      }
    },
    subscribe(handler) {
      if (closed) return () => {}
      handlers.add(handler)
      ensureListener()
      return () => {
        handlers.delete(handler)
        maybeStopListener()
      }
    },
    close() {
      if (closed) return
      closed = true
      handlers.clear()
      if (listening) {
        target.removeEventListener('storage', onStorage)
        listening = false
      }
    },
  }
}
