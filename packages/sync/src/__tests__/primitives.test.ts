import { createBroadcastChannel } from '../channel/broadcast'
import { createMemoryChannel, createNoopChannel } from '../channel/memory'
import { createStorageChannel } from '../channel/storage'
import type { ChannelAdapter } from '../channel/types'
import { getTabId, mintTabId } from '../tab-id'
import { createLockedError, createUnavailableError } from '../errors'
import { createLeader } from '../leader'
import { createLeaseLocks } from '../lock/lease'
import { createMemoryLocks, createNoopLocks } from '../lock/memory'
import { createWebLocks, hasWebLocks } from '../lock/web-locks'
import {
  effectivePolicy,
  isExcluded,
  matchesId,
  resolvePolicy,
} from '../policy'
import { isSyncMessage, PROTOCOL_VERSION, type SyncMessage } from '../protocol'
import { createTabSync } from '../tab-sync'
import { deferred, flushMicrotasks, waitFor } from './helpers'

function message(overrides: Partial<SyncMessage> = {}): SyncMessage {
  return {
    p: PROTOCOL_VERSION,
    tab: 'tab_a',
    at: 1000,
    seq: 1,
    t: 'user',
    topic: 'hello',
    payload: { n: 1 },
    ...overrides,
  } as SyncMessage
}

describe('tab id', () => {
  it('mints distinct, well-shaped ids', () => {
    const a = mintTabId()
    const b = mintTabId()
    expect(a).toMatch(/^tab_[0-9a-f]{8}$/)
    expect(b).toMatch(/^tab_[0-9a-f]{8}$/)
    expect(a).not.toBe(b)
  })

  it('caches one runtime id across calls', () => {
    expect(getTabId()).toBe(getTabId())
  })
})

describe('protocol guards', () => {
  it('accepts every documented body shape', () => {
    const bodies: SyncMessage[] = [
      message({ t: 'data', key: 'user.get|{}', id: 'user.get', data: 1 }),
      message({ t: 'hint', key: 'user.get|{}', id: 'user.get' }),
      message({ t: 'invalidate', ids: ['user.get'] }),
      message({ t: 'remove', key: 'user.get|{}', id: 'user.get' }),
      message({ t: 'claim', lock: 'x' }),
      message({ t: 'result', lock: 'x', ok: true, data: 1 }),
      message({ t: 'leader', state: 'claimed' }),
      message({ t: 'user', topic: 't', payload: null }),
    ]
    expect(bodies.every(isSyncMessage)).toBe(true)
  })

  it('rejects malformed envelopes and unknown bodies', () => {
    expect(isSyncMessage(null)).toBe(false)
    expect(isSyncMessage(message({ tab: '' }))).toBe(false)
    expect(isSyncMessage(message({ at: Number.NaN }))).toBe(false)
    expect(isSyncMessage(message({ seq: Number.POSITIVE_INFINITY }))).toBe(
      false
    )
    expect(isSyncMessage({ ...message(), t: 'nope' })).toBe(false)
    expect(
      isSyncMessage({ ...message(), t: 'invalidate', ids: [1] })
    ).toBe(false)
  })

  it('keeps version mismatches structurally valid so one layer drops them', () => {
    expect(isSyncMessage({ ...message(), p: 99 })).toBe(true)
  })
})

