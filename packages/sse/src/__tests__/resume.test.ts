import {
  DEFAULT_SSE_RETRY,
  resolveSseRetry,
  resumedHeaders,
  retryDelayMs,
} from '../resume'

describe('SSE retry arithmetic', () => {
  it('prefers endpoint retry values, then transport defaults, then package defaults', () => {
    expect(
      resolveSseRetry(
        { retry: { maxAttempts: 2, backoffMs: 10, maxBackoffMs: 50 } },
        { maxAttempts: 9, backoffMs: 900, maxBackoffMs: 9000 }
      )
    ).toEqual({ maxAttempts: 2, backoffMs: 10, maxBackoffMs: 50 })

    expect(
      resolveSseRetry({ retry: { maxAttempts: 0 } }, { backoffMs: 20 })
    ).toEqual({
      maxAttempts: 0,
      backoffMs: 20,
      maxBackoffMs: DEFAULT_SSE_RETRY.maxBackoffMs,
    })

    expect(resolveSseRetry({})).toEqual(DEFAULT_SSE_RETRY)
  })

  it('doubles the client backoff per attempt and caps it at maxBackoffMs', () => {
    const retry = { maxAttempts: 5, backoffMs: 10, maxBackoffMs: 25 }

    expect(retryDelayMs(0, retry)).toBe(10)
    expect(retryDelayMs(1, retry)).toBe(20)
    expect(retryDelayMs(2, retry)).toBe(25)
    expect(retryDelayMs(10, retry)).toBe(25)
  })

  it('uses the server retry interval as-is, still capped by maxBackoffMs', () => {
    const retry = { maxAttempts: 5, backoffMs: 10, maxBackoffMs: 100 }

    expect(retryDelayMs(3, retry, 40)).toBe(40)
    expect(retryDelayMs(0, retry, 500)).toBe(100)
    expect(retryDelayMs(0, retry, 0)).toBe(0)
  })

  it('never returns a negative or non-finite delay', () => {
    const retry = { maxAttempts: 5, backoffMs: -5, maxBackoffMs: 100 }

    expect(retryDelayMs(1, retry)).toBe(0)
    expect(retryDelayMs(1, retry, -1)).toBe(0)
    expect(
      retryDelayMs(1000, {
        maxAttempts: 5,
        backoffMs: 1,
        maxBackoffMs: 100,
      })
    ).toBe(100)
  })

  it('clones headers and adds Last-Event-ID only when an id is known', () => {
    const original = new Headers({ authorization: 'Bearer t' })

    const withId = resumedHeaders(original, '42')
    expect(withId.get('Last-Event-ID')).toBe('42')
    expect(withId.get('authorization')).toBe('Bearer t')
    expect(original.has('Last-Event-ID')).toBe(false)

    const withoutId = resumedHeaders(original, undefined)
    expect(withoutId.has('Last-Event-ID')).toBe(false)
  })
})
