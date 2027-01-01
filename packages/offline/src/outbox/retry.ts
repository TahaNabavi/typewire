export interface RetryPolicy {
  maxAttempts: number
  delayFor(attempt: number): number
}

export function resolveRetryPolicy(options: {
  maxAttempts?: number
  retryDelay?: number | ((attempt: number) => number)
  maxRetryDelay?: number
}): RetryPolicy {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 8)
  const cap = options.maxRetryDelay ?? 30_000
  const custom = options.retryDelay
  const base = typeof custom === 'number' ? Math.max(0, custom) : 1_000
  return {
    maxAttempts,
    delayFor:
      typeof custom === 'function'
        ? (attempt) => Math.max(0, custom(attempt))
        : (attempt) => Math.min(cap, base * 2 ** (attempt - 1)),
  }
}