describe('policy resolution', () => {
  it('matches exact, module.* and * patterns', () => {
    expect(matchesId('user.get', 'user.get')).toBe(true)
    expect(matchesId('user.*', 'user.get')).toBe(true)
    expect(matchesId('user.*', 'users.get')).toBe(false)
    expect(matchesId('*', 'anything.at-all')).toBe(true)
  })

  it('prefers the most specific policy: exact, module.*, then *', () => {
    const policy = {
      '*': 'local' as const,
      'user.*': 'hint' as const,
      'user.get': 'mirror' as const,
    }
    expect(resolvePolicy('user.get', policy, 'query')).toBe('mirror')
    expect(resolvePolicy('user.list', policy, 'query')).toBe('hint')
    expect(resolvePolicy('auth.login', policy, 'query')).toBe('local')
  })

  it('defaults auth.* to hint and other queries to mirror, writes to local', () => {
    expect(resolvePolicy('auth.session', undefined, 'query')).toBe('hint')
    expect(resolvePolicy('user.get', undefined, 'query')).toBe('mirror')
    expect(resolvePolicy('cart.checkout', undefined, 'mutation')).toBe('local')
  })

  it('folds exclusions in as local', () => {
    expect(isExcluded('draft.save', ['draft.*'])).toBe(true)
    expect(
      effectivePolicy(
        'draft.save',
        { exclude: ['draft.*'], policy: { 'draft.save': 'mirror' } },
        'query'
      )
    ).toBe('local')
  })
})

describe('memory channel', () => {
  it('delivers to every other endpoint and never to the sender', () => {
    const hub = createMemoryChannel()
    const a = hub.connect()
    const b = hub.connect()
    const seenA: SyncMessage[] = []
    const seenB: SyncMessage[] = []
    a.subscribe((m) => seenA.push(m))
    b.subscribe((m) => seenB.push(m))

    const msg = message()
    a.post(msg)

    expect(seenA).toEqual([])
    expect(seenB).toEqual([msg])
    expect(hub.size()).toBe(2)
    expect(hub.getMessages()).toEqual([msg])
  })

  it('drops invalid messages and honours unsubscribe/close', () => {
    const hub = createMemoryChannel()
    const a = hub.connect()
    const b = hub.connect()
    const seen: unknown[] = []
    const off = b.subscribe((m) => seen.push(m))

    a.post({ not: 'a message' } as unknown as SyncMessage)
    expect(seen).toEqual([])

    off()
    a.post(message())
    expect(seen).toEqual([])

    const c = hub.connect()
    const seenC: unknown[] = []
    c.subscribe((m) => seenC.push(m))
    b.close()
    a.post(message())
    expect(seenC).toHaveLength(1)
    expect(hub.size()).toBe(2)
  })

  it('noop channel is inert and safe', () => {
    const noop = createNoopChannel()
    expect(noop.kind).toBe('noop')
    const off = noop.subscribe(() => {
      throw new Error('never called')
    })
    expect(() => noop.post(message())).not.toThrow()
    off()
    expect(() => noop.close()).not.toThrow()
  })
})

describe('storage and broadcast fallbacks without browser globals', () => {
  it('falls back to a noop channel when localStorage/window are absent', () => {
    const channel = createStorageChannel({ name: 'test' })
    expect(channel.kind).toBe('noop')
  })

  it('falls back to noop locks when navigator.locks is absent', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: undefined,
        configurable: true,
      })
      expect(hasWebLocks()).toBe(false)
      const locks = createWebLocks()
      expect(locks.reliable).toBe(false)
      expect(locks.kind).toBe('noop')
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous)
      else delete (globalThis as { navigator?: unknown }).navigator
    }
  })

  it('creates a BroadcastChannel adapter when the constructor exists, else noop', () => {
    const channel = createBroadcastChannel({ channelName: 'typewire-test-bc' })
    expect(['broadcast', 'noop']).toContain(channel.kind)
    channel.close()
  })
})

