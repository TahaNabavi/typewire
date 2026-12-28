import { createBroadcastChannel } from './channel/broadcast'
import {
  createMemoryChannel,
  createNoopChannel,
} from './channel/memory'
import { createStorageChannel } from './channel/storage'
import type { ChannelAdapter } from './channel/types'
import type {
  SyncInstrumentationHook,
  TabSyncEvent,
} from './instrument'
import {
  createLeader,
  type Leader,
  type LeaderController,
} from './leader'
import { createLeaseLocks } from './lock/lease'
import { createMemoryLocks, createNoopLocks } from './lock/memory'
import type {
  LockAcquireOptions,
  LockAdapter,
  LockHandle,
} from './lock/types'
import { createWebLocks, hasWebLocks } from './lock/web-locks'
import type { PolicyMap } from './policy'
import {
  isSyncMessage,
  PROTOCOL_VERSION,
  type SyncBody,
  type SyncMessage,
} from './protocol'
import { mintTabId } from './tab-id'

export interface TabSyncOptions {
  /** Consumer namespace; also names the default channel and leader lock. */
  name?: string
  /** Consumer's own version; a message with a different one is dropped. */
  app?: string
  /** Per-tab id override, mostly for deterministic tests. */
  tab?: string
  /** Injectable channel seam; defaults to the best browser adapter. */
  channel?: ChannelAdapter
  /** Injectable lock seam; defaults to Web Locks, lease, or no-op. */
  locks?: LockAdapter
  /** Endpoint patterns that never cross the channel. */
  exclude?: readonly string[]
  /** Endpoint policy map, used by the `./query` binding. */
  policy?: PolicyMap
}

export interface TabSyncLockOptions extends LockAcquireOptions {
  ifAvailable?: boolean
}

export interface TabSync {
  readonly name: string
  readonly tabId: string
  /** False means exclusivity is advisory here; branch on it if it matters. */
  readonly reliable: boolean
  /** Run `fn` while holding `name`; `null` when `ifAvailable` finds it busy. */
  lock<T>(
    name: string,
    fn: () => T | Promise<T>,
    opts?: TabSyncLockOptions
  ): Promise<T | null>
  /** Broadcast a user topic to the other tabs. */
  emit(topic: string, payload?: unknown): void
  /** Receive a user topic from the other tabs. Returns an unsubscribe. */
  on<T = unknown>(
    topic: string,
    handler: (payload: T, meta: SyncEnvelopeMeta) => void
  ): () => void
  readonly leader: Leader
  /**
   * Observe messages, gate decisions and leader transitions. Zero cost when
   * nobody is subscribed; returns an unsubscribe function.
   */
  instrument(hook: SyncInstrumentationHook): () => void
  close(): void
}

export type SyncEnvelopeMeta = {
  tab: string
  at: number
  seq: number
  app?: string
}

/**
 * The internal runtime both `createTabSync` (Tier 3) and `syncQueryClient`
 * (the `./query` entry) share. Not re-exported from the package root.
 */
export interface SyncRuntime {
  readonly name: string
  readonly app: string | undefined
  readonly tabId: string
  readonly channel: ChannelAdapter
  readonly locks: LockAdapter
  readonly reliable: boolean
  post(body: SyncBody, at?: number): SyncMessage
  onMessage(handler: (message: SyncMessage) => void): () => void
  emitEvent(event: TabSyncEvent): void
  getHolder(lock: string): string | undefined
  claim(lock: string, released?: boolean): void
  close(): void
}

type InternalLeader = LeaderController

function defaultChannel(name: string): ChannelAdapter {
  // SSR / Node without a window: behave as a single isolated tab.
  if (typeof window === 'undefined') return createNoopChannel()

  if (typeof BroadcastChannel !== 'undefined') {
    const channel = createBroadcastChannel({ name })
    if (channel.kind !== 'noop') return channel
  }
  if (typeof localStorage !== 'undefined') {
    const channel = createStorageChannel({ name })
    if (channel.kind !== 'noop') return channel
  }
  return createNoopChannel()
}

