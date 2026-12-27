/**
 * The failure vocabulary shared with the rest of the family.
 *
 * A write lost to another tab is not a timeout or a network failure: it is the
 * transport-agnostic `aborted` kind with `locked: true` and the holder's tab id,
 * so UI can say "this checkout is already running in another tab". When the
 * lock adapter cannot guarantee mutual exclusion, writes fail closed with
 * `unavailable` rather than running unprotected.
 */

export type SyncErrorKind = 'aborted' | 'unavailable'

export type SyncLockedError = Error & {
  kind: 'aborted'
  locked: true
  holder: string
}

export type SyncUnavailableError = Error & {
  kind: 'unavailable'
  lock?: string
}

export function createLockedError(
  holder: string,
  message = `The operation is already running in another tab (${holder})`
): SyncLockedError {
  const error = new Error(message) as SyncLockedError
  error.name = 'SyncError'
  error.kind = 'aborted'
  error.locked = true
  error.holder = holder
  return error
}

export function createUnavailableError(
  lock?: string,
  message = lock
    ? `Cannot guarantee exclusivity for "${lock}" without a reliable lock adapter`
    : 'Cannot guarantee exclusivity without a reliable lock adapter'
): SyncUnavailableError {
  const error = new Error(message) as SyncUnavailableError
  error.name = 'SyncError'
  error.kind = 'unavailable'
  if (lock !== undefined) error.lock = lock
  return error
}