describe('memory locks', () => {
  it('grants one exclusive holder and reports busy with ifAvailable', async () => {
    const locks = createMemoryLocks()
    expect(locks.reliable).toBe(true)

    const handle = await locks.acquire('checkout')
    expect(handle).not.toBeNull()
    expect(await locks.acquire('checkout', { ifAvailable: true })).toBeNull()

    handle!.release()
    const again = await locks.acquire('checkout', { ifAvailable: true })
    expect(again).not.toBeNull()
    again!.release()
  })

  it('queues exclusive waiters in FIFO order and drains on release', async () => {
    const locks = createMemoryLocks()
    const first = await locks.acquire('q')
    const order: string[] = []

    const p2 = locks.acquire('q').then((h) => {
      order.push('second')
      return h
    })
    const p3 = locks.acquire('q').then((h) => {
      order.push('third')
      return h
    })

    expect(order).toEqual([])
    first!.release()
    const second = await p2
    expect(order).toEqual(['second'])
    second!.release()
    const third = await p3
    expect(order).toEqual(['second', 'third'])
    third!.release()
  })

  it('supports shared holders and lets an exclusive waiter in after them', async () => {
    const locks = createMemoryLocks()
    const s1 = await locks.acquire('db', { mode: 'shared' })
    const s2 = await locks.acquire('db', { mode: 'shared' })
    expect(s1 && s2).toBeTruthy()
    expect(
      await locks.acquire('db', { ifAvailable: true })
    ).toBeNull()

    const exclusive = locks.acquire('db')
    s1!.release()
    s2!.release()
    const e = await exclusive
    expect(e).not.toBeNull()
    e!.release()
  })

  it('resolves null when a waiter signal aborts', async () => {
    const locks = createMemoryLocks()
    const first = await locks.acquire('x')
    const controller = new AbortController()
    const pending = locks.acquire('x', { signal: controller.signal })
    controller.abort()
    expect(await pending).toBeNull()
    first!.release()
    const after = await locks.acquire('x', { ifAvailable: true })
    expect(after).not.toBeNull()
    after!.release()
  })

  it('noop adapter always grants and reports unreliable', async () => {
    const locks = createNoopLocks()
    expect(locks.reliable).toBe(false)
    const first = await locks.acquire('x')
    const second = await locks.acquire('x', { ifAvailable: true })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    first!.release()
    second!.release()
  })
})

describe('lease locks', () => {
  it('coordinates claims over the channel and reports unreliable', async () => {
    const hub = createMemoryChannel()
    const channelA = hub.connect()
    const channelB = hub.connect()
    const a = createLeaseLocks(channelA, {
      tabId: 'tab_a',
      leaseMs: 50,
      heartbeatMs: 10,
    })
    const b = createLeaseLocks(channelB, {
      tabId: 'tab_b',
      leaseMs: 50,
      heartbeatMs: 10,
    })
    expect(a.reliable).toBe(false)

    const held = await a.acquire('checkout')
    expect(held).not.toBeNull()
    expect(await b.acquire('checkout', { ifAvailable: true })).toBeNull()

    held!.release()
    const next = await b.acquire('checkout', { ifAvailable: true })
    expect(next).not.toBeNull()
    next!.release()
  })
})

describe('leader election', () => {
  it('runs whenLeader only in the holder and promotes the next tab on close', async () => {
    const locks = createMemoryLocks()
    const a = createLeader({
      name: 'app',
      locks,
      post: () => {},
    })
    const b = createLeader({
      name: 'app',
      locks,
      post: () => {},
    })
    const runs: string[] = []
    const statesB: boolean[] = []

    a.whenLeader(() => runs.push('a'))
    b.whenLeader(() => runs.push('b'))
    b.subscribe((isLeader) => statesB.push(isLeader))

    await flushMicrotasks()
    expect(a.isLeader()).toBe(true)
    expect(b.isLeader()).toBe(false)
    expect(runs).toEqual(['a'])

    a.close()
    await waitFor(() => b.isLeader())
    expect(runs).toEqual(['a', 'b'])
    expect(statesB).toEqual([true])

    b.close()
    expect(b.isLeader()).toBe(false)
  })

  it('runs immediately when the tab is already leader', async () => {
    const locks = createMemoryLocks()
    const leader = createLeader({ name: 'app', locks, post: () => {} })
    await flushMicrotasks()
    let runs = 0
    const off = leader.whenLeader(() => {
      runs += 1
    })
    expect(runs).toBe(1)
    off()
    leader.close()
  })
})

