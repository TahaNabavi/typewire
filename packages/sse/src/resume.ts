import type { SseEndpointFields, SseRetryOptions } from './types'

/**
 * Retry arithmetic for a dropped stream
 * =====================================
 * Kept out of `stream.ts` so the timing policy is testable on its own. The
 * server's `retry:` field wins when it sent one, because that is what the field
 * is for; otherwise the attempt index drives exponential backoff, capped at
 * `maxBackoffMs`.
 */

export type ResolvedSseRetry = Required<SseRetryOptions>

export const DEFAULT_SSE_RETRY: ResolvedSseRetry = {
  maxAttempts: 5,
  backoffMs: 1000,
  maxBackoffMs: 30_000,
}

export function resolveSseRetry(
  endpoint: Pick<SseEndpointFields, 'retry'>,
  transportRetry?: SseRetryOptions
): ResolvedSseRetry {
  return {
    maxAttempts:
      endpoint.retry?.maxAttempts ??
      transportRetry?.maxAttempts ??
      DEFAULT_SSE_RETRY.maxAttempts,
    backoffMs:
      endpoint.retry?.backoffMs ??
      transportRetry?.backoffMs ??
      DEFAULT_SSE_RETRY.backoffMs,
    maxBackoffMs:
      endpoint.retry?.maxBackoffMs ??
      transportRetry?.maxBackoffMs ??
      DEFAULT_SSE_RETRY.maxBackoffMs,
  }
}

/**
 * Delay before reconnect attempt `attemptIndex` (0-based).
 *
 * A server-supplied `retry:` is already the interval it asked for, so it is
 * used as-is (still capped by `maxBackoffMs`); client backoff doubles per
 * attempt: `backoffMs * 2^attemptIndex`.
 */
export function retryDelayMs(
  attemptIndex: number,
  retry: ResolvedSseRetry,
  serverRetryMs?: number
): number {
  const cap = Math.max(0, retry.maxBackoffMs)
  const delay = serverRetryMs ?? retry.backoffMs * 2 ** attemptIndex
  return Math.min(Math.max(0, delay), cap)
}

/** Clone the request headers and add `Last-Event-ID` when one is known. */
export function resumedHeaders(
  headers: HeadersInit | undefined,
  lastEventId: string | undefined
): Headers {
  const next = new Headers(headers)
  if (lastEventId !== undefined) next.set('Last-Event-ID', lastEventId)
  return next
}
