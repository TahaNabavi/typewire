import { z } from 'zod'
import { ApiClient } from '../client'
import { TRANSPORT_API_VERSION } from '../transport/adapter'
import type { TransportAdapter } from '../transport/adapter'
import type { Contracts } from '../types'

global.fetch = jest.fn()

/**
 * The streaming half of the transport seam.
 *
 * A streaming transport returns its own object (an iterator, a stream, …) and
 * validates it itself. The client's job is only to get out of the way: no
 * request timeout over an open connection, no `response.parse` over the stream
 * object, and no response transform or wrapper pipeline.
 */
declare module '../types' {
  interface TransportRegistry {
    streamtest: { path: string }
  }
}

const streamValue = { kind: 'test-stream', frames: ['a', 'b'] }

const streamAdapter: TransportAdapter<'streamtest'> = {
  kind: 'streamtest',
  apiVersion: TRANSPORT_API_VERSION,
  capabilities: { streaming: true },

  describe: () => ({ protocol: 'Stream', operation: 'GET', target: '/s' }),

  build: () => ({
    url: 'https://api.test/stream',
    init: { method: 'GET' },
    parts: { headers: {}, isStructured: false },
  }),

  async decode() {
    return { value: streamValue, enveloped: false, stream: true }
  },

  async fail(res) {
    return {
      error: { message: 'failed', status: res.status },
      body: {},
      wasJson: false,
      enveloped: false,
    }
  },
}

const plainAdapter: TransportAdapter<'streamtest'> = {
  ...streamAdapter,
  capabilities: { streaming: false },
  async decode() {
    return { value: { value: 'ok' }, enveloped: true }
  },
}

const contracts = {
  live: {
    watch: {
      transport: 'streamtest',
      path: '/s',
      request: z.object({}),
      // Deliberately not the stream object: if the client parsed the response,
      // this schema would reject the stream and fail the call.
      response: z.object({ value: z.string() }),
    },
  },
} satisfies Contracts

function makeClient(adapter: TransportAdapter = streamAdapter) {
  const client = new ApiClient(
    { baseUrl: 'https://api.test', transports: [adapter] },
    contracts
  )
  client.init()
  return client
}

describe('streaming transport instrumentation', () => {
  function streamClient(frames: unknown[], failAfter = false) {
    let closed = false
    const stream = {
      lastEventId: undefined as string | undefined,
      resumed: 0,
      get closed() {
        return closed
      },
      close() {
        closed = true
      },
      async *[Symbol.asyncIterator]() {
        for (const frame of frames) {
          if (frame && typeof frame === 'object' && 'id' in frame) {
            stream.lastEventId = (frame as { id?: string }).id
          }
          yield frame
        }
        if (failAfter) throw new Error('boom')
      },
    }

    const adapter: TransportAdapter = {
      ...streamAdapter,
      async decode() {
        return { value: stream, enveloped: false, stream: true }
      },
    }
    const client = makeClient(adapter)
    return { client, stream }
  }

  beforeEach(() => {
    ;(fetch as jest.Mock).mockReset()
    ;(fetch as jest.Mock).mockResolvedValue(new Response('', { status: 200 }))
  })

  it('emits start, a stream tick per frame, then success when the iterator ends', async () => {
    const { client } = streamClient([
      { event: 'token', data: { text: 'a' }, id: '1' },
      { event: 'token', data: { text: 'b' }, id: '2', resumed: true },
      { event: 'custom', data: { x: 1 }, unknown: true },
      { event: 'token', data: { nope: 1 }, kind: 'validation', error: {} },
    ])
    const events: Array<Record<string, any>> = []
    client.instrument({ on: (event) => events.push(event as any) })

    const result = (await client.modules.live.watch({})) as any
    expect(events.map((e) => e.type)).toEqual(['start'])

    const collected = []
    for await (const frame of result) collected.push(frame)

    expect(collected).toHaveLength(4)
    expect(events.map((e) => e.type)).toEqual([
      'start',
      'stream',
      'stream',
      'stream',
      'stream',
      'success',
    ])
    const ticks = events.filter((e) => e.type === 'stream')
    expect(ticks.map((e) => e.frames)).toEqual([1, 2, 3, 4])
    expect(ticks[1]).toMatchObject({
      event: 'token',
      id: '2',
      resumed: true,
    })
    expect(ticks[2]).toMatchObject({ event: 'custom', unknown: true })
    expect(ticks[3]).toMatchObject({ event: 'token', invalid: true })
    expect(ticks[0]?.resumed).toBeUndefined()
    expect(ticks[0]?.id).toBe('1')

    const success = events.at(-1)!
    expect(success).toMatchObject({
      type: 'success',
      fromMock: false,
      data: { frames: 4, lastEventId: '2', resumed: 1 },
    })
    expect(success.requestId).toBe(events[0]!.requestId)
  })

  it('emits error when the iterator fails and no success', async () => {
    const { client } = streamClient(
      [{ event: 'token', data: { text: 'a' } }],
      true
    )
    const events: Array<Record<string, any>> = []
    client.instrument({ on: (event) => events.push(event as any) })

    const result = (await client.modules.live.watch({})) as any
    await expect(
      (async () => {
        for await (const _frame of result) void _frame
      })()
    ).rejects.toThrow('boom')

    expect(events.map((e) => e.type)).toEqual(['start', 'stream', 'error'])
    expect(events[2]?.error?.message).toBe('boom')
  })

  it('settles the trace when close() is called, keeping side properties readable', async () => {
    const { client } = streamClient([
      { event: 'token', data: { text: 'a' }, id: '9' },
    ])
    const events: Array<Record<string, any>> = []
    client.instrument({ on: (event) => events.push(event as any) })

    const result = (await client.modules.live.watch({})) as any
    expect(result.closed).toBe(false)
    expect(result.lastEventId).toBeUndefined()

    const iterator = result[Symbol.asyncIterator]()
    await iterator.next()
    expect(result.lastEventId).toBe('9')
    result.close()

    expect(result.closed).toBe(true)
    expect(events.map((e) => e.type)).toEqual(['start', 'stream', 'success'])
    expect(events[2]?.data).toMatchObject({ frames: 1, lastEventId: '9' })
  })
})

