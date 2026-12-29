import {
  RichError,
  fieldErrorsFromIssues,
  validate,
  validationIssuesOf,
  type AnyEndpointDefZ,
  type InferSchemaOutput,
  type TransportFailure,
} from '@tahanabavi/typefetch'
import {
  cancelledError,
  exhaustedError,
  idleTimeoutError,
  isEventStream,
  wrongContentTypeError,
} from './errors'
import {
  SseFrameParser,
  type RawSseFrame,
  type SseParserHandlers,
} from './frames'
import {
  resolveSseRetry,
  resumedHeaders,
  retryDelayMs,
  type ResolvedSseRetry,
} from './resume'
import type {
  SseEndpointFields,
  SseEvents,
  SseFrame,
  SseRetryOptions,
  SseStream,
} from './types'

type SseEndpoint = AnyEndpointDefZ & SseEndpointFields

export type CreateSseStreamOptions<E extends SseEvents> = {
  endpoint: SseEndpoint
  endpointId: string
  initialResponse: Response
  /** Built request used to re-open the stream after a drop. */
  url: string
  init: RequestInit
  fetchImpl: typeof fetch
  /** HTTP failure → TransportFailure, using the contract's error map. */
  fail: (res: Response) => Promise<TransportFailure>
  signal?: AbortSignal
  retry?: SseRetryOptions
  idleTimeoutMs?: number
  events: E
}

function parseFrameData(data: string): unknown {
  if (data === '') return ''
  try {
    return JSON.parse(data)
  } catch {
    // SSE `data:` is text; many events carry plain strings rather than JSON.
    return data
  }
}

class SseStreamImpl<E extends SseEvents> implements SseStream<E> {
  private closedFlag = false
  private lastEventIdValue: string | undefined
  private resumeCount = 0

  private activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined
  private activeController: AbortController | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private idleTimedOut = false
  private externalAborted = false
  private serverRetryMs: number | undefined
  private pendingResume = false
  private readonly waiters = new Set<() => void>()
  private detachSignal: (() => void) | undefined

  private readonly retry: ResolvedSseRetry
  private readonly idleTimeoutMs: number
  private readonly resumeEnabled: boolean

  constructor(private readonly options: CreateSseStreamOptions<E>) {
    this.retry = resolveSseRetry(options.endpoint, options.retry)
    this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000
    this.resumeEnabled = options.endpoint.resume !== false

    const signal = options.signal
    if (signal) {
      const onAbort = () => this.onExternalAbort()
      if (signal.aborted) {
        this.externalAborted = true
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.detachSignal = () => signal.removeEventListener('abort', onAbort)
      }
    }
  }

  get lastEventId(): string | undefined {
    return this.lastEventIdValue
  }

  get resumed(): number {
    return this.resumeCount
  }

  get closed(): boolean {
    return this.closedFlag
  }

  close(): void {
    if (this.closedFlag) return
    this.closedFlag = true
    this.shutdown()
  }

  [Symbol.asyncIterator](): AsyncIterator<SseFrame<E>> {
    return this.run()
  }

  private onExternalAbort(): void {
    this.externalAborted = true
    this.activeController?.abort()
    this.activeReader?.cancel().catch(() => {})
    this.clearIdle()
    this.wakeWaiters()
  }

  private shutdown(): void {
    this.clearIdle()
    this.activeController?.abort()
    this.activeReader?.cancel().catch(() => {})
    this.detachSignal?.()
    this.detachSignal = undefined
    this.wakeWaiters()
  }

  private wakeWaiters(): void {
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }

  private clearIdle(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
  }

