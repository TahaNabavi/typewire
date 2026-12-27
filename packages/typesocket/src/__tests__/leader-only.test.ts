import { io as mockIo } from 'socket.io-client'
import { z } from 'zod'

import { SocketClient } from '../client'
import { defineSocketContracts } from '../contract'

jest.mock('socket.io-client')

type Ack = (raw: unknown) => void

function createMockSocket(id: string) {
  let connected = false
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const sent: Array<{ event: string; payload: unknown; hasAck: boolean }> = []
  let pendingAck: Ack | undefined

  const socket = {
    id,
    listeners,
    sent,
    on(event: string, handler: (...args: any[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return socket
    },
    removeAllListeners() {
      listeners.clear()
      return socket
    },
    emit(event: string, payload: unknown, ack?: Ack) {
      sent.push({ event, payload, hasAck: typeof ack === 'function' })
      if (ack) pendingAck = ack
      return socket
    },
    connect() {
      connected = true
      return socket
    },
    disconnect() {
      connected = false
      return socket
    },
    get connected() {
      return connected
    },
    get volatile() {
      return socket
    },
    get pendingAck() {
      return pendingAck
    },
    fireConnect() {
      connected = true
      for (const handler of [...(listeners.get('connect') ?? [])]) {
        handler()
      }
    },
    fireDisconnect(reason = 'transport close') {
      connected = false
      for (const handler of [...(listeners.get('disconnect') ?? [])]) {
        handler(reason)
      }
    },
    fireConnectError(message: string) {
      for (const handler of [...(listeners.get('connect_error') ?? [])]) {
        handler(new Error(message))
      }
    },
    receive(event: string, payload: unknown) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload)
    },
  }

  return socket
}

const contracts = defineSocketContracts({
  chat: {
    sendMessage: {
      direction: 'client->server',
      request: z.object({ text: z.string() }),
      ack: z.object({ id: z.string() }),
    },
    typing: {
      direction: 'client->server',
      request: z.object({ isTyping: z.boolean() }),
    },
    message: {
      direction: 'server->client',
      payload: z.object({ text: z.string() }),
    },
  },
})

/* ============================================================================
 * Simulated browser: a shared BroadcastChannel hub and Web Locks registry across
 * N SocketClient instances in this process.
 * ========================================================================== */

let channels: Set<FakeBroadcastChannel>

class FakeBroadcastChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null

  constructor(readonly name: string) {
    channels.add(this)
  }

  postMessage(data: unknown) {
    for (const other of [...channels]) {
      if (other === this || other.name !== this.name) continue
      other.onmessage?.({ data })
    }
  }

  close() {
    channels.delete(this)
  }
}

type Waiter = {
  grant: () => void
  signal?: AbortSignal
  onAbort?: () => void
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function createFakeLocks() {
  const held = new Set<string>()
  const waiters = new Map<string, Waiter[]>()

  const drain = (name: string) => {
    if (held.has(name)) return
    const list = waiters.get(name)
    if (!list?.length) return
    const next = list.shift()!
    if (!list.length) waiters.delete(name)
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener('abort', next.onAbort)
    }
    next.grant()
  }

  return {
    request(
      name: string,
      options: { signal?: AbortSignal },
      callback: (lock: { name: string } | null) => unknown
    ): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const grant = () => {
          held.add(name)
          let released = false
          const release = () => {
            if (released) return
            released = true
            held.delete(name)
            drain(name)
          }
          let result: unknown
          try {
            result = callback({ name })
          } catch (error) {
            release()
            reject(error)
            return
          }
          Promise.resolve(result).then(
            (value) => {
              release()
              resolve(value)
            },
            (error) => {
              release()
              reject(error)
            }
          )
        }

        if (!held.has(name)) {
          grant()
          return
        }
        if (options.signal?.aborted) {
          reject(abortError())
          return
        }
        const waiter: Waiter = { grant, signal: options.signal }
        const list = waiters.get(name) ?? []
        list.push(waiter)
        waiters.set(name, list)
        if (options.signal) {
          const onAbort = () => {
            const index = list.indexOf(waiter)
            if (index >= 0) list.splice(index, 1)
            reject(abortError())
          }
          waiter.onAbort = onAbort
          options.signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    },
  }
}

const originalBroadcastChannel = (globalThis as any).BroadcastChannel
const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
const originalWindow = (globalThis as any).window
const nav: any = (globalThis as any).navigator
const originalLocksDescriptor =
  nav && Object.getOwnPropertyDescriptor(nav, 'locks')

let sockets: ReturnType<typeof createMockSocket>[]
let lockManager: ReturnType<typeof createFakeLocks>

beforeEach(() => {
  jest.useRealTimers()
  channels = new Set()
  sockets = []
  ;(mockIo as unknown as jest.Mock).mockImplementation(() => {
    const socket = createMockSocket(`socket-${sockets.length + 1}`)
    sockets.push(socket)
    return socket
  })

  ;(globalThis as any).BroadcastChannel = FakeBroadcastChannel
  Object.defineProperty(globalThis, 'window', {
    value: globalThis,
    configurable: true,
  })
  lockManager = createFakeLocks()
  const targetNav =
    nav ??
    ((globalThis as any).navigator = {} as Navigator)
  Object.defineProperty(targetNav, 'locks', {
    value: lockManager,
    configurable: true,
  })
})