describe('primitives (Tier 3)', () => {
  it('locks, emits and receives topics between tabs', async () => {
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    const a = createTabSync({
      name: 'app',
      tab: 'tab_a',
      channel: hub.connect(),
      locks,
    })
    const b = createTabSync({
      name: 'app',
      tab: 'tab_b',
      channel: hub.connect(),
      locks,
    })

    const order: string[] = []
    let release!: () => void
    const first = a.lock('checkout', async () => {
      order.push('a:start')
      await new Promise<void>((resolve) => {
        release = resolve
      })
      order.push('a:end')
      return 'done-a'
    })
    await waitFor(() => typeof release === 'function')
    const busy = await b.lock('checkout', () => 'never', {
      ifAvailable: true,
    })
    expect(busy).toBeNull()
    const waiting = b.lock('checkout', () => {
      order.push('b:start')
      return 'done-b'
    })
    await flushMicrotasks()
    expect(order).toEqual(['a:start'])

    release()
    expect(await first).toBe('done-a')
    expect(await waiting).toBe('done-b')
    expect(order).toEqual(['a:start', 'a:end', 'b:start'])

    const seen: Array<{ payload: unknown; tab: string; seq: number }> = []
    const off = b.on<{ id: number }>('cart:changed', (payload, meta) => {
      seen.push({ payload, tab: meta.tab, seq: meta.seq })
    })
    a.emit('cart:changed', { id: 4 })
    expect(seen).toEqual([
      { payload: { id: 4 }, tab: 'tab_a', seq: expect.any(Number) },
    ])
    expect(seen[0]!.seq).toBeGreaterThan(0)
    off()
    a.emit('cart:changed', { id: 5 })
    expect(seen).toHaveLength(1)

    expect(a.reliable).toBe(true)
    a.close()
    b.close()
  })

  it('drops user topics from a message with another protocol or app version', async () => {
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    const b = createTabSync({
      name: 'app',
      tab: 'tab_b',
      app: '1.0.0',
      channel: hub.connect(),
      locks,
    })
    const injector = hub.connect()
    const seen: unknown[] = []
    b.on('topic', (payload) => seen.push(payload))

    injector.post(
      message({
        p: 2 as typeof PROTOCOL_VERSION,
        topic: 'topic',
        payload: 'wrong-protocol',
      })
    )
    injector.post(
      message({
        app: '2.0.0',
        topic: 'topic',
        payload: 'wrong-app',
      })
    )
    injector.post(
      message({
        app: '1.0.0',
        topic: 'topic',
        payload: 'right',
      })
    )

    expect(seen).toEqual(['right'])
    b.close()
  })

  it('throws typed locked and unavailable errors with the family shape', () => {
    const locked = createLockedError('tab_7f3')
    expect(locked).toMatchObject({
      name: 'SyncError',
      kind: 'aborted',
      locked: true,
      holder: 'tab_7f3',
    })
    expect(locked).toBeInstanceOf(Error)

    const unavailable = createUnavailableError('m:key')
    expect(unavailable).toMatchObject({
      name: 'SyncError',
      kind: 'unavailable',
      lock: 'm:key',
    })
  })
})

describe('adapter edge cases', () => {
  it('tab-sync close is idempotent and ignores later emit/lock calls safely', async () => {
    const channel = createNoopChannel()
    const tabs = createTabSync({
      name: 'edge',
      channel,
      locks: createMemoryLocks(),
    })
    tabs.close()
    tabs.close()
    expect(() => tabs.emit('x', 1)).not.toThrow()
    expect(await tabs.lock('x', () => 1)).toBe(1)
  })

  it('Leader close tolerates an aborted initial acquire', async () => {
    const locks = createMemoryLocks()
    const holder = await locks.acquire('app/leader')
    const channelAdapter: ChannelAdapter = createNoopChannel()
    const leader = createLeader({
      name: 'app',
      locks,
      post: () => {
        channelAdapter.post(message())
      },
    })
    await flushMicrotasks()
    expect(leader.isLeader()).toBe(false)
    leader.close()
    holder!.release()
  })
})
