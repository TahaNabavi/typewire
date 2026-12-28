import type { Socket } from 'socket.io-client'

import { SocketError, type ErrorLike } from './errors'

/**
 * Cross-tab leader election for a SocketClient.
 *
 * Self-contained on purpose: typesocket stays dependency-free, so this module
 * speaks the small wire it needs over BroadcastChannel instead of importing
 * `@tahanabavi/typewire-sync`. It is the same algorithm (hold a Web Lock for
 * the tab's lifetime, fan frames over a channel), narrowed to one job: one
 * socket per browser, with every tab's handlers and middleware still running
 * locally.
 */

const PROTOCOL_VERSION = 1 as const
const NAME_PREFIX = 'typewire-socket'

type WireMessage =
  | { p: typeof PROTOCOL_VERSION; t: 'hello'; from: string }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'state'
      from: string
      connected: boolean
      socketId?: string
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'connect'
      from: string
      socketId?: string
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'disconnect'
      from: string
      reason: string
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'connect_error'
      from: string
      error: ErrorLike
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'inbound'
      from: string
      event: string
      payload: unknown
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'emit'
      from: string
      reqId: string
      event: string
      payload: unknown
      expectsAck: boolean
      volatile?: boolean
    }
  | {
      p: typeof PROTOCOL_VERSION
      t: 'ack'
      from: string
      to: string
      reqId: string
      ok: boolean
      data?: unknown
      error?: ErrorLike
    }

type LockManagerLike = {
  request(
    name: string,
    options: {
      mode?: 'exclusive' | 'shared'
      signal?: AbortSignal
      ifAvailable?: boolean
    },
    callback: (lock: { name: string } | null) => unknown
  ): Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isWireMessage(value: unknown): value is WireMessage {
  if (!isRecord(value)) return false
  if (value.p !== PROTOCOL_VERSION) return false
  if (typeof value.from !== 'string' || value.from.length === 0) return false
  switch (value.t) {
    case 'hello':
      return true
    case 'state':
      return (
        typeof value.connected === 'boolean' &&
        (value.socketId === undefined || typeof value.socketId === 'string')
      )
    case 'connect':
      return value.socketId === undefined || typeof value.socketId === 'string'
    case 'disconnect':
      return typeof value.reason === 'string'
    case 'connect_error':
      return isRecord(value.error) && typeof value.error.message === 'string'
    case 'inbound':
      return typeof value.event === 'string' && 'payload' in value
    case 'emit':
      return (
        typeof value.reqId === 'string' &&
        typeof value.event === 'string' &&
        typeof value.expectsAck === 'boolean' &&
        (value.volatile === undefined || typeof value.volatile === 'boolean') &&
        'payload' in value
      )
    case 'ack':
      return (
        typeof value.to === 'string' &&
        typeof value.reqId === 'string' &&
        typeof value.ok === 'boolean'
      )
    default:
      return false
  }
}

function getLockManager(): LockManagerLike | undefined {
  // `window` guard matters in Node 24: it exposes a `navigator.locks` shaped
  // object even though there is no browser tab to lead.
  if (typeof window === 'undefined') return undefined
  if (typeof navigator === 'undefined') return undefined
  const locks = (navigator as { locks?: LockManagerLike }).locks
  return typeof locks?.request === 'function' ? locks : undefined
}

function createChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel !== 'function') return null
  try {
    return new BroadcastChannel(name)
  } catch {
    return null
  }
}

function mintInstanceId(): string {
  return `sk_${Math.random().toString(36).slice(2, 10)}`
}

export interface LeaderOnlyHooks {
  /** Opens the one real socket. Only called in the elected tab. */
  openLeaderSocket(): Socket
  /** Tears the leader socket down without firing local lifecycle events. */
  closeLeaderSocket(): void
  getLeaderSocket(): Socket | null
  onSharedConnect(socketId: string | undefined): void
  onSharedDisconnect(reason: string): void
  onSharedConnectError(error: ErrorLike): void
  onSharedInbound(event: string, payload: unknown): void
}

export interface LeaderOnlyWriteOptions {
  volatile?: boolean
  ack?: (raw: unknown) => void
  fail?: (error: Error) => void
}

export interface LeaderOnlyCoordinator {
  connect(): void
  disconnect(): void
  destroy(): void
  isActive(): boolean
  isLeader(): boolean
  isConnected(): boolean
  socketId(): string | undefined
  write(
    event: string,
    payload: unknown,
    options?: LeaderOnlyWriteOptions
  ): () => void
  broadcastInbound(event: string, payload: unknown): void
  broadcastConnect(socketId: string | undefined): void
  broadcastDisconnect(reason: string): void
  broadcastConnectError(error: ErrorLike): void
}

/**
 * Returns `null` when this environment cannot elect a leader, in which case
 * the client falls back to one socket per tab (the pre-leaderOnly behaviour).
 */
