import type http from 'node:http'
import { z } from 'zod'
import {
  ApiClient,
  RichError,
  describeEndpoint,
  type Contracts,
  type TransportAdapter,
} from '@tahanabavi/typefetch'
import { sseStream, sseTransport } from '../index'
import type { SseFrame, SseStream } from '../types'
import {
  delay,
  openSse,
  sseEvent,
  startSseServer,
} from './helpers'

const tokenSchema = z.object({ text: z.string() })

const baseContracts = {
  chat: {
    stream: {
      transport: 'sse',
      method: 'POST',
      path: '/chat/:id/stream',
      auth: true,
      request: z.object({
        path: z.object({ id: z.string() }),
        query: z.object({ x: z.string() }).optional(),
        body: z.object({ prompt: z.string() }),
      }),
      events: {
        token: tokenSchema,
        usage: z.object({ input: z.number(), output: z.number() }),
        done: z.object({ reason: z.enum(['stop', 'length']) }),
        message: z.object({ text: z.string() }),
        raw: z.string(),
      },
      response: z.void(),
      retry: { maxAttempts: 3, backoffMs: 1, maxBackoffMs: 5 },
      errors: {
        404: z.object({ message: z.string(), code: z.string() }),
      },
    },
    quick: {
      transport: 'sse',
      path: '/quick',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
      retry: { maxAttempts: 0, backoffMs: 1, maxBackoffMs: 1 },
    },
  },
} satisfies Contracts

const idleContracts = {
  chat: {
    idleOk: {
      transport: 'sse',
      path: '/idle-ok',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
      idleTimeoutMs: 180,
      retry: { maxAttempts: 0, backoffMs: 1, maxBackoffMs: 1 },
    },
    idleFail: {
      transport: 'sse',
      path: '/idle-fail',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
      idleTimeoutMs: 60,
      retry: { maxAttempts: 3, backoffMs: 1, maxBackoffMs: 5 },
    },
    exhaust: {
      transport: 'sse',
      path: '/exhaust',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
      retry: { maxAttempts: 2, backoffMs: 1, maxBackoffMs: 1 },
    },
  },
} satisfies Contracts

const servers: Array<{ close: () => Promise<void> }> = []

async function server(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) => void | Promise<void>
) {
  const started = await startSseServer(handler)
  servers.push(started)
  return started
}

afterEach(async () => {
  const open = servers.splice(0)
  await Promise.all(open.map((s) => s.close()))
})

function makeClient<C extends Contracts>(
  baseUrl: string,
  contracts: C,
  options: { token?: string; fetch?: typeof fetch } = {}
) {
  const client = new ApiClient(
    {
      baseUrl,
      token: options.token,
      transports: [
        sseTransport(options.fetch ? { fetch: options.fetch } : {}) as TransportAdapter,
      ],
    },
    contracts
  )
  client.init()
  return client
}

async function collect<E extends Record<string, any>>(
  stream: SseStream<E>
): Promise<SseFrame<E>[]> {
  const frames: SseFrame<E>[] = []
  for await (const frame of stream) frames.push(frame)
  return frames
}

const streamInput = (id = '42') => ({
  path: { id },
  body: { prompt: 'hello' },
})