afterEach(() => {
  for (const client of liveClients) client.destroy()
  liveClients.length = 0

  if (originalBroadcastChannel === undefined) {
    delete (globalThis as any).BroadcastChannel
  } else {
    ;(globalThis as any).BroadcastChannel = originalBroadcastChannel
  }
  if (hadWindow) {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
    })
  } else {
    delete (globalThis as any).window
  }
  if (nav) {
    if (originalLocksDescriptor) {
      Object.defineProperty(nav, 'locks', originalLocksDescriptor)
    } else {
      delete nav.locks
    }
  }
})

const liveClients: Array<SocketClient<typeof contracts>> = []

function makeTab(options: Record<string, unknown> = {}) {
  const client = new SocketClient(
    {
      url: 'http://localhost:3001',
      leaderOnly: true,
      leaderName: 'test-socket',
      onValidationError: () => {},
      ...options,
    },
    contracts
  )
  liveClients.push(client)
  client.connect()
  return client
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('leaderOnly', () => {
  it('opens one socket per browser and fans inbound frames to every tab', async () => {
    const tab1 = makeTab()
    expect(sockets).toHaveLength(1)
    const leaderSocket = sockets[0]!

    const tab2 = makeTab()
    expect(sockets).toHaveLength(1)

    const seen1: string[] = []
    const seen2: string[] = []
    tab1.modules.chat.message.on((m) => seen1.push(m.text))
    tab2.modules.chat.message.on((m) => seen2.push(m.text))

    leaderSocket.fireConnect()
    await flush()

    expect(tab1.connected).toBe(true)
    expect(tab2.connected).toBe(true)
    expect(tab2.id).toBe(leaderSocket.id)

    leaderSocket.receive('chat.message', { text: 'hello' })
    expect(seen1).toEqual(['hello'])
    expect(seen2).toEqual(['hello'])
  })

  it('routes a follower emit and its ack through the leader socket', async () => {
    const tab1 = makeTab()
    const leaderSocket = sockets[0]!
    const tab2 = makeTab()
    leaderSocket.fireConnect()
    await flush()

    let followerOutbound = 0
    tab2.instrument({
      on: (event) => {
        if (event.type === 'outbound') followerOutbound += 1
      },
    })

    const acked = tab2.modules.chat.sendMessage({ text: 'hi' })
    expect(leaderSocket.sent).toEqual([
      { event: 'chat.sendMessage', payload: { text: 'hi' }, hasAck: true },
    ])
    expect(followerOutbound).toBe(1)

    leaderSocket.pendingAck?.({ id: 'ack-1' })
    await expect(acked).resolves.toEqual({ id: 'ack-1' })

    tab2.modules.chat.typing({ isTyping: true })
    expect(leaderSocket.sent[1]).toEqual({
      event: 'chat.typing',
      payload: { isTyping: true },
      hasAck: false,
    })
    expect(tab1.modules.chat.sendMessage.eventId).toBe('chat.sendMessage')
  })

  it('learns that the leader is already connected when joining late', async () => {
    makeTab()
    const leaderSocket = sockets[0]!
    leaderSocket.fireConnect()
    await flush()

    const tab2 = makeTab()
    await flush()
    expect(sockets).toHaveLength(1)
    expect(tab2.connected).toBe(true)
    expect(tab2.id).toBe(leaderSocket.id)
  })

  it('moves leadership to the next tab when the leader disconnects', async () => {
    const tab1 = makeTab()
    const leaderSocket = sockets[0]!
    leaderSocket.fireConnect()
    const tab2 = makeTab()
    await flush()

    const events2: string[] = []
    tab2.onDisconnect(() => events2.push('disconnect'))
    tab2.onConnect(() => events2.push('connect'))

    tab1.disconnect()
    await flush()

    expect(events2).toContain('disconnect')
    expect(sockets).toHaveLength(2)
    const nextLeaderSocket = sockets[1]!
    expect(tab2.connected).toBe(false)
    nextLeaderSocket.fireConnect()
    expect(events2).toEqual(['disconnect', 'connect'])
    expect(tab2.connected).toBe(true)
  })

  it('fans lifecycle errors from the leader to followers', async () => {
    makeTab()
    const leaderSocket = sockets[0]!
    const tab2 = makeTab()
    const errors: string[] = []
    tab2.onConnectError((error) => errors.push(error.message))
    leaderSocket.fireConnectError('nope')
    expect(errors).toEqual(['nope'])
  })

  it('degrades to one socket per tab when Web Locks is unavailable', () => {
    Object.defineProperty((globalThis as any).navigator, 'locks', {
      value: undefined,
      configurable: true,
    })
    const tab1 = makeTab()
    const tab2 = makeTab()
    expect(sockets).toHaveLength(2)
    sockets[0]!.fireConnect()
    sockets[1]!.fireConnect()
    expect(tab1.connected).toBe(true)
    expect(tab2.connected).toBe(true)
    expect(tab1.id).not.toBe(tab2.id)
  })

  it('degrades to one socket per tab without a window (SSR)', () => {
    delete (globalThis as any).window
    makeTab()
    makeTab()
    expect(sockets).toHaveLength(2)
  })
})
