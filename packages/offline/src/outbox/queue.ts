import {
  buildQueryKey,
  resolveSourceId,
  type AnyQuerySource,
  type FetchGate,
  type InferInput,
  type QueryClient,
} from '@tahanabavi/typefetch-query-core'

import { errorKindOf, errorMessage, isTerminalKind } from '../errors'
import {
  createSourceLookup,
  resolveMappedName,
  type SourceLookup,
} from '../pattern'
import { createDefaultStorage, safeSet } from '../storage/quota'
import type { StorageAdapter } from '../storage/types'
import {
  emptyDrainResult,
  isOutboxEntry,
  type ConflictDecision,
  type DrainResult,
  type EnqueueOptions,
  type OptimisticPatch,
  type OutboxDraft,
  type OutboxEntry,
  type OutboxOptions,
} from './entry'
import { resolveRetryPolicy } from './retry'

export const DEFAULT_QUEUE = 'default'
const WAKE_TOPIC = 'typewire-offline:wake'

export interface Outbox {
  /** Resolves after stored entries are loaded, recovered and their patches reapplied. */
  ready: Promise<void>
  /**
   * Queue a mutation explicitly. The returned entry's `id` is also its
   * `Idempotency-Key`; `drain()` passes it as `{ idempotencyKey }` to the
   * endpoint when a source is invoked.
   */
  enqueue<E extends AnyQuerySource>(
    endpoint: E,
    input: InferInput<E>,
    options?: EnqueueOptions
  ): Promise<OutboxEntry>
  /** Drain every queue once, leader-only when `tabs` is provided. */
  drain(): Promise<DrainResult>
  /** Every stored entry, including dead ones, oldest first. */
  entries(): Promise<OutboxEntry[]>
  /** Drop dead entries from storage. */
  clearDead(): Promise<void>
  /** Restore the previous gate, detach listeners and stop timers. */
  close(): void
}

let idCounter = 0

function makeEntryId(timestamp: number): string {
  return `${timestamp.toString(36)}-${(idCounter += 1).toString(36)}-${Math.random()
    .toString(36)
    .slice(2)}`
}

function compareEntries(a: OutboxEntry, b: OutboxEntry): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)
}