describe('sseTransport', () => {
  it('sends the contract as a POST with path/query, body, auth and Accept header', async () => {
    let seen: {
      method?: string
      url?: string
      auth?: string
      accept?: string
      body?: string
    } = {}

    const { baseUrl } = await server(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      seen = {
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        accept: req.headers.accept,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      openSse(res)
      res.write(sseEvent('token', { text: 'ok' }))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, {
      path: { id: '42' },
      query: { x: '1' },
      body: { prompt: 'hello' },
    })

    const frames = await collect(stream)

    expect(seen).toEqual({
      method: 'POST',
      url: '/chat/42/stream?x=1',
      auth: 'Bearer secret',
      accept: 'text/event-stream',
      body: JSON.stringify({ prompt: 'hello' }),
    })
    expect(frames).toEqual([
      { event: 'token', data: { text: 'ok' }, id: undefined },
    ])
  })

  it('applies transport-level headers to every stream request', async () => {
    let seen: string | undefined

    const { baseUrl } = await server((req, res) => {
      seen = req.headers['x-api-key'] as string | undefined
      openSse(res)
      res.write(sseEvent('token', { text: 'ok' }))
      res.end()
    })

    const client = new ApiClient(
      {
        baseUrl,
        transports: [
          sseTransport({ headers: { 'x-api-key': 'abc' } }) as TransportAdapter,
        ],
      },
      baseContracts
    )
    client.init()

    const stream = await sseStream(client.modules.chat.quick, {})
    await collect(stream)

    expect(seen).toBe('abc')
  })

  it('describe() keeps tooling away from transport-specific fields', () => {
    expect(
      describeEndpoint(
        baseContracts.chat.stream as unknown as Parameters<
          typeof describeEndpoint
        >[0],
        [sseTransport() as TransportAdapter]
      )
    ).toEqual({
      protocol: 'SSE',
      operation: 'POST',
      target: '/chat/:id/stream',
    })

    expect(
      describeEndpoint(
        baseContracts.chat.quick as unknown as Parameters<
          typeof describeEndpoint
        >[0],
        [sseTransport() as TransportAdapter]
      )
    ).toEqual({
      protocol: 'SSE',
      operation: 'GET',
      target: '/quick',
    })
  })

  it('rejects invalid contracts at client construction', () => {
    const make = (endpoint: Record<string, unknown>) =>
      new ApiClient(
        {
          baseUrl: 'https://api.test',
          transports: [sseTransport() as TransportAdapter],
        },
        {
          bad: {
            endpoint: {
              transport: 'sse',
              path: '/x',
              request: z.object({}),
              response: z.void(),
              ...endpoint,
            },
          },
        } as unknown as Contracts
      )

    expect(() => make({ events: {} }).init()).toThrow(/at least one event/)
    expect(() =>
      make({ events: { 'bad\nname': tokenSchema } }).init()
    ).toThrow(/invalid SSE event name/)
    expect(() =>
      make({ events: { token: tokenSchema }, responseType: 'text' }).init()
    ).toThrow(/must not set "responseType"/)
    expect(() =>
      make({ events: { token: { not: 'a schema' } } }).init()
    ).toThrow(/unsupported schema/)
  })

  it('uses the normal fail() path for a non-2xx open', async () => {
    const { baseUrl } = await server((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'missing', code: 'MISSING' }))
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const error = await sseStream(client.modules.chat.stream, streamInput()).catch(
      (e) => e
    )

    expect(error).toBeInstanceOf(RichError)
    expect(error).toMatchObject({
      status: 404,
      kind: 'not_found',
      code: 'MISSING',
      message: 'missing',
      errorKey: 404,
      dataParsed: true,
      data: { message: 'missing', code: 'MISSING' },
    })
  })

  it('fails at open with kind "internal" when the content type is wrong', async () => {
    const { baseUrl } = await server((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('not a stream')
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const error = await sseStream(client.modules.chat.stream, streamInput()).catch(
      (e) => e
    )

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('internal')
    expect(error.message).toMatch(/text\/plain/)
  })
})

describe('SSE framing over a real HTTP server', () => {
  it('frames split across chunk boundaries parse as one event', async () => {
    const { baseUrl } = await server(async (_req, res) => {
      openSse(res)
      res.write('event: tok')
      await delay(10)
      res.write('en\ndata: {"te')
      await delay(10)
      res.write('xt":"split"}\n')
      await delay(10)
      res.write('\n')
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      event: 'token',
      data: { text: 'split' },
    })
  })

  it('an event with no name arrives as "message"', async () => {
    const { baseUrl } = await server((_req, res) => {
      openSse(res)
      res.write('data: {"text":"hi"}\n\n')
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames[0]).toMatchObject({
      event: 'message',
      data: { text: 'hi' },
    })
  })

  it('data over multiple lines is joined with newlines', async () => {
    const { baseUrl } = await server((_req, res) => {
      openSse(res)
      res.write('event: raw\ndata: line 1\ndata: line 2\n\n')
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames[0]).toMatchObject({
      event: 'raw',
      data: 'line 1\nline 2',
    })
  })

  it('a comment line resets the idle timer', async () => {
    const { baseUrl } = await server(async (_req, res) => {
      openSse(res)
      // 6 * 45ms = 270ms with no frame, longer than the 180ms idle timeout.
      // Only the comment lines keep the stream alive.
      for (let i = 0; i < 6; i += 1) {
        await delay(45)
        if (res.destroyed) return
        res.write(': heartbeat\n\n')
      }
      res.write(sseEvent('token', { text: 'alive' }))
      res.end()
    })

    const client = makeClient(baseUrl, idleContracts)
    const stream = await sseStream(client.modules.chat.idleOk, {})
    const frames = await collect(stream)

    expect(frames[0]).toMatchObject({
      event: 'token',
      data: { text: 'alive' },
    })
  })

  it('a silent stream fails with deadline_exceeded and does not reconnect', async () => {
    let requests = 0
    const { baseUrl } = await server((_req, res) => {
      requests += 1
      openSse(res)
      // Keep the response open; idleTimeoutMs ends it from the client side.
      void res
    })

    const client = makeClient(baseUrl, idleContracts)
    const stream = await sseStream(client.modules.chat.idleFail, {})
    const iterator = stream[Symbol.asyncIterator]()
    const error = await iterator.next().catch((e) => e)

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('deadline_exceeded')
    expect(requests).toBe(1)
  })

  it('a dropped connection resumes with the last event id', async () => {
    let requests = 0
    const lastEventIds: Array<string | undefined> = []

    const { baseUrl } = await server(async (req, res) => {
      requests += 1
      lastEventIds.push(req.headers['last-event-id'] as string | undefined)
      openSse(res)
      if (requests === 1) {
        res.write(sseEvent('token', { text: 'one' }, '1'))
        await delay(40)
        res.destroy(new Error('drop'))
        return
      }
      res.write(sseEvent('token', { text: 'two' }, '2'))
      res.write(sseEvent('token', { text: 'three' }, '3'))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(requests).toBe(2)
    expect(lastEventIds).toEqual([undefined, '1'])
    expect(frames.map((f) => (f.error ? 'error' : f.event))).toEqual([
      'token',
      'token',
      'token',
    ])
    expect(frames[0]).toMatchObject({ data: { text: 'one' }, id: '1' })
    expect(frames[1]).toMatchObject({
      data: { text: 'two' },
      id: '2',
      resumed: true,
    })
    expect(frames[2]).toMatchObject({ data: { text: 'three' }, id: '3' })
    expect(frames[2]?.resumed).toBeUndefined()
    expect(stream.resumed).toBe(1)
    expect(stream.lastEventId).toBe('3')
  })

  it('a resumed stream reports resumed: true exactly once per reconnect', async () => {
    let requests = 0
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      openSse(res)
      if (requests === 1) {
        res.write(sseEvent('token', { text: 'before' }, 'a'))
        await delay(40)
        res.destroy(new Error('drop'))
        return
      }
      res.write(sseEvent('token', { text: 'first' }, 'b'))
      res.write(sseEvent('token', { text: 'second' }, 'c'))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    const resumed = frames.filter((f) => f.resumed === true)
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toMatchObject({ data: { text: 'first' } })
    expect(frames[0]?.resumed).toBeUndefined()
    expect(frames[2]?.resumed).toBeUndefined()
    expect(stream.resumed).toBe(1)
  })

  it('giving up after maxAttempts rejects with unavailable', async () => {
    let requests = 0
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      openSse(res)
      if (requests === 1) {
        res.write(sseEvent('token', { text: 'one' }, '1'))
        await delay(40)
        res.destroy(new Error('drop'))
        return
      }
      // Every reconnect opens and then drops without a complete frame, so the
      // attempt budget is never reset.
      res.write('data: {"text":')
      res.destroy(new Error('still down'))
    })

    const client = makeClient(baseUrl, idleContracts)
    const stream = await sseStream(client.modules.chat.exhaust, {})
    const error = await collect(stream as SseStream<Record<string, any>>).catch(
      (e) => e
    )

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('unavailable')
    expect(error.code).toBe('SSE_RETRY_EXHAUSTED')
    expect(requests).toBe(3)
  })

  it('a malformed frame does not end the stream', async () => {
    const { baseUrl } = await server((_req, res) => {
      openSse(res)
      res.write(sseEvent('token', { text: 'good-1' }))
      res.write(sseEvent('token', { nope: 1 }))
      res.write(sseEvent('token', { text: 'good-2' }))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames).toHaveLength(3)
    expect(frames[0]).toMatchObject({ event: 'token', data: { text: 'good-1' } })
    expect(frames[1]).toMatchObject({
      event: 'token',
      kind: 'validation',
      data: { nope: 1 },
    })
    expect(frames[1]?.error).toBeInstanceOf(RichError)
    expect(frames[1]?.error?.kind).toBe('validation')
    expect(frames[1]?.error?.code).toBe('SSE_FRAME_VALIDATION')
    expect(frames[2]).toMatchObject({ event: 'token', data: { text: 'good-2' } })
  })

  it('an unknown event name is delivered, not dropped', async () => {
    const { baseUrl } = await server((_req, res) => {
      openSse(res)
      res.write(sseEvent('custom', { x: 1 }))
      res.write(sseEvent('token', { text: 'after' }))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames).toHaveLength(2)
    expect(frames[0]).toMatchObject({
      event: 'custom',
      data: { x: 1 },
      unknown: true,
    })
    expect(frames[1]).toMatchObject({
      event: 'token',
      data: { text: 'after' },
    })
  })

  it('close() aborts the request and does not reconnect', async () => {
    let requests = 0
    let serverSawClose = false

    const { baseUrl } = await server((req, res) => {
      requests += 1
      openSse(res)
      req.on('close', () => {
        serverSawClose = true
      })
      const timer = setInterval(() => {
        if (!res.destroyed) res.write(sseEvent('token', { text: 'tick' }))
      }, 20)
      res.on('close', () => clearInterval(timer))
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const iterator = stream[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)

    stream.close()
    const next = await iterator.next()
    expect(next.done).toBe(true)

    await delay(100)
    expect(requests).toBe(1)
    expect(serverSawClose).toBe(true)
    expect(stream.closed).toBe(true)
  })

  it('endpoint timeout does not abort an open stream', async () => {
    const { baseUrl } = await server(async (_req, res) => {
      openSse(res)
      await delay(70)
      res.write(sseEvent('token', { text: 'late' }))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(
      client.modules.chat.stream,
      streamInput(),
      { timeout: 15 }
    )
    const frames = await collect(stream)

    expect(frames[0]).toMatchObject({
      event: 'token',
      data: { text: 'late' },
    })
  })

  it('resume: false rejects a dropped stream with SSE_DROPPED and does not reconnect', async () => {
    let requests = 0
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      openSse(res)
      res.write(sseEvent('token', { text: 'one' }, '1'))
      await delay(30)
      res.destroy(new Error('drop'))
    })

    const client = makeClient(baseUrl, {
      chat: {
        stream: {
          transport: 'sse',
          path: '/once',
          request: z.object({}),
          events: { token: tokenSchema },
          response: z.void(),
          resume: false,
        },
      },
    } satisfies Contracts)
    const stream = await sseStream(client.modules.chat.stream, {})
    const error = await collect(stream).catch((e) => e)

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('unavailable')
    expect(error.code).toBe('SSE_DROPPED')
    expect(requests).toBe(1)
  })

  it('honours the server retry interval over the client backoff', async () => {
    let requests = 0
    const reconnectTimes: number[] = []
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      reconnectTimes.push(Date.now())
      openSse(res)
      if (requests === 1) {
        res.write('retry: 120\n')
        res.write(sseEvent('token', { text: 'one' }, '1'))
        await delay(20)
        res.destroy(new Error('drop'))
        return
      }
      res.write(sseEvent('token', { text: 'two' }, '2'))
      res.end()
    })

    const client = makeClient(baseUrl, {
      chat: {
        stream: {
          transport: 'sse',
          path: '/retry',
          request: z.object({}),
          events: { token: tokenSchema },
          response: z.void(),
          retry: { maxAttempts: 1, backoffMs: 1, maxBackoffMs: 1000 },
        },
      },
    } satisfies Contracts)
    const stream = await sseStream(client.modules.chat.stream, {})
    const frames = await collect(stream)

    expect(frames.map((f) => (f.error ? 'error' : f.event))).toEqual([
      'token',
      'token',
    ])
    expect(requests).toBe(2)
    expect(reconnectTimes[1]! - reconnectTimes[0]!).toBeGreaterThanOrEqual(100)
  })

  it('a non-2xx response on reconnect is fatal and is not retried', async () => {
    let requests = 0
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      if (requests === 1) {
        openSse(res)
        res.write(sseEvent('token', { text: 'one' }, '1'))
        await delay(30)
        res.destroy(new Error('drop'))
        return
      }
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'down' }))
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const error = await collect(stream).catch((e) => e)

    expect(error).toBeInstanceOf(RichError)
    expect(error.status).toBe(503)
    expect(error.kind).toBe('unavailable')
    expect(error.message).toBe('down')
    expect(requests).toBe(2)
  })

  it('aborting the request signal cancels the stream without reconnecting', async () => {
    let requests = 0
    let closed = false
    const { baseUrl } = await server((_req, res) => {
      requests += 1
      openSse(res)
      res.on('close', () => {
        closed = true
      })
      res.write(sseEvent('token', { text: 'one' }))
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const controller = new AbortController()
    const stream = await sseStream(client.modules.chat.stream, streamInput(), {
      signal: controller.signal,
    })
    const iterator = stream[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)

    controller.abort()
    const error = await iterator.next().catch((e) => e)

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('cancelled')
    expect(error.code).toBe('SSE_ABORTED')
    await delay(60)
    expect(requests).toBe(1)
    expect(closed).toBe(true)
  })

  it('aborting during the reconnect backoff ends the stream instead of reconnecting', async () => {
    let requests = 0
    const { baseUrl } = await server(async (_req, res) => {
      requests += 1
      openSse(res)
      res.destroy(new Error('drop'))
    })

    const client = makeClient(baseUrl, {
      chat: {
        stream: {
          transport: 'sse',
          path: '/slow',
          request: z.object({}),
          events: { token: tokenSchema },
          response: z.void(),
          retry: { maxAttempts: 3, backoffMs: 500, maxBackoffMs: 500 },
        },
      },
    } satisfies Contracts)
    const controller = new AbortController()
    const stream = await sseStream(client.modules.chat.stream, {}, {
      signal: controller.signal,
    })
    const iterator = stream[Symbol.asyncIterator]()
    const pending = iterator.next().catch((e) => e)
    await delay(50)
    controller.abort()
    const error = await pending

    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('cancelled')
    expect(requests).toBe(1)
  })

  it('the client does not run response.parse or response transform over a stream', async () => {
    const { baseUrl } = await server((_req, res) => {
      openSse(res)
      res.write(sseEvent('token', { text: 'ok' }))
      res.end()
    })

    const client = makeClient(baseUrl, baseContracts, { token: 'secret' })
    const transform = jest.fn((value: unknown) => {
      throw new Error('response transform must not run for streams')
    })
    client.useResponseTransform(transform)

    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const frames = await collect(stream)

    expect(frames[0]).toMatchObject({ data: { text: 'ok' } })
    expect(transform).not.toHaveBeenCalled()
  })
})

describe('backpressure', () => {
  it('a slow consumer does not buffer the whole stream', async () => {
    let pulls = 0
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        controller.enqueue(
          encoder.encode(sseEvent('token', { text: String(pulls) }))
        )
      },
    })

    const fetchImpl = jest.fn(async () =>
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    ) as unknown as typeof fetch

    const client = makeClient('https://stream.test', baseContracts, {
      token: 'secret',
      fetch: fetchImpl,
    })
    const stream = await sseStream(client.modules.chat.stream, streamInput())
    const iterator = stream[Symbol.asyncIterator]()
    const first = await iterator.next()

    expect(first.done).toBe(false)
    await delay(40)
    // The reader is paused at the yield, so the source is not drained far ahead
    // of the consumer.
    expect(pulls).toBeLessThan(5)

    stream.close()
    await iterator.next()
  })
})

describe('sseStream typing', () => {
  it('narrows each known event to its declared schema', async () => {
    const asyncTypeCheck = async (client: ApiClient<typeof baseContracts>) => {
      const stream = await sseStream(client.modules.chat.stream, streamInput())
      for await (const frame of stream) {
        if (frame.error) {
          expect(frame.kind).toBe('validation')
          continue
        }
        if (frame.unknown) continue
        switch (frame.event) {
          case 'token': {
            const text: string = frame.data.text
            void text
            break
          }
          case 'usage': {
            const input: number = frame.data.input
            void input
            break
          }
          case 'done': {
            const reason: 'stop' | 'length' = frame.data.reason
            void reason
            break
          }
        }
      }
    }
    expect(typeof asyncTypeCheck).toBe('function')
  })
})
