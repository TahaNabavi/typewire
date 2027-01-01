/**
 * The transport-agnostic failure taxonomy, mirrored structurally from
 * typefetch so this package needs no runtime import from it. The outbox decides
 * retry versus conflict on `kind`, never on a status code.
 */
export type ErrorKind =
  | 'cancelled'
  | 'invalid_argument'
  | 'deadline_exceeded'
  | 'not_found'
  | 'already_exists'
  | 'permission_denied'
  | 'unauthenticated'
  | 'resource_exhausted'
  | 'failed_precondition'
  | 'aborted'
  | 'out_of_range'
  | 'unimplemented'
  | 'internal'
  | 'unavailable'
  | 'data_loss'
  | 'network'
  | 'validation'
  | 'unknown'

export function errorKindOf(error: unknown): ErrorKind {
  if (error && typeof error === 'object') {
    const kind = (error as { kind?: unknown }).kind
    if (typeof kind === 'string' && kind.length > 0) return kind as ErrorKind
    if ((error as { name?: unknown }).name === 'AbortError') return 'cancelled'
  }
  return 'unknown'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Terminal kinds consult `onConflict` instead of wedging the queue. Anything
 * else is retryable — an unclassified failure must never be dropped silently.
 */
export function isTerminalKind(kind: ErrorKind): boolean {
  return (
    kind === 'invalid_argument' ||
    kind === 'permission_denied' ||
    kind === 'not_found' ||
    kind === 'already_exists'
  )
}
