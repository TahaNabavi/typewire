import type {
  EndpointCallOptions,
  QueryEndpoint,
} from '@tahanabavi/typefetch-query-core'

import type { ErrorKind } from '../errors'

export type RecordingEndpoint<TInput = unknown, TOutput = unknown> = QueryEndpoint<
  TInput,
  TOutput
> & {
  readonly calls: Array<{ input: TInput; options: unknown }>
}

export function makeEndpoint<TInput = unknown, TOutput = unknown>(
  endpointId: string,
  impl: (
    input: TInput,
    options?: EndpointCallOptions
  ) => Promise<TOutput>
): RecordingEndpoint<TInput, TOutput> {
  const calls: Array<{ input: TInput; options: unknown }> = []
  const fn = async (input: TInput, options?: EndpointCallOptions) => {
    calls.push({ input, options })
    return impl(input, options)
  }
  Object.defineProperty(fn, 'endpointId', {
    value: endpointId,
    enumerable: true,
  })
  Object.defineProperty(fn, 'calls', { value: calls, enumerable: false })
  return fn as RecordingEndpoint<TInput, TOutput>
}

export function kindError(kind: ErrorKind, message = kind): Error & {
  kind: ErrorKind
} {
  const error = new Error(message) as Error & { kind: ErrorKind }
  error.kind = kind
  return error
}

export function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('waitFor timed out')
    }
    await delay(5)
  }
}

export async function waitForAsync(
  predicate: () => Promise<boolean>,
  timeoutMs = 2000
): Promise<void> {
  const startedAt = Date.now()
  while (!(await predicate())) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('waitForAsync timed out')
    }
    await delay(5)
  }
}