export function createLeaderOnly(
  name: string,
  hooks: LeaderOnlyHooks
): LeaderOnlyCoordinator | null {
  const locks = getLockManager()
  if (!locks) return null

  const base = `${NAME_PREFIX}:${name}`
  const channel = createChannel(`${base}/channel`)
  if (!channel) return null

  const instanceId = mintInstanceId()
  const pendingAcks = new Map<
    string,
    {
      ack?: (raw: unknown) => void
      fail?: (error: Error) => void
    }
  >()
  let requestCounter = 0

  let destroyed = false
  let active = false
  let leader = false
  let releaseHeldLock: (() => void) | null = null
  let pendingController: AbortController | null = null
  let sharedConnected = false
  let sharedSocketId: string | undefined

  const post = (message: WireMessage) => {
    try {
      channel.postMessage(message)
    } catch {
      // A non-cloneable payload must not take down the tab; it simply doesn't
      // cross the channel.
    }
  }

  const postState = () => {
    if (!leader) return
    const socket = hooks.getLeaderSocket()
    const connected = Boolean(socket?.connected)
    post({
      p: PROTOCOL_VERSION,
      t: 'state',
      from: instanceId,
      connected,
      ...(connected && socket?.id ? { socketId: socket.id } : {}),
    })
  }

  const emitThroughLeaderSocket = (
    event: string,
    payload: unknown,
    volatile: boolean,
    ack?: (raw: unknown) => void
  ): boolean => {
    const socket = hooks.getLeaderSocket()
    if (!socket || !socket.connected) return false
    const target = volatile ? socket.volatile : socket
    if (ack) target.emit(event, payload, ack)
    else target.emit(event, payload)
    return true
  }

  const openAsLeader = (): boolean => {
    leader = true
    try {
      hooks.openLeaderSocket()
    } catch (error) {
      leader = false
      console.error('[typesocket] leader-only could not open socket', error)
      return false
    }
    postState()
    return true
  }

  const startElection = () => {
    if (
      !active ||
      leader ||
      destroyed ||
      pendingController ||
      releaseHeldLock
    ) {
      return
    }
    const controller = new AbortController()
    pendingController = controller
    let request: Promise<unknown>
    try {
      request = locks.request(
        `${base}/leader`,
        { mode: 'exclusive', signal: controller.signal },
        () => {
          if (pendingController === controller) pendingController = null
          if (!active || destroyed) return undefined
          if (!openAsLeader()) return undefined
          // Holding the lock until this promise resolves *is* the election:
          // the browser releases it if the tab dies.
          return new Promise<void>((resolve) => {
            releaseHeldLock = resolve
          })
        }
      )
    } catch (error) {
      request = Promise.reject(error)
    }

    Promise.resolve(request).catch((error: unknown) => {
      if (pendingController === controller) pendingController = null
      if (controller.signal.aborted || destroyed) return
      console.error('[typesocket] leader-only election failed', error)
      // A runtime lock failure should degrade to a local socket rather than
      // leaving the client permanently disconnected.
      if (active && !leader) openAsLeader()
    })
  }

  const stopElection = () => {
    if (pendingController) {
      const controller = pendingController
      pendingController = null
      controller.abort()
    }
    if (releaseHeldLock) {
      const release = releaseHeldLock
      releaseHeldLock = null
      release()
    }
  }

  const handleMessage = (message: WireMessage) => {
    if (!active || message.from === instanceId) return

    switch (message.t) {
      case 'hello':
        // A late joiner asks whether the shared socket is already connected.
        if (leader) postState()
        return
      case 'state':
        if (leader) return
        if (message.connected) {
          if (!sharedConnected) {
            sharedConnected = true
            sharedSocketId = message.socketId
            hooks.onSharedConnect(message.socketId)
          } else if (message.socketId) {
            sharedSocketId = message.socketId
          }
        } else if (sharedConnected) {
          sharedConnected = false
          sharedSocketId = undefined
          hooks.onSharedDisconnect('transport close')
        }
        return
      case 'connect':
        if (leader) return
        if (!sharedConnected) {
          sharedConnected = true
          sharedSocketId = message.socketId
          hooks.onSharedConnect(message.socketId)
        } else if (
          message.socketId !== undefined &&
          message.socketId !== sharedSocketId
        ) {
          // A new leader took over without the old one announcing a
          // disconnect (it died). Report the break, then the new socket.
          sharedSocketId = message.socketId
          hooks.onSharedDisconnect('transport close')
          hooks.onSharedConnect(message.socketId)
        }
        return
      case 'disconnect':
        if (leader) return
        if (sharedConnected) {
          sharedConnected = false
          sharedSocketId = undefined
          hooks.onSharedDisconnect(message.reason)
        }
        return
      case 'connect_error':
        if (leader) return
        hooks.onSharedConnectError(message.error)
        return
      case 'inbound':
        if (leader) return
        if (sharedConnected) {
          hooks.onSharedInbound(message.event, message.payload)
        }
        return
      case 'ack': {
        if (leader) return
        if (message.to !== instanceId) return
        const pending = pendingAcks.get(message.reqId)
        if (!pending) return
        pendingAcks.delete(message.reqId)
        if (message.ok) {
          pending.ack?.(message.data)
        } else {
          const error = new SocketError(
            message.error?.message ?? '[typesocket] emit failed in leader tab',
            message.error?.code ?? 'ERR_SOCKET_ACK'
          )
          pending.fail?.(error)
        }
        return
      }
      case 'emit': {
        if (!leader) return
        const socket = hooks.getLeaderSocket()
        if (!socket || !socket.connected) {
          if (message.expectsAck) {
            post({
              p: PROTOCOL_VERSION,
              t: 'ack',
              from: instanceId,
              to: message.from,
              reqId: message.reqId,
              ok: false,
              error: {
                message: '[typesocket] socket is not connected',
                code: 'ERR_SOCKET_CONNECT',
              },
            })
          }
          return
        }
        if (!message.expectsAck) {
          emitThroughLeaderSocket(
            message.event,
            message.payload,
            Boolean(message.volatile)
          )
          return
        }
        emitThroughLeaderSocket(
          message.event,
          message.payload,
          Boolean(message.volatile),
          (raw: unknown) => {
            post({
              p: PROTOCOL_VERSION,
              t: 'ack',
              from: instanceId,
              to: message.from,
              reqId: message.reqId,
              ok: true,
              data: raw,
            })
          }
        )
        return
      }
    }
  }

  channel.onmessage = (event: MessageEvent) => {
    if (destroyed) return
    if (isWireMessage(event.data)) handleMessage(event.data)
  }

  const disconnect = () => {
    if (!active && !leader) return
    const wasLeader = leader
    active = false
    leader = false
    sharedConnected = false
    sharedSocketId = undefined
    if (wasLeader) {
      post({
        p: PROTOCOL_VERSION,
        t: 'disconnect',
        from: instanceId,
        reason: 'io client disconnect',
      })
    }
    stopElection()
    if (wasLeader) hooks.closeLeaderSocket()
    pendingAcks.clear()
  }

  return {
    connect() {
      if (destroyed || active) return
      active = true
      post({ p: PROTOCOL_VERSION, t: 'hello', from: instanceId })
      startElection()
    },
    disconnect,
    destroy() {
      if (destroyed) return
      disconnect()
      destroyed = true
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // Already closed.
      }
    },
    isActive: () => active,
    isLeader: () => leader,
    isConnected() {
      if (!active) return false
      if (leader) return Boolean(hooks.getLeaderSocket()?.connected)
      return sharedConnected
    },
    socketId() {
      if (leader) return hooks.getLeaderSocket()?.id
      return sharedConnected ? sharedSocketId : undefined
    },
    write(event, payload, options = {}) {
      if (!active) {
        options.fail?.(
          new SocketError(
            '[typesocket] client is not connected',
            'ERR_SOCKET_NOT_CONNECTED'
          )
        )
        return () => {}
      }

      if (leader) {
        const sent = emitThroughLeaderSocket(
          event,
          payload,
          Boolean(options.volatile),
          options.ack
        )
        if (!sent) {
          options.fail?.(
            new SocketError(
              '[typesocket] socket is not connected',
              'ERR_SOCKET_NOT_CONNECTED'
            )
          )
        }
        return () => {}
      }

      requestCounter += 1
      const reqId = `${instanceId}:${requestCounter}`
      if (options.ack || options.fail) {
        pendingAcks.set(reqId, { ack: options.ack, fail: options.fail })
      }
      post({
        p: PROTOCOL_VERSION,
        t: 'emit',
        from: instanceId,
        reqId,
        event,
        payload,
        expectsAck: Boolean(options.ack),
        ...(options.volatile ? { volatile: true } : {}),
      })
      return () => {
        pendingAcks.delete(reqId)
      }
    },
    broadcastInbound(event, payload) {
      if (!active || !leader) return
      post({
        p: PROTOCOL_VERSION,
        t: 'inbound',
        from: instanceId,
        event,
        payload,
      })
    },
    broadcastConnect(socketId) {
      if (!active || !leader) return
      post({
        p: PROTOCOL_VERSION,
        t: 'connect',
        from: instanceId,
        ...(socketId !== undefined ? { socketId } : {}),
      })
    },
    broadcastDisconnect(reason) {
      if (!active || !leader) return
      post({
        p: PROTOCOL_VERSION,
        t: 'disconnect',
        from: instanceId,
        reason,
      })
    },
    broadcastConnectError(error) {
      if (!active || !leader) return
      post({
        p: PROTOCOL_VERSION,
        t: 'connect_error',
        from: instanceId,
        error,
      })
    },
  }
}

export { PROTOCOL_VERSION as LEADER_ONLY_PROTOCOL_VERSION }