type EventTarget = {
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export function createOutbox(
  client: QueryClient,
  options: OutboxOptions = {}
): Outbox {
  const namespace = options.namespace ?? 'typewire-offline'
  const cachePrefix = `${namespace}:cache:`
  const outboxPrefix = `${namespace}:outbox:`
  const storage: StorageAdapter =
    options.storage ?? createDefaultStorage({ namespace })
  const policy = resolveRetryPolicy(options)
  const now = options.now ?? (() => Date.now())
  const lookup: SourceLookup = createSourceLookup(options.sources, client)
  const { tabs, onDead, onConflict, queues } = options
  const events = globalThis as unknown as EventTarget
  const probe =
    options.probe ??
    (() => !(typeof navigator !== 'undefined' && navigator.onLine === false))

  let closed = false
  let booted = false
  let draining: Promise<DrainResult> | null = null
  let drainAgain = false
  let ready!: Promise<void>
  const retryAt = new Map<string, number>()
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()
  const cleanups: Array<() => void> = []

  const entryKey = (id: string): string => `${outboxPrefix}${id}`
  const failBackground = (error: unknown): void => {
    console.error('[typewire-offline] outbox error', error)
  }

  const readEntries = async (): Promise<OutboxEntry[]> => {
    const keys = await storage.keys(outboxPrefix)
    const values = await Promise.all(keys.map((key) => storage.get<unknown>(key)))
    return values.filter(isOutboxEntry).sort(compareEntries)
  }
  // Single-key writes are atomic per adapter; avoiding an outer transaction
  // leaves quota recovery free to evict cache keys after a failed write even
  // where a failed IDBTransaction can no longer be used.
  const writeEntry = (entry: OutboxEntry): Promise<void> =>
    safeSet(storage, entryKey(entry.id), entry, cachePrefix)
  const deleteEntry = (id: string): Promise<void> =>
    storage.delete(entryKey(id))

  const rollbackPatches = (entry: OutboxEntry): void => {
    if (!entry.optimistic?.length) return
    const keys = new Set(entry.optimistic.map((patch) => patch.key))
    client.invalidateQueries({ predicate: ({ key }) => keys.has(key) })
  }
  const isOnline = async (): Promise<boolean> => {
    try {
      return Boolean(await probe())
    } catch {
      return false
    }
  }

  let scheduleDrain: () => void = () => undefined

  const processQueue = async (
    initial: OutboxEntry[],
    result: DrainResult
  ): Promise<void> => {
    const entries = initial.slice().sort(compareEntries)
    let index = 0
    const dead = async (
      entry: OutboxEntry,
      lastError: NonNullable<OutboxEntry['lastError']>
    ): Promise<void> => {
      const saved: OutboxEntry = { ...entry, state: 'dead', lastError }
      await writeEntry(saved)
      retryAt.delete(saved.id)
      rollbackPatches(saved)
      try {
        await onDead?.(saved)
      } catch (error) {
        console.error('[typewire-offline] onDead threw', error)
      }
      result.dead += 1
      index += 1
    }
    while (index < entries.length) {
      if (closed) return
      if (tabs && (!tabs.reliable || !tabs.leader.isLeader())) return

      const current = entries[index]
      if (!current) return
      const due = retryAt.get(current.id)
      if (due !== undefined && now() < due) return
      retryAt.delete(current.id)

      const source = lookup(current.endpointId)
      if (!source) {
        await dead(
          { ...current, attempts: current.attempts + 1 },
          {
            kind: 'not_found',
            message: `No source resolves endpoint "${current.endpointId}"`,
          }
        )
        continue
      }

      if (current.state !== 'sending') {
        await writeEntry({ ...current, state: 'sending' })
      }
      try {
        const invoke = source as unknown as (
          input: unknown,
          callOptions?: unknown
        ) => Promise<unknown>
        await invoke(current.input, { idempotencyKey: current.id })
        await deleteEntry(current.id)
        result.succeeded += 1
        index += 1
        continue
      } catch (error) {
        const kind = errorKindOf(error)
        const attempts = current.attempts + 1
        const lastError = { kind, message: errorMessage(error) }
        const failedEntry: OutboxEntry = {
          ...current,
          state: 'pending',
          attempts,
          lastError,
        }
        result.failed += 1

        if (isTerminalKind(kind)) {
          if (!onConflict) {
            await dead(failedEntry, lastError)
            continue
          }
          let decision: ConflictDecision
          try {
            decision = await onConflict(failedEntry, error)
          } catch (conflictError) {
            const info = {
              kind: errorKindOf(conflictError),
              message: errorMessage(conflictError),
            }
            await dead({ ...failedEntry, lastError: info }, info)
            continue
          }
          if (decision === 'drop') {
            await deleteEntry(failedEntry.id)
            retryAt.delete(failedEntry.id)
            rollbackPatches(failedEntry)
            result.dropped += 1
            index += 1
            continue
          }
          if (
            typeof decision === 'object' &&
            decision !== null &&
            'replace' in decision
          ) {
            failedEntry.input = decision.replace
            result.replaced += 1
          } else if (decision !== 'retry') {
            await dead(failedEntry, lastError)
            continue
          }
        }

        if (attempts >= policy.maxAttempts) {
          await dead(failedEntry, lastError)
          continue
        }
        await writeEntry(failedEntry)
        entries[index] = failedEntry
        const delay = policy.delayFor(attempts)
        if (delay <= 0) continue
        retryAt.set(failedEntry.id, now() + delay)
        const timer = setTimeout(() => {
          retryTimers.delete(timer)
          scheduleDrain()
        }, delay)
        const unrefable = timer as unknown as { unref?: () => void }
        if (typeof unrefable.unref === 'function') unrefable.unref()
        retryTimers.add(timer)
        return
      }
    }
  }

  const drainInternal = async (): Promise<DrainResult> => {
    if (closed) return emptyDrainResult('closed')
    if (tabs && !tabs.reliable) return emptyDrainResult('unreliable')
    if (tabs && !tabs.leader.isLeader()) return emptyDrainResult('not-leader')
    if (!(await isOnline())) return emptyDrainResult('offline')
    if (draining) {
      drainAgain = true
      return draining
    }

    const run = (async () => {
      const result = emptyDrainResult()
      const groups = new Map<string, OutboxEntry[]>()
      for (const entry of await readEntries()) {
        if (entry.state === 'dead') continue
        const group = groups.get(entry.queue)
        if (group) group.push(entry)
        else groups.set(entry.queue, [entry])
      }
      await Promise.all(
        [...groups.values()].map((group) => processQueue(group, result))
      )
      return result
    })()
    draining = run.finally(() => {
      draining = null
      if (drainAgain && !closed) {
        drainAgain = false
        scheduleDrain()
      }
    })
    return draining
  }

  scheduleDrain = (): void => {
    if (closed || !booted) return
    if (tabs && (!tabs.reliable || !tabs.leader.isLeader())) return
    queueMicrotask(() => {
      if (!closed && booted) void drainInternal().catch(failBackground)
    })
  }

  const createEntry = (input: {
    endpointId: string
    input: unknown
    optimistic?: OptimisticPatch[]
  }): OutboxEntry => {
    const createdAt = now()
    return {
      id: makeEntryId(createdAt),
      queue: resolveMappedName(input.endpointId, queues, DEFAULT_QUEUE),
      endpointId: input.endpointId,
      input: input.input,
      ...(input.optimistic?.length ? { optimistic: input.optimistic } : {}),
      state: 'pending',
      attempts: 0,
      createdAt,
    }
  }

  const saveNewEntry = async (entry: OutboxEntry): Promise<void> => {
    await ready
    await writeEntry(entry)
    if (closed) return
    if (tabs?.reliable) tabs.emit?.(WAKE_TOPIC, { at: now() })
    scheduleDrain()
  }

  const enqueue = async <E extends AnyQuerySource>(
    endpoint: E,
    input: InferInput<E>,
    enqueueOptions: EnqueueOptions = {}
  ): Promise<OutboxEntry> => {
    const endpointId = resolveSourceId(endpoint)
    const patches: OptimisticPatch[] = []
    if (enqueueOptions.optimistic) {
      const draft: OutboxDraft = {
        patch(target, targetInput, data) {
          const targetId = resolveSourceId(target)
          const previous = client.getQueryData(target, targetInput)
          const next =
            typeof data === 'function'
              ? (data as (p: typeof previous) => typeof previous)(previous)
              : (data as typeof previous)
          client.setQueryData(target, targetInput, next as never)
          patches.push({
            key: buildQueryKey(targetId, targetInput),
            endpointId: targetId,
            input: targetInput,
            data: next,
          })
        },
      }
      await enqueueOptions.optimistic(draft)
    }
    const entry = createEntry({
      endpointId,
      input,
      ...(patches.length ? { optimistic: patches } : {}),
    })
    await saveNewEntry(entry)
    return entry
  }

  // --- gate seam -------------------------------------------------------------
  const previousGate = client.getGate()
  const runGate: FetchGate = (ctx, run) =>
    previousGate ? previousGate(ctx, run) : run()
  const installedGate: FetchGate = async (ctx, run) => {
    if (closed || ctx.kind !== 'mutation') return runGate(ctx, run)
    if (!(await isOnline())) {
      await saveNewEntry(
        createEntry({ endpointId: ctx.endpointId, input: ctx.input })
      )
      return undefined
    }
    try {
      return await runGate(ctx, run)
    } catch (error) {
      if (errorKindOf(error) !== 'network') throw error
      await saveNewEntry(
        createEntry({ endpointId: ctx.endpointId, input: ctx.input })
      )
      return undefined
    }
  }
  client.setGate(installedGate)

  // --- boot ------------------------------------------------------------------
  ready = (async () => {
    for (const entry of await readEntries()) {
      if (closed) return
      if (entry.state === 'sending') {
        // A crash between "sent" and "acknowledged" leaves `sending` on disk;
        // it is replayed on boot, and the idempotency key is the server's cue.
        await writeEntry({ ...entry, state: 'pending' })
      }
      if (entry.state === 'pending') {
        for (const patch of entry.optimistic ?? []) {
          const source = lookup(patch.endpointId)
          if (source) {
            client.setQueryData(
              source,
              patch.input as never,
              patch.data as never
            )
          }
        }
      }
    }
    if (closed) return
    booted = true

    if (tabs) {
      if (tabs.reliable) {
        cleanups.push(
          tabs.leader.whenLeader(() => {
            scheduleDrain()
          })
        )
      }
      if (tabs.on) {
        cleanups.push(
          tabs.on(WAKE_TOPIC, () => {
            scheduleDrain()
          })
        )
      }
    }
    if (typeof events.addEventListener === 'function') {
      const onOnline = (): void => {
        scheduleDrain()
      }
      events.addEventListener('online', onOnline)
      cleanups.push(() => events.removeEventListener?.('online', onOnline))
    }
    scheduleDrain()
  })()

  return {
    ready,
    enqueue,
    async drain() {
      await ready
      return drainInternal()
    },
    async entries() {
      await ready
      return readEntries()
    },
    async clearDead() {
      await ready
      await storage.transaction(async (tx) => {
        for (const key of await tx.keys(outboxPrefix)) {
          const entry = await tx.get<unknown>(key)
          if (isOutboxEntry(entry) && entry.state === 'dead') {
            await tx.delete(key)
          }
        }
      })
    },
    close() {
      if (closed) return
      closed = true
      booted = false
      for (const timer of retryTimers) clearTimeout(timer)
      retryTimers.clear()
      for (const cleanup of cleanups.splice(0)) cleanup()
      if (client.getGate() === installedGate) client.setGate(previousGate)
    },
  }
}
