import { io as mockIo } from 'socket.io-client'
import type { AnySchema } from '@tahanabavi/typefetch'
import { SocketClient } from '../client'
import { defineSocketContracts } from '../contract'
import { SocketValidationError } from '../errors'

jest.mock('socket.io-client')

function createMockSocket() {
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const sent: Array<{ event: string; payload: unknown; hasAck: boolean }> = []
  const socket = {
    connected: true,
    id: 'mock-socket-id',
    listeners,
    sent,
    on(event: string, handler: (...args: any[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return socket
    },
    off() {
      return socket
    },
    removeAllListeners() {
      listeners.clear()
      return socket
    },
    emit(event: string, payload: unknown, ack?: (raw: unknown) => void) {
      sent.push({ event, payload, hasAck: typeof ack === 'function' })
      if (ack) socket.pendingAck = ack
      return socket
    },
    connect() {
      socket.connected = true
      return socket
    },
    disconnect() {
      socket.connected = false
      return socket
    },
    get volatile() {
      return socket
    },
    pendingAck: undefined as undefined | ((raw: unknown) => void),
    receive(event: string, payload: unknown) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload)
    },
  }
  return socket
}

function standardSchema(
  vendor: string,
  check: (value: unknown) => boolean,
  transform: (value: any) => any = (value) => value
): AnySchema {
  return {
    '~standard': {
      version: 1,
      vendor,
      validate(value: unknown) {
        if (check(value)) return { value: transform(value) }
        return {
          issues: [
            {
              message: `Invalid ${vendor} value`,
              path: [{ key: 'field' }],
            },
          ],
        }
      },
    },
  } as AnySchema
}

const textSchema = standardSchema(
  'valibot',
  (v) => typeof (v as any)?.text === 'string',
  (v) => ({ text: (v as any).text.trim() })
)
const ackSchema = standardSchema(
  'valibot',
  (v) => typeof (v as any)?.id === 'string'
)
const messageSchema = standardSchema(
  'valibot',
  (v) =>
    typeof (v as any)?.text === 'string' &&
    typeof (v as any)?.user === 'string',
  (v) => ({ text: (v as any).text.trim(), user: (v as any).user })
)

const contracts = defineSocketContracts({
  chat: {
    sendMessage: {
      direction: 'client->server',
      request: textSchema,
      ack: ackSchema,
    },
    typing: {
      direction: 'client->server',
      request: textSchema,
    },
    message: {
      direction: 'server->client',
      payload: messageSchema,
    },
  },
})

let socket: ReturnType<typeof createMockSocket>

beforeEach(() => {
  jest.clearAllMocks()
  socket = createMockSocket()
  ;(mockIo as unknown as jest.Mock).mockReturnValue(socket)
})

function makeClient(overrides: Record<string, unknown> = {}) {
  const client = new SocketClient(
    { url: 'http://localhost:3001', onValidationError: () => {}, ...overrides },
    contracts
  )
  client.connect()
  return client
}

describe('typesocket Standard Schema contracts', () => {
  it('validates and transforms outbound, ack and inbound frames', async () => {
    const client = makeClient()
    const handler = jest.fn()
    client.modules.chat.message.on(handler)

    const promise = client.modules.chat.sendMessage({ text: '  hi  ' } as any)
    expect(socket.sent[0]).toEqual({
      event: 'chat.sendMessage',
      payload: { text: 'hi' },
      hasAck: true,
    })
    socket.pendingAck!({ id: 'm1' })
    await expect(promise).resolves.toEqual({ id: 'm1' })

    socket.receive('chat.message', { text: '  hello  ', user: 'ada' })
    expect(handler).toHaveBeenCalledWith({ text: 'hello', user: 'ada' })
  })

  it('reports validation issues with normalized paths', () => {
    const client = makeClient()

    expect(() =>
      client.modules.chat.typing({ text: 42 } as any)
    ).toThrow(SocketValidationError)

    try {
      client.modules.chat.typing({ text: 42 } as any)
    } catch (error) {
      const validation = error as SocketValidationError
      expect(validation.issues).toEqual([
        expect.objectContaining({
          message: 'Invalid valibot value',
          path: [{ key: 'field' }],
        }),
      ])
    }
  })

  it('routes invalid inbound frames to onValidationError', () => {
    const onValidationError = jest.fn()
    const client = makeClient({ onValidationError })
    const handler = jest.fn()
    client.modules.chat.message.on(handler)

    socket.receive('chat.message', { text: 123, user: 'ada' })
    expect(handler).not.toHaveBeenCalled()
    expect(onValidationError).toHaveBeenCalledTimes(1)
    expect(onValidationError.mock.calls[0][0]).toBeInstanceOf(
      SocketValidationError
    )
  })

  it('rejects an unsupported schema at client construction, naming the event', () => {
    expect(
      () =>
        new SocketClient(
          { url: 'http://localhost:3001' },
          {
            chat: {
              broken: {
                direction: 'client->server',
                request: {} as any,
              },
            },
          }
        )
    ).toThrow(/chat\.broken.*unsupported `request` schema/)
  })

  it('fails clearly when a schema validates asynchronously', () => {
    const asyncSchema: AnySchema = {
      '~standard': {
        version: 1,
        vendor: 'valibot',
        validate: async () => ({ value: { text: 'ok' } }),
      },
    } as AnySchema
    const client = new SocketClient(
      { url: 'http://localhost:3001', autoConnect: false },
      defineSocketContracts({
        chat: {
          send: { direction: 'client->server', request: asyncSchema },
        },
      })
    )
    client.connect()

    expect(() => client.modules.chat.send({ text: 'ok' } as any)).toThrow(
      /validates asynchronously/
    )
  })
})
