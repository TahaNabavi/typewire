import type {
  EndpointCallOptions,
  QueryEndpoint,
} from '@tahanabavi/typefetch-query-core'

export type RecordingEndpoint<TInput, TOutput> = QueryEndpoint<
  TInput,
  TOutput
> & {
  readonly calls: TInput[]
}

export function makeEndpoint<TInput = unknown, TOutput = unknown>(
  endpointId: string,
  impl: (
    input: TInput,
    options?: EndpointCallOptions
  ) => Promise<TOutput>
): RecordingEndpoint<TInput, TOutput> {
  const calls: TInput[] = []
  const fn = async (input: TInput, options?: EndpointCallOptions) => {
    calls.push(input)
    return impl(input, options)
  }
  Object.defineProperty(fn, 'endpointId', {
    value: endpointId,
    enumerable: true,
  })
  Object.defineProperty(fn, 'calls', { value: calls, enumerable: false })
  return fn as RecordingEndpoint<TInput, TOutput>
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
    await delay(2)
  }
}

/** Flush pending microtasks (promise settlement in the lock/leader adapters). */
export async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}
