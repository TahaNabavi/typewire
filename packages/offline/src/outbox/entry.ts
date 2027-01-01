import type {
  AnyQuerySource,
  InferInput,
  InferOutput,
} from '@tahanabavi/typefetch-query-core'

import type { ErrorKind } from '../errors'
import type { SourcesInput } from '../pattern'
import type { StorageAdapter } from '../storage/types'

export type OutboxEntryState = 'pending' | 'sending' | 'dead'

/**
 * A cache write that travels with a queued mutation so the optimistic state
 * survives a reload instead of evaporating while the write is still pending.
 */
export interface OptimisticPatch {
  key: string
  endpointId: string
  input: unknown
  data: unknown
}

/** An entry in the durable queue. `id` is also the `Idempotency-Key`. */
export interface OutboxEntry {
  id: string
  queue: string
  endpointId: string
  input: unknown
  optimistic?: OptimisticPatch[]
  state: OutboxEntryState
  attempts: number
  createdAt: number
  lastError?: { kind: ErrorKind; message: string }
}

/** The builder handed to `enqueue(..., { optimistic })`. */
export interface OutboxDraft {
  patch<E extends AnyQuerySource>(
    endpoint: E,
    input: InferInput<E>,
    data:
      | InferOutput<E>
      | ((previous: InferOutput<E> | undefined) => InferOutput<E>)
  ): void
}

export interface EnqueueOptions {
  optimistic?: (draft: OutboxDraft) => void | Promise<void>
}

export type ConflictDecision = 'retry' | 'drop' | { replace: unknown }

/**
 * The subset of `typewire-sync`'s `TabSync` the outbox consumes. Structural on
 * purpose: the peer is optional, so an app with no sync package can still
 * queue writes, and importing this type never pulls sync into the bundle.
 */
export interface OutboxTabs {
  readonly reliable: boolean
  readonly leader: {
    isLeader(): boolean
    whenLeader(fn: () => void): () => void
  }
  emit?(topic: string, payload?: unknown): void
  on?<T = unknown>(
    topic: string,
    handler: (payload: T, meta?: unknown) => void
  ): () => void
}

export interface OutboxOptions {
  /** Endpoint lookup used when replaying from storage: a resolver or `api.modules`. */
  sources?: SourcesInput
  /** Injectable storage seam; defaults to the best available adapter. */
  storage?: StorageAdapter
  /** `typewire-sync` tabs; makes exactly one tab drain and refuses on unreliable locks. */
  tabs?: OutboxTabs
  /** Pattern map from endpoint id to serial queue name. Default `default`. */
  queues?: Record<string, string>
  /** Failure budget before an entry becomes `dead`. Default 8. */
  maxAttempts?: number
  /** Called once when an entry is dead-lettered (never for a dropped conflict). */
  onDead?: (entry: OutboxEntry) => void | Promise<void>
  /** Consulted for terminal failure kinds instead of wedging the queue. */
  onConflict?: (
    entry: OutboxEntry,
    error: unknown
  ) => ConflictDecision | Promise<ConflictDecision>
  /** Storage namespace; also separates per-user queues. */
  namespace?: string
  /** Retry delay in ms, or a function of the failed attempt count. */
  retryDelay?: number | ((attempt: number) => number)
  /** Cap for the default exponential backoff. Default 30 000 ms. */
  maxRetryDelay?: number
  /**
   * Online probe. Defaults to `navigator.onLine` when present, otherwise
   * online. `online` events are used as a wake-up alongside this probe.
   */
  probe?: () => boolean | Promise<boolean>
  /** Clock seam, mostly for tests. Defaults to `Date.now`. */
  now?: () => number
}

export interface DrainResult {
  succeeded: number
  failed: number
  dead: number
  dropped: number
  replaced: number
  skipped?: 'unreliable' | 'not-leader' | 'offline' | 'closed'
}

export function emptyDrainResult(skipped?: DrainResult['skipped']): DrainResult {
  return {
    succeeded: 0,
    failed: 0,
    dead: 0,
    dropped: 0,
    replaced: 0,
    ...(skipped ? { skipped } : {}),
  }
}

export function isOutboxEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<OutboxEntry>
  return (
    typeof entry.id === 'string' &&
    typeof entry.queue === 'string' &&
    typeof entry.endpointId === 'string' &&
    (entry.state === 'pending' ||
      entry.state === 'sending' ||
      entry.state === 'dead') &&
    typeof entry.attempts === 'number'
  )
}