describe('streaming transport capability', () => {
  beforeEach(() => {
    ;(fetch as jest.Mock).mockReset()
    ;(fetch as jest.Mock).mockResolvedValue(new Response('', { status: 200 }))
  })

  it('returns the adapter value without running response.parse or the transform', async () => {
    const client = makeClient()
    const transform = jest.fn((v) => v)
    client.useResponseTransform(transform)

    await expect(client.modules.live.watch({})).resolves.toBe(streamValue)
    expect(transform).not.toHaveBeenCalled()
  })

  it('skips response.parse even when the endpoint response schema would reject it', async () => {
    const client = makeClient()
    const result = await client.modules.live.watch({})
    expect(result).toBe(streamValue)
    await expect(client.modules.live.watch({})).resolves.toHaveProperty(
      'frames'
    )
  })

  it('runs response.parse on a normal decoded value', async () => {
    const client = makeClient(plainAdapter)
    await expect(client.modules.live.watch({})).resolves.toEqual({
      value: 'ok',
    })
  })

  it('still validates and transforms non-streaming decoded values', async () => {
    const client = makeClient(plainAdapter)
    const transform = jest.fn((v) => ({ ...v, transformed: true }))
    client.useResponseTransform(transform)

    await expect(client.modules.live.watch({})).resolves.toEqual({
      value: 'ok',
      transformed: true,
    })
    expect(transform).toHaveBeenCalledTimes(1)
  })

  it('does not apply the request timeout to a streaming transport', async () => {
    const client = makeClient()
    let receivedSignal: AbortSignal | null | undefined = null

    ;(fetch as jest.Mock).mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          receivedSignal = init.signal
          init.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
          setTimeout(() => resolve(new Response('', { status: 200 })), 25)
        })
    )

    const result = await client.modules.live.watch({}, { timeout: 5 })
    expect(result).toBe(streamValue)
    // No client timeout controller was even created, so no abort signal was
    // attached to the request.
    expect(receivedSignal).toBeUndefined()
  })

  it('still enforces the timeout for non-streaming transports', async () => {
    const client = makeClient(plainAdapter)

    ;(fetch as jest.Mock).mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
    )

    const error = await client.modules.live
      .watch({}, { timeout: 5 })
      .catch((e) => e)
    expect(error.kind).toBe('deadline_exceeded')
  })
})
