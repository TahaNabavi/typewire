/**
 * The `@tahanabavi/typewire-sync/query` entry: the query-core binding.
 *
 * Attaches cross-tab mirroring, single-flight reads and write locks to an
 * existing `QueryClient` through the engine's `gate` seam and cache event bus.
 * Nothing wraps or forks the query pipeline, and contracts are untouched.
 */
import type {
  AnyQuerySource,
  FetchGate,
  GateContext,
  QueryClient,
  QueryCacheEvent,
} from '@tahanabavi/typefetch-query-core'

import type { ChannelAdapter } from './channel/types'
import { createLockedError, createUnavailableError } from './errors'
import type {
  SyncGateOutcome,
  SyncInstrumentationHook,
} from './instrument'
import type { LockAdapter } from './lock/types'
import {
  effectivePolicy,
  type PolicyMap,
  type SyncPolicy,
} from './policy'
import type { SyncMessage } from './protocol'
import { createSync, type TabSync } from './tab-sync'

export interface SyncQueryOptions {
  /** Consumer namespace, also the default channel/leadership name. */
  name?: string
  /** Consumer version; mismatched tabs drop each other's messages. */
  app?: string
  /** Endpoint patterns that never cross the channel. */
  exclude?: readonly string[]
  /** Per-endpoint policies; exact → `"module.*"` → `"*"`. */
  policy?: PolicyMap
  /** Payload budget for mirrored values. Over it, `data` degrades to `hint`. */
  maxPayloadBytes?: number
  /** How long a waiter waits for a holder's result before doing the work. */
  takeoverAfter?: number
  /** Injectable channel seam. */
  channel?: ChannelAdapter
  /** Injectable lock seam. */
  locks?: LockAdapter
  /** Per-tab id override, mostly for deterministic tests. */
  tab?: string
}

export interface QuerySync {
  close(): void
  /** The underlying primitives, for leader/emit/lock access. */
  readonly tabs: TabSync
  /** Whether the lock adapter guarantees mutual exclusion. */
  readonly reliable: boolean
  /** Observe messages, gate decisions and leader transitions. */
  instrument(hook: SyncInstrumentationHook): () => void
}

type ResultOutcome = {
  ok: boolean
  data?: unknown
  error?: unknown
  from?: string
}

type ResultWaiter = {
  resolve: (outcome: ResultOutcome | 'timeout') => void
  timer: ReturnType<typeof setTimeout>
}

type ReceivedMeta = {
  at: number
  seq: number
  tab: string
}

const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024
const DEFAULT_TAKEOVER_AFTER = 5_000
const SYNC_ERROR_TAG = '__syncError'

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const unrefable = timer as unknown as { unref?: () => void }
  if (typeof unrefable.unref === 'function') unrefable.unref()
}

function encodedSize(value: unknown): number {
  try {
    const json = JSON.stringify(value)
    if (json === undefined) return 0
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(json).length
    }
    const maybeBuffer = (globalThis as { Buffer?: { byteLength(s: string, enc?: string): number } })
      .Buffer
    if (maybeBuffer) return maybeBuffer.byteLength(json, 'utf8')
    return json.length * 2
  } catch {
    // Functions, cycles and BigInt cannot be mirrored; treat them as over budget
    // so they degrade to a hint instead of failing the post.
    return Number.POSITIVE_INFINITY
  }
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    const out: Record<string, unknown> = {
      [SYNC_ERROR_TAG]: true,
      name: error.name,
      message: error.message,
    }
    for (const key of Object.keys(error)) {
      out[key] = (error as unknown as Record<string, unknown>)[key]
    }
    return out
  }
  return error
}

function deserializeError(value: unknown): unknown {
  if (
    value &&
    typeof value === 'object' &&
    (value as Record<string, unknown>)[SYNC_ERROR_TAG]
  ) {
    const {
      [SYNC_ERROR_TAG]: _tag,
      name,
      message,
      ...rest
    } = value as Record<string, unknown>
    const error = new Error(typeof message === 'string' ? message : 'Sync error')
    if (typeof name === 'string') error.name = name
    Object.assign(error, rest)
    return error
  }
  return value
}