  private armIdle(): void {
    this.clearIdle()
    if (this.closedFlag || this.idleTimeoutMs <= 0) return

    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      if (this.closedFlag) return
      this.idleTimedOut = true
      this.activeController?.abort()
      this.activeReader?.cancel().catch(() => {})
      this.wakeWaiters()
    }, this.idleTimeoutMs)

    // Do not keep a Node process alive solely for an idle timer.
    ;(this.idleTimer as { unref?: () => void }).unref?.()
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        this.waiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, ms)
      this.waiters.add(finish)
    })
  }

  private fatalStop(): RichError | undefined {
    if (this.idleTimedOut) {
      return idleTimeoutError(this.options.endpointId, this.idleTimeoutMs)
    }
    if (this.externalAborted) {
      return cancelledError(this.options.endpointId)
    }
  }

  /** True when the stream was closed; throws on abort or idle timeout. */
  private stopped(): boolean {
    if (this.closedFlag) return true
    const fatal = this.fatalStop()
    if (fatal) throw fatal
    return false
  }

  private async handleDrop(
    cause: unknown,
    state: { attempts: number }
  ): Promise<void> {
    if (!this.resumeEnabled) {
      const detail =
        cause instanceof Error ? cause.message : String(cause ?? 'stream dropped')
      throw new RichError({
        message: `[sse] Stream "${this.options.endpointId}" dropped; resume disabled: ${detail}`,
        kind: 'unavailable',
        code: 'SSE_DROPPED',
      })
    }

    if (state.attempts >= this.retry.maxAttempts) {
      throw exhaustedError(
        this.options.endpointId,
        this.retry.maxAttempts,
        cause
      )
    }

    const delay = retryDelayMs(state.attempts, this.retry, this.serverRetryMs)
    state.attempts += 1
    await this.sleep(delay)
  }

  private async openReconnect(): Promise<Response> {
    const headers = resumedHeaders(
      this.options.init.headers,
      this.lastEventIdValue
    )
    const controller = new AbortController()
    this.activeController = controller

    const init: RequestInit = {
      ...this.options.init,
      headers,
      signal: controller.signal,
    }

    this.armIdle()

    let res: Response
    try {
      res = await this.options.fetchImpl(this.options.url, init)
    } catch (err) {
      this.clearIdle()
      this.activeController = undefined
      throw this.fatalStop() ?? err
    }

    this.clearIdle()

    const fatal = this.fatalStop()
    if (fatal) {
      this.activeController = undefined
      throw fatal
    }

    if (!res.ok) {
      const failure = await this.options.fail(res)
      this.activeController = undefined
      throw new RichError(failure.error as never)
    }

    if (!isEventStream(res)) {
      res.body?.cancel().catch(() => {})
      this.activeController = undefined
      throw wrongContentTypeError(
        this.options.endpointId,
        res.headers.get('content-type')
      )
    }

    return res
  }

  private emitFrame(
    raw: RawSseFrame,
    state: { attempts: number }
  ): SseFrame<E> {
    const parsed = parseFrameData(raw.data)
    const schema = this.options.events[raw.event]
    const id = raw.id

    // A frame arriving on a resumed connection proves the reconnect worked, so
    // the consecutive-attempt budget starts over for the next drop.
    state.attempts = 0

    const base = { event: raw.event, ...(id !== undefined ? { id } : {}) }
    let frame: SseFrame<E>

    if (!schema) {
      frame = { ...base, data: parsed, unknown: true }
    } else {
      try {
        const data = validate<InferSchemaOutput<E[string]>>(schema, parsed)
        frame = { ...base, data } as SseFrame<E>
      } catch (err) {
        const issues = validationIssuesOf(err)
        const error = new RichError({
          message: `[sse] Event "${raw.event}" invalid: ${
            issues?.map((issue) => issue.message).join(', ') ||
            (err instanceof Error ? err.message : String(err))
          }`,
          code: 'SSE_FRAME_VALIDATION',
          kind: 'validation',
          data: parsed,
          ...(issues ? { errors: fieldErrorsFromIssues(issues) } : {}),
        })
        frame = { ...base, error, kind: 'validation', data: parsed }
      }
    }

    if (this.pendingResume) {
      frame.resumed = true
      this.pendingResume = false
    }

    return frame
  }

  private async *consume(
    res: Response,
    state: { attempts: number }
  ): AsyncGenerator<SseFrame<E>, true> {
    const reader = res.body?.getReader()
    if (!reader) return true

    this.activeReader = reader
    this.armIdle()

    const decoder = new TextDecoder()
    const pending: RawSseFrame[] = []

    const handlers: SseParserHandlers = {
      onFrame: (raw) => {
        pending.push(raw)
        this.armIdle()
      },
      onComment: () => {
        this.armIdle()
      },
      onRetry: (ms) => {
        this.serverRetryMs = ms
      },
      onId: (id) => {
        this.lastEventIdValue = id
      },
    }
    const parser = new SseFrameParser(handlers)

    try {
      while (true) {
        if (this.stopped()) return true

        this.armIdle()

        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch (err) {
          if (this.stopped()) return true
          throw err
        }

        if (this.stopped()) return true

        const isDone = chunk.done

        if (isDone) {
          const tail = decoder.decode()
          if (tail) parser.feed(tail)
          parser.end()
        } else {
          parser.feed(decoder.decode(chunk.value, { stream: true }))
        }

        if (pending.length) {
          this.clearIdle()
          while (pending.length) {
            if (this.closedFlag) return true
            const raw = pending.shift()!
            const frame = this.emitFrame(raw, state)
            yield frame
          }
          if (isDone) return true
          this.armIdle()
        } else if (isDone) {
          return true
        }
      }
    } finally {
      this.clearIdle()
      this.activeReader = undefined
      try {
        await reader.cancel()
      } catch {
        // The body may already be closed or errored; nothing to clean up.
      }
      this.activeController?.abort()
      this.activeController = undefined
    }
  }

  private async *run(): AsyncGenerator<SseFrame<E>> {
    let response: Response | undefined = this.options.initialResponse
    let needReconnect = false
    const state = { attempts: 0 }

    try {
      while (!this.closedFlag) {
        if (this.externalAborted) {
          throw cancelledError(this.options.endpointId)
        }

        try {
          let res: Response
          if (needReconnect) {
            res = await this.openReconnect()
            this.resumeCount += 1
            this.pendingResume = true
            needReconnect = false
          } else {
            res = response!
            response = undefined
          }
          yield* this.consume(res, state)
          return
        } catch (err) {
          if (this.closedFlag) return
          if (err instanceof RichError) throw err
          if (this.externalAborted) {
            throw cancelledError(this.options.endpointId)
          }
          await this.handleDrop(err, state)
          if (this.closedFlag) return
          if (this.externalAborted) {
            throw cancelledError(this.options.endpointId)
          }
          needReconnect = true
        }
      }
    } finally {
      this.closedFlag = true
      this.shutdown()
    }
  }
}

export function createSseStream<E extends SseEvents>(
  options: CreateSseStreamOptions<E>
): SseStream<E> {
  return new SseStreamImpl(options)
}
