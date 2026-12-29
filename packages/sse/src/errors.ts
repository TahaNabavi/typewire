import { RichError } from '@tahanabavi/typefetch'

export function idleTimeoutError(endpointId: string, idleTimeoutMs: number) {
  return new RichError({
    message: `[sse] Stream "${endpointId}" idle for ${idleTimeoutMs}ms`,
    kind: 'deadline_exceeded',
    code: 'SSE_IDLE_TIMEOUT',
  })
}

export function cancelledError(endpointId: string) {
  return new RichError({
    message: `[sse] Stream "${endpointId}" aborted`,
    kind: 'cancelled',
    code: 'SSE_ABORTED',
  })
}

export function exhaustedError(
  endpointId: string,
  attempts: number,
  cause: unknown
) {
  const detail =
    cause instanceof Error
      ? cause.message
      : cause
        ? String(cause)
        : 'stream dropped'
  return new RichError({
    message: `[sse] Stream "${endpointId}" failed after ${attempts}: ${detail}`,
    kind: 'unavailable',
    code: 'SSE_RETRY_EXHAUSTED',
  })
}

export function wrongContentTypeError(
  endpointId: string,
  received: string | null
) {
  return new RichError({
    message: `[sse] Stream "${endpointId}" expected text/event-stream, got ${received ?? 'none'}`,
    kind: 'internal',
    code: 'SSE_BAD_CONTENT_TYPE',
  })
}

export function isEventStream(res: Response): boolean {
  const raw = res.headers.get('content-type')
  if (!raw) return false
  return raw.split(';')[0]?.trim().toLowerCase() === 'text/event-stream'
}