/**
 * Attach cross-tab sync to an existing query client.
 *
 * Tier 1 is one line: `syncQueryClient(client)`. Tier 2 declares the policy map
 * at the setup site beside `relations`; contracts stay untouched.
 */
export function syncQueryClient(
  client: QueryClient,
  options: SyncQueryOptions = {}
): QuerySync {
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES
  const takeoverAfter = options.takeoverAfter ?? DEFAULT_TAKEOVER_AFTER

  const { tabs, runtime } = createSync({
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.app !== undefined ? { app: options.app } : {}),
    ...(options.exclude !== undefined ? { exclude: options.exclude } : {}),
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
    ...(options.channel !== undefined ? { channel: options.channel } : {}),
    ...(options.locks !== undefined ? { locks: options.locks } : {}),
    ...(options.tab !== undefined ? { tab: options.tab } : {}),
  })

  const recordGate = (fields: {
    kind: 'query' | 'mutation'
    endpointId: string
    key?: string
    policy: ReturnType<typeof effectivePolicy>
    outcome: SyncGateOutcome
    from?: string
    holder?: string
  }) => {
    runtime.emitEvent({
      type: 'gate',
      tab: runtime.tabId,
      ts: Date.now(),
      ...fields,
    })
  }

  const policyConfig = {
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
    ...(options.exclude !== undefined ? { exclude: options.exclude } : {}),
  }

  const policyFor = (id: string, kind: 'query' | 'mutation') =>
    effectivePolicy(id, policyConfig, kind)

  /** key → the origin's `dataUpdatedAt` last sent or adopted for this key. */
  const lastSent = new Map<string, number>()
  /** key → the last inbound envelope accepted, for tie-breaking by seq/tab. */
  const receivedMeta = new Map<string, ReceivedMeta>()
  /** keys whose invalidated state was already announced outward. */
  const invalidatedSeen = new Set<string>()
  const waiters = new Map<string, Set<ResultWaiter>>()
  let applyingInbound = false
  let closed = false

  const postValue = (
    key: string,
    id: string,
    data: unknown,
    at: number,
    forceHint = false
  ) => {
    if (closed || data === undefined) return
    const hintOnly = forceHint || encodedSize(data) > maxPayloadBytes
    if (hintOnly) {
      runtime.post({ t: 'hint', key, id }, at)
    } else {
      runtime.post({ t: 'data', key, id, data }, at)
    }
  }

  const waitForResult = (
    lock: string,
    timeoutMs: number
  ): Promise<ResultOutcome | 'timeout'> =>
    new Promise((resolve) => {
      let set = waiters.get(lock)
      if (!set) {
        set = new Set()
        waiters.set(lock, set)
      }
      const waiter: ResultWaiter = {
        resolve,
        timer: setTimeout(() => {
          const current = waiters.get(lock)
          if (current) {
            current.delete(waiter)
            if (current.size === 0) waiters.delete(lock)
          }
          resolve('timeout')
        }, timeoutMs),
      }
      unrefTimer(waiter.timer)
      set.add(waiter)
    })

  const clearWaiters = () => {
    for (const [lock, set] of [...waiters.entries()]) {
      for (const waiter of [...set]) {
        clearTimeout(waiter.timer)
        waiter.resolve('timeout')
      }
      waiters.delete(lock)
    }
  }

  const settleWaiters = (lock: string, outcome: ResultOutcome) => {
    const set = waiters.get(lock)
    if (!set?.size) return
    waiters.delete(lock)
    for (const waiter of [...set]) {
      clearTimeout(waiter.timer)
      waiter.resolve(outcome)
    }
  }

  const applyHintToLocal = (
    key: string,
    endpointId: string,
    policy: SyncPolicy,
    from?: string
  ) => {
    if (policy === 'local') return
    const localQuery = client.cache.get(key)
    if (!localQuery) return
    lastSent.set(
      key,
      Math.max(lastSent.get(key) ?? 0, localQuery.getState().dataUpdatedAt)
    )
    applyingInbound = true
    try {
      client.invalidateQueries({
        predicate: ({ key: queryKey }) => queryKey === key,
      })
    } finally {
      applyingInbound = false
    }
    recordGate({
      kind: 'query',
      endpointId,
      key,
      policy,
      outcome: 'hinted',
      ...(from !== undefined ? { from } : {}),
    })
  }

  const handleData = (message: Extract<SyncMessage, { t: 'data' }>) => {
    const policy = policyFor(message.id, 'query')
    if (policy === 'local') return
    const localQuery = client.cache.get(message.key)
    // A message for an endpoint/key this tab has never mounted is dropped:
    // there is no cache entry to update anyway.
    if (!localQuery) return
    // A hint-only endpoint must never adopt a value just because another tab
    // (perhaps with a looser policy) broadcast one; invalidate instead and let
    // this tab fetch under its own credentials.
    if (policy === 'hint') {
      applyHintToLocal(message.key, message.id, policy, message.tab)
      return
    }

    const localAt = localQuery.getState().dataUpdatedAt
    const meta = receivedMeta.get(message.key)
    if (message.at !== localAt) {
      if (message.at < localAt) return
    } else {
      const prevSeq = meta && meta.at === message.at ? meta.seq : -1
      const prevTab = meta && meta.at === message.at ? meta.tab : ''
      if (message.seq !== prevSeq) {
        if (message.seq < prevSeq) return
      } else if (!(message.tab > prevTab)) {
        return
      }
    }

    const source: AnyQuerySource | undefined = client.resolveSource(message.id)
    if (!source) return

    receivedMeta.set(message.key, {
      at: message.at,
      seq: message.seq,
      tab: message.tab,
    })
    // Record the origin's timestamp before writing: the cache `updated` event
    // caused by the adopt then carries `dataUpdatedAt === at`, which is not
    // greater than `lastSent`, so the outbound mirror does not re-broadcast it.
    lastSent.set(
      message.key,
      Math.max(lastSent.get(message.key) ?? 0, message.at)
    )

    applyingInbound = true
    try {
      client.setQueryData(source, localQuery.input, message.data, {
        updatedAt: message.at,
      })
    } finally {
      applyingInbound = false
    }
    recordGate({
      kind: 'query',
      endpointId: message.id,
      key: message.key,
      policy,
      outcome: 'adopted',
      from: message.tab,
    })
  }

  const handleHint = (message: Extract<SyncMessage, { t: 'hint' }>) => {
    const policy = policyFor(message.id, 'query')
    applyHintToLocal(message.key, message.id, policy, message.tab)
  }

  const handleInvalidate = (
    message: Extract<SyncMessage, { t: 'invalidate' }>
  ) => {
    const ids = message.ids.filter((id) => policyFor(id, 'query') !== 'local')
    if (ids.length === 0) return

    for (const query of client.cache.find({ endpointId: ids })) {
      lastSent.set(
        query.key,
        Math.max(lastSent.get(query.key) ?? 0, query.getState().dataUpdatedAt)
      )
    }
    applyingInbound = true
    try {
      client.invalidateQueries({ endpointId: ids })
    } finally {
      applyingInbound = false
    }
    for (const id of ids) {
      recordGate({
        kind: 'query',
        endpointId: id,
        policy: policyFor(id, 'query'),
        outcome: 'invalidated',
        from: message.tab,
      })
    }
  }

  const handleRemove = (
    message: Extract<SyncMessage, { t: 'remove' }>
  ) => {
    if (policyFor(message.id, 'query') === 'local') return
    const localQuery = client.cache.get(message.key)
    if (!localQuery) return

    lastSent.delete(message.key)
    receivedMeta.delete(message.key)
    invalidatedSeen.delete(message.key)
    applyingInbound = true
    try {
      client.removeQueries({
        endpointId: message.id,
        predicate: ({ key }) => key === message.key,
      })
    } finally {
      applyingInbound = false
    }
    recordGate({
      kind: 'query',
      endpointId: message.id,
      key: message.key,
      policy: policyFor(message.id, 'query'),
      outcome: 'removed',
      from: message.tab,
    })
  }

  const unsubscribeMessages = runtime.onMessage((message) => {
    switch (message.t) {
      case 'data':
        handleData(message)
        return
      case 'hint':
        handleHint(message)
        return
      case 'invalidate':
        handleInvalidate(message)
        return
      case 'remove':
        handleRemove(message)
        return
      case 'result':
        settleWaiters(message.lock, {
          ok: message.ok,
          data: message.data,
          error: message.error,
          from: message.tab,
        })
        return
      default:
        return
    }
  })

  const unsubscribeCache = client.subscribe((event: QueryCacheEvent) => {
    if (applyingInbound || closed) return

    if (event.type === 'updated') {
      const policy = policyFor(event.endpointId, 'query')
      if (policy === 'local') return
      const { key, endpointId, state } = event

      if (policy === 'mirror' || policy === 'hint') {
        const last = lastSent.get(key) ?? 0
        if (
          state.dataUpdatedAt > last &&
          state.fetchStatus === 'idle' &&
          state.data !== undefined
        ) {
          lastSent.set(key, state.dataUpdatedAt)
          postValue(
            key,
            endpointId,
            state.data,
            state.dataUpdatedAt,
            policy === 'hint'
          )
        }
      }

      if (state.isInvalidated) {
        if (!invalidatedSeen.has(key)) {
          invalidatedSeen.add(key)
          if (policy === 'hint') {
            runtime.post({ t: 'hint', key, id: endpointId }, Date.now())
          } else if (policy === 'mirror' || policy === 'single-flight') {
            runtime.post({ t: 'invalidate', ids: [endpointId] })
          }
        }
      } else {
        invalidatedSeen.delete(key)
      }
      return
    }

    if (event.type === 'removed') {
      // Rule 2: GC is local bookkeeping; only an explicit removal crosses.
      if (event.reason !== 'explicit') return
      if (policyFor(event.endpointId, 'query') === 'local') return
      runtime.post({ t: 'remove', key: event.key, id: event.endpointId })
    }
  })

  const previousGate = client.getGate()
  const runLocal = (ctx: GateContext, run: () => Promise<unknown>) =>
    previousGate ? previousGate(ctx, run) : run()

  const runSingleFlight = async (
    ctx: GateContext,
    run: () => Promise<unknown>
  ): Promise<unknown> => {
    const lock = `q:${ctx.key}`
    // An unreliable lock adapter degrades to a plain local fetch: a duplicate
    // read is a cost, not a correctness bug.
    if (!runtime.reliable) {
      recordGate({
        kind: 'query',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'single-flight',
        outcome: 'ran',
      })
      return run()
    }

    const handle = await runtime.locks.acquire(lock, { ifAvailable: true })
    if (handle) {
      runtime.claim(lock, false)
      recordGate({
        kind: 'query',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'single-flight',
        outcome: 'ran',
      })
      try {
        const data = await run()
        runtime.post({ t: 'result', lock, ok: true, data })
        // The normal data message too, when it fits the budget. Over budget,
        // the result message is enough for waiters; sending a hint here would
        // make them refetch and defeat single-flight.
        if (data !== undefined && encodedSize(data) <= maxPayloadBytes) {
          const at = Date.now()
          lastSent.set(ctx.key, Math.max(lastSent.get(ctx.key) ?? 0, at))
          postValue(ctx.key, ctx.endpointId, data, at)
        }
        return data
      } catch (error) {
        runtime.post({
          t: 'result',
          lock,
          ok: false,
          error: serializeError(error),
        })
        throw error
      } finally {
        runtime.claim(lock, true)
        handle.release()
      }
    }

    const outcome = await waitForResult(lock, takeoverAfter)
    if (outcome === 'timeout') {
      recordGate({
        kind: 'query',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'single-flight',
        outcome: 'timeout',
      })
      return run()
    }
    if (outcome.ok) {
      recordGate({
        kind: 'query',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'single-flight',
        outcome: 'adopted',
        ...(outcome.from !== undefined ? { from: outcome.from } : {}),
      })
      return outcome.data
    }
    throw deserializeError(outcome.error)
  }

  const runLockedWrite = async (
    ctx: GateContext,
    run: () => Promise<unknown>,
    mode: 'exclusive' | 'queue' | 'adopt'
  ): Promise<unknown> => {
    const lock = `m:${ctx.key}`
    if (!runtime.reliable) {
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: mode,
        outcome: 'unavailable',
      })
      throw createUnavailableError(lock)
    }

    if (mode === 'exclusive') {
      const handle = await runtime.locks.acquire(lock, { ifAvailable: true })
      if (!handle) {
        const holder = runtime.getHolder(lock) ?? 'unknown'
        recordGate({
          kind: 'mutation',
          endpointId: ctx.endpointId,
          key: ctx.key,
          policy: 'exclusive',
          outcome: 'locked',
          holder,
        })
        throw createLockedError(holder)
      }
      runtime.claim(lock, false)
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'exclusive',
        outcome: 'ran',
      })
      try {
        return await run()
      } finally {
        runtime.claim(lock, true)
        handle.release()
      }
    }

    if (mode === 'queue') {
      const handle = await runtime.locks.acquire(lock)
      if (!handle) {
        recordGate({
          kind: 'mutation',
          endpointId: ctx.endpointId,
          key: ctx.key,
          policy: 'queue',
          outcome: 'unavailable',
        })
        throw createUnavailableError(lock)
      }
      runtime.claim(lock, false)
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'queue',
        outcome: 'ran',
      })
      try {
        return await run()
      } finally {
        runtime.claim(lock, true)
        handle.release()
      }
    }

    // adopt: one tab runs, the rest resolve with its result.
    const handle = await runtime.locks.acquire(lock, { ifAvailable: true })
    if (handle) {
      runtime.claim(lock, false)
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'adopt',
        outcome: 'ran',
      })
      try {
        const data = await run()
        runtime.post({ t: 'result', lock, ok: true, data })
        return data
      } catch (error) {
        runtime.post({
          t: 'result',
          lock,
          ok: false,
          error: serializeError(error),
        })
        throw error
      } finally {
        runtime.claim(lock, true)
        handle.release()
      }
    }

    const outcome = await waitForResult(lock, takeoverAfter)
    if (outcome === 'timeout') {
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'adopt',
        outcome: 'timeout',
      })
      return run()
    }
    if (outcome.ok) {
      recordGate({
        kind: 'mutation',
        endpointId: ctx.endpointId,
        key: ctx.key,
        policy: 'adopt',
        outcome: 'adopted',
        ...(outcome.from !== undefined ? { from: outcome.from } : {}),
      })
      return outcome.data
    }
    throw deserializeError(outcome.error)
  }

  const installedGate: FetchGate = async (ctx, run) => {
    const local = () => runLocal(ctx, run)
    const policy = policyFor(ctx.endpointId, ctx.kind)
    if (policy === 'local') return local()

    if (ctx.kind === 'query') {
      if (policy !== 'single-flight') return local()
      return runSingleFlight(ctx, local)
    }

    switch (policy) {
      case 'exclusive':
      case 'queue':
      case 'adopt':
        return runLockedWrite(ctx, local, policy)
      default:
        return local()
    }
  }

  client.setGate(installedGate)

  const close = () => {
    if (closed) return
    closed = true
    unsubscribeCache()
    unsubscribeMessages()
    clearWaiters()
    if (client.getGate() === installedGate) {
      client.setGate(previousGate)
    }
    tabs.close()
  }

  return {
    close,
    tabs,
    instrument: tabs.instrument,
    get reliable() {
      return tabs.reliable
    },
  }
}