export function createSync(options: TabSyncOptions = {}): {
  tabs: TabSync
  runtime: SyncRuntime
  leader: Leader
} {
  const name = options.name ?? 'typewire-sync'
  const app = options.app
  const tabId = options.tab ?? mintTabId()

  const channel = options.channel ?? defaultChannel(name)

  let locks = options.locks
  if (!locks) {
    if (hasWebLocks()) {
      locks = createWebLocks()
    } else if (options.channel || channel.kind !== 'noop') {
      locks = createLeaseLocks(channel, { tabId })
    } else {
      locks = createNoopLocks()
    }
  }

  let seq = 0
  const messageHandlers = new Set<(message: SyncMessage) => void>()
  const eventHandlers = new Set<(event: TabSyncEvent) => void>()
  const holders = new Map<string, string>()
  let closed = false

  const emitEvent = (event: TabSyncEvent) => {
    for (const handler of [...eventHandlers]) {
      try {
        handler(event)
      } catch (error) {
        console.error('[typewire-sync] instrumentation handler threw', error)
      }
    }
  }

  const unsubscribeChannel = channel.subscribe((message) => {
    if (closed) return
    if (!isSyncMessage(message)) return
    // Protocol or app mismatch: dropped, never negotiated or adopted.
    if (message.p !== PROTOCOL_VERSION) return
    if (message.app !== app) return
    if (message.tab === tabId) return

    emitEvent({
      type: 'message',
      tab: tabId,
      ts: Date.now(),
      direction: 'in',
      message,
    })

    if (message.t === 'claim') {
      if (message.released) {
        if (holders.get(message.lock) === message.tab) {
          holders.delete(message.lock)
        }
      } else {
        holders.set(message.lock, message.tab)
      }
    }

    for (const handler of [...messageHandlers]) handler(message)
  })

  const runtime: SyncRuntime = {
    name,
    app,
    tabId,
    channel,
    get locks() {
      return locks!
    },
    get reliable() {
      return locks!.reliable
    },
    post(body, at = Date.now()) {
      seq += 1
      const message = {
        p: PROTOCOL_VERSION,
        ...(app !== undefined ? { app } : {}),
        tab: tabId,
        at,
        seq,
        ...body,
      } as SyncMessage
      channel.post(message)
      emitEvent({
        type: 'message',
        tab: tabId,
        ts: Date.now(),
        direction: 'out',
        message,
      })
      return message
    },
    onMessage(handler) {
      messageHandlers.add(handler)
      return () => {
        messageHandlers.delete(handler)
      }
    },
    emitEvent,
    getHolder(lock) {
      return holders.get(lock)
    },
    claim(lock, released = false) {
      if (closed) return
      runtime.post({
        t: 'claim',
        lock,
        ...(released ? { released: true } : {}),
      })
    },
    close() {
      if (closed) return
      closed = true
      messageHandlers.clear()
      eventHandlers.clear()
      unsubscribeChannel()
      channel.close()
    },
  }

  const internalLeader: InternalLeader = createLeader({
    name,
    locks: locks!,
    post: (body) => runtime.post(body),
    onChange: (leader) => {
      emitEvent({
        type: 'leader',
        tab: tabId,
        ts: Date.now(),
        name,
        leader,
      })
    },
  })

  const topics = new Map<
    string,
    Set<(payload: unknown, meta: SyncEnvelopeMeta) => void>
  >()

  runtime.onMessage((message) => {
    if (message.t !== 'user') return
    const handlers = topics.get(message.topic)
    if (!handlers?.size) return
    const meta: SyncEnvelopeMeta = {
      tab: message.tab,
      at: message.at,
      seq: message.seq,
      ...(message.app !== undefined ? { app: message.app } : {}),
    }
    for (const handler of [...handlers]) {
      try {
        handler(message.payload, meta)
      } catch (error) {
        console.error('[typewire-sync] topic handler threw', error)
      }
    }
  })

  const runWithLock = async <T>(
    lockName: string,
    fn: () => T | Promise<T>,
    opts: TabSyncLockOptions
  ): Promise<T | null> => {
    const { ifAvailable, mode, signal } = opts
    const acquireOpts: LockAcquireOptions = {}
    if (ifAvailable !== undefined) acquireOpts.ifAvailable = ifAvailable
    if (mode !== undefined) acquireOpts.mode = mode
    if (signal !== undefined) acquireOpts.signal = signal

    const handle: LockHandle | null = await runtime.locks.acquire(
      lockName,
      acquireOpts
    )
    if (!handle) return null

    runtime.claim(lockName, false)
    try {
      return await fn()
    } finally {
      runtime.claim(lockName, true)
      handle.release()
    }
  }

  const tabs: TabSync = {
    name,
    tabId,
    get reliable() {
      return runtime.reliable
    },
    lock(lockName, fn, opts = {}) {
      return runWithLock(lockName, fn, opts)
    },
    emit(topic, payload) {
      if (closed) return
      runtime.post({ t: 'user', topic, payload })
    },
    on(topic, handler) {
      if (closed) return () => {}
      let set = topics.get(topic)
      if (!set) {
        set = new Set()
        topics.set(topic, set)
      }
      set.add(handler as (payload: unknown, meta: SyncEnvelopeMeta) => void)
      return () => {
        set!.delete(handler as (payload: unknown, meta: SyncEnvelopeMeta) => void)
        if (set!.size === 0) topics.delete(topic)
      }
    },
    leader: internalLeader,
    instrument(hook) {
      if (closed || !hook.on) return () => {}
      const handler = hook.on
      eventHandlers.add(handler)
      return () => {
        eventHandlers.delete(handler)
      }
    },
    close() {
      if (closed) return
      internalLeader.close()
      topics.clear()
      runtime.close()
    },
  }

  return { tabs, runtime, leader: tabs.leader }
}

/** Tier 3: the primitives with no query engine anywhere. */
export function createTabSync(options: TabSyncOptions = {}): TabSync {
  return createSync(options).tabs
}

export {
  createMemoryChannel,
  createMemoryLocks,
  createNoopChannel,
  createNoopLocks,
  createBroadcastChannel,
  createStorageChannel,
  createWebLocks,
  createLeaseLocks,
}
export type { ChannelAdapter, LockAdapter, LockHandle }
