import 'reflect-metadata'
import {
  Controller,
  INestApplication,
  NotFoundException,
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { Contracts } from '@tahanabavi/typefetch'
import { z } from 'zod'
import { Observable, of } from 'rxjs'
import request from 'supertest'
import type { AddressInfo } from 'net'
import {
  ApiClient,
  RichError,
} from '@tahanabavi/typefetch'
import '@tahanabavi/typefetch-sse'
import {
  sseStream,
  sseTransport,
  type SseFrame,
  type SseStream,
} from '@tahanabavi/typefetch-sse'
import {
  ContractInput,
  InferRequest,
  TypeFetchModule,
} from '../index'
import {
  SseEndpoint,
  SseLastEventId,
  type InferSseFrames,
} from '../sse'

const tokenSchema = z.object({ text: z.string() })
const usageSchema = z.object({ input: z.number(), output: z.number() })
const doneSchema = z.object({ reason: z.enum(['stop', 'length']) })

const contracts = {
  chat: {
    stream: {
      transport: 'sse',
      method: 'POST',
      path: '/chat/:id/stream',
      request: z.object({
        path: z.object({ id: z.string().min(1) }),
        query: z.object({ model: z.string().optional() }).optional(),
        body: z.object({ prompt: z.string().min(2) }),
      }),
      events: {
        token: tokenSchema,
        usage: usageSchema,
        done: doneSchema,
      },
      response: z.void(),
      errors: {
        404: z.object({ message: z.string(), code: z.string() }),
      },
    },
    ticks: {
      transport: 'sse',
      path: '/ticks',
      request: z.object({
        query: z.object({ count: z.number().int().min(1).max(5) }),
      }),
      events: { tick: z.object({ n: z.number() }) },
      response: z.void(),
    },
    invalidFrame: {
      transport: 'sse',
      path: '/invalid-frame',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
    },
    unknownEvent: {
      transport: 'sse',
      path: '/unknown-event',
      request: z.object({}),
      events: { token: tokenSchema },
      response: z.void(),
    },
  },
} as const satisfies Contracts

type ChatStream = typeof contracts.chat.stream
type TicksStream = typeof contracts.chat.ticks

@Controller()
class SseController {
  @SseEndpoint(contracts.chat.stream)
  async *stream(
    @ContractInput() input: InferRequest<ChatStream>,
    @SseLastEventId() lastEventId?: string
  ): AsyncIterable<InferSseFrames<ChatStream>> {
    if (input.path.id === '404') {
      throw new NotFoundException({
        message: 'No stream 404',
        code: 'STREAM_NOT_FOUND',
      })
    }

    if (input.path.id === 'resume') {
      yield { comment: 'heartbeat' }
      yield {
        event: 'token',
        data: { text: `last:${lastEventId ?? 'none'}` },
        id: '1',
      }
      return
    }

    yield { event: 'token', data: { text: `echo:${input.body.prompt}` }, id: '1' }
    yield { event: 'usage', data: { input: 2, output: 1 }, id: '2' }
    yield { event: 'done', data: { reason: 'stop' }, id: '3' }
  }

  @SseEndpoint(contracts.chat.ticks)
  ticks(
    @ContractInput() input: InferRequest<TicksStream>
  ): Observable<InferSseFrames<TicksStream>> {
    const frames: InferSseFrames<TicksStream>[] = []
    for (let n = 1; n <= input.query.count; n++) {
      frames.push({ event: 'tick', data: { n }, id: String(n) })
    }
    return of(...frames)
  }

  @SseEndpoint(contracts.chat.invalidFrame)
  async *invalidFrame(): AsyncIterable<InferSseFrames<typeof contracts.chat.invalidFrame>> {
    yield { event: 'token', data: { text: 123 } } as never
  }

  @SseEndpoint(contracts.chat.unknownEvent)
  async *unknownEvent(): AsyncIterable<InferSseFrames<typeof contracts.chat.unknownEvent>> {
    yield { event: 'nope', data: {} } as never
  }
}

async function collect<E extends Record<string, any>>(
  stream: SseStream<E>
): Promise<SseFrame<E>[]> {
  const frames: SseFrame<E>[] = []
  for await (const frame of stream) frames.push(frame)
  return frames
}

describe('@SseEndpoint()', () => {
  let app: INestApplication
  let baseUrl: string
  let client: ApiClient<typeof contracts>

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      // The global envelope is on: an SSE route must stay outside it.
      imports: [TypeFetchModule.forRoot({ envelope: true, exposeResponseErrors: true })],
      controllers: [SseController],
    }).compile()

    app = moduleRef.createNestApplication({ logger: false })
    await app.listen(0)
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`

    client = new ApiClient(
      { baseUrl, transports: [sseTransport()] },
      contracts
    )
    client.init()
  })

  afterAll(async () => {
    await app?.close()
  })

  it('streams POST frames through the real typefetch-sse client', async () => {
    const stream = await sseStream(client.modules.chat.stream, {
      path: { id: '42' },
      body: { prompt: 'hello' },
    })

    const frames = await collect(stream)
    expect(frames).toEqual([
      { event: 'token', data: { text: 'echo:hello' }, id: '1', resumed: undefined, unknown: undefined, error: undefined, kind: undefined },
      { event: 'usage', data: { input: 2, output: 1 }, id: '2', resumed: undefined, unknown: undefined, error: undefined, kind: undefined },
      { event: 'done', data: { reason: 'stop' }, id: '3', resumed: undefined, unknown: undefined, error: undefined, kind: undefined },
    ])
  })

  it('validates request parts with HTTP structure and coerces query values', async () => {
    const stream = await sseStream(client.modules.chat.ticks, {
      query: { count: 3 },
    })
    const frames = await collect(stream)
    expect(frames.map((f) => (f as { data: { n: number } }).data)).toEqual([
      { n: 1 },
      { n: 2 },
      { n: 3 },
    ])

    await expect(
      request(app.getHttpServer()).get('/ticks?count=nope').set('Accept', 'text/event-stream')
    ).resolves.toMatchObject({ status: 400 })
  })

  it('rejects an invalid request body with the normal validation payload', async () => {
    const res = await request(app.getHttpServer())
      .post('/chat/42/stream')
      .send({ prompt: 'x' })
      .expect(400)

    expect(res.body.code).toBe('VALIDATION_ERROR')
    expect(res.body.errors['body.prompt']).toBeDefined()
  })

  it('serves POST as 200 and keeps the response envelope off the stream', async () => {
    const res = await request(app.getHttpServer())
      .post('/chat/42/stream')
      .send({ prompt: 'hello' })
      .expect(200)

    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(res.text).toContain('event: token')
    expect(res.text).toContain('data: {"text":"echo:hello"}')
    expect(res.text).not.toContain('success')
  })

  it('passes Last-Event-ID to @SseLastEventId() and emits comment heartbeats', async () => {
    const res = await request(app.getHttpServer())
      .post('/chat/resume/stream')
      .set('Last-Event-ID', '42')
      .send({ prompt: 'again' })
      .expect(200)

    expect(res.text).toContain(': heartbeat')
    expect(res.text).toContain('event: token')
    expect(res.text).toContain('data: {"text":"last:42"}')
  })

  it("uses the normal fail() path for a handler's non-2xx error", async () => {
    const error = await sseStream(client.modules.chat.stream, {
      path: { id: '404' },
      body: { prompt: 'hello' },
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(RichError)
    expect((error as RichError).kind).toBe('not_found')
    expect((error as RichError).dataParsed).toBe(true)
    expect((error as RichError).data).toMatchObject({
      code: 'STREAM_NOT_FOUND',
      message: 'No stream 404',
    })
  })

  it('validates each emitted frame against its event schema', async () => {
    const error = await sseStream(client.modules.chat.invalidFrame, {}).catch(
      (e: unknown) => e
    )

    expect(error).toBeInstanceOf(RichError)
    expect((error as RichError).kind).toBe('internal')
    expect((error as RichError).code).toBe('RESPONSE_CONTRACT_VIOLATION')
    expect((error as RichError).errors?.['event.token.text']).toBeDefined()
  })

  it('rejects an unknown emitted event name as a contract violation', async () => {
    const error = await sseStream(client.modules.chat.unknownEvent, {}).catch(
      (e: unknown) => e
    )

    expect(error).toBeInstanceOf(RichError)
    expect((error as RichError).code).toBe('RESPONSE_CONTRACT_VIOLATION')
  })
})
