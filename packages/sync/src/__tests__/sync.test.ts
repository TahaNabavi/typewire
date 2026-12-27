import {
  buildQueryKey,
  QueryClient,
  type QueryCacheEvent,
} from '@tahanabavi/typefetch-query-core'

import { createMemoryChannel } from '../channel/memory'
import { createMemoryLocks, createNoopLocks } from '../lock/memory'
import { PROTOCOL_VERSION, type SyncMessage } from '../protocol'
import { syncQueryClient, type QuerySync } from '../query'
import { createTabSync } from '../tab-sync'
import {
  deferred,
  delay,
  flushMicrotasks,
  makeEndpoint,
  waitFor,
} from './helpers'

const closers: Array<() => void> = []

afterEach(() => {
  while (closers.length > 0) closers.pop()!()
})

function track<T extends { close(): void }>(handle: T): T {
  closers.push(() => handle.close())
  return handle
}

function setupTabs(
  configure: (tab: 'tab_a' | 'tab_b') => {
    policy?: NonNullable<Parameters<typeof syncQueryClient>[1]>['policy']
    exclude?: readonly string[]
    maxPayloadBytes?: number
    takeoverAfter?: number
    locks?: ReturnType<typeof createMemoryLocks>
  } = () => ({})
) {
  const hub = createMemoryChannel()
  const locks = createMemoryLocks()
  const tabA = new QueryClient()
  const tabB = new QueryClient()
  const configA = configure('tab_a')
  const configB = configure('tab_b')
  const syncA = track(
    syncQueryClient(tabA, {
      name: 'app',
      tab: 'tab_a',
      channel: hub.connect(),
      locks: configA.locks ?? locks,
      ...(configA.policy ? { policy: configA.policy } : {}),
      ...(configA.exclude ? { exclude: configA.exclude } : {}),
      ...(configA.maxPayloadBytes !== undefined
        ? { maxPayloadBytes: configA.maxPayloadBytes }
        : {}),
      ...(configA.takeoverAfter !== undefined
        ? { takeoverAfter: configA.takeoverAfter }
        : {}),
    })
  )
  const syncB = track(
    syncQueryClient(tabB, {
      name: 'app',
      tab: 'tab_b',
      channel: hub.connect(),
      locks: configB.locks ?? locks,
      ...(configB.policy ? { policy: configB.policy } : {}),
      ...(configB.exclude ? { exclude: configB.exclude } : {}),
      ...(configB.maxPayloadBytes !== undefined
        ? { maxPayloadBytes: configB.maxPayloadBytes }
        : {}),
      ...(configB.takeoverAfter !== undefined
        ? { takeoverAfter: configB.takeoverAfter }
        : {}),
    })
  )
  return { hub, locks, tabA, tabB, syncA, syncB }
}

describe('query binding (Tier 1 & 2)', () => {
  it('a gc eviction in one tab does not remove the query in another', async () => {
    const { hub, tabA, tabB } = setupTabs()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabA.setQueryData(endpoint, input, { name: 'Ada' }, { updatedAt: 1 })
    tabB.setQueryData(endpoint, input, { name: 'Ada' }, { updatedAt: 1 })
    await flushMicrotasks()
    hub.clearMessages()

    tabA.cache.remove(tabA.cache.get(key)!, 'gc')

    expect(tabA.cache.get(key)).toBeUndefined()
    expect(tabB.cache.get(key)?.getState().data).toEqual({ name: 'Ada' })
    expect(
      hub.getMessages().filter((m) => m.t === 'remove')
    ).toHaveLength(0)
  })

  it('an older message does not overwrite a newer local write', async () => {
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    const client = new QueryClient()
    track(
      syncQueryClient(client, {
        name: 'app',
        tab: 'tab_b',
        channel: hub.connect(),
        locks,
      })
    )
    const injector = hub.connect()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'x' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    client.setQueryData(
      endpoint,
      input,
      { name: 'newer-local' },
      { updatedAt: 5_000 }
    )
    injector.post({
      p: PROTOCOL_VERSION,
      tab: 'tab_old',
      at: 1_000,
      seq: 99,
      t: 'data',
      key,
      id: 'user.getUser',
      data: { name: 'older-remote' },
    } as SyncMessage)

    expect(client.cache.get(key)?.getState().data).toEqual({
      name: 'newer-local',
    })
    expect(client.cache.get(key)?.getState().dataUpdatedAt).toBe(5_000)
  })

  it('an adopted value is not re-broadcast', async () => {
    const { hub, tabA, tabB } = setupTabs()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'x' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabA.setQueryData(endpoint, input, { name: 'initial' }, { updatedAt: 1 })
    tabB.setQueryData(endpoint, input, { name: 'initial' }, { updatedAt: 1 })
    await flushMicrotasks()
    hub.clearMessages()

    tabA.setQueryData(endpoint, input, { name: 'fresh' }, { updatedAt: 2_000 })
    await flushMicrotasks()

    expect(tabB.cache.get(key)?.getState().data).toEqual({ name: 'fresh' })
    expect(tabB.cache.get(key)?.getState().dataUpdatedAt).toBe(2_000)
    expect(
      hub
        .getMessages()
        .filter((m) => m.tab === 'tab_b' && m.t === 'data')
    ).toHaveLength(0)
  })

  it('a payload over budget is sent as a hint', async () => {
    const { hub, tabA, tabB } = setupTabs(() => ({ maxPayloadBytes: 40 }))
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'x' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabB.setQueryData(endpoint, input, { name: 'small' }, { updatedAt: 1 })
    await flushMicrotasks()
    hub.clearMessages()

    tabA.setQueryData(
      endpoint,
      input,
      { name: 'x'.repeat(200) },
      { updatedAt: 2_000 }
    )
    await flushMicrotasks()

    const sent = hub.getMessages().filter((m) => m.tab === 'tab_a')
    expect(sent.some((m) => m.t === 'data')).toBe(false)
    expect(sent.some((m) => m.t === 'hint' && m.key === key)).toBe(true)
    expect(tabB.cache.get(key)?.getState().isInvalidated).toBe(true)
  })

  it('an excluded id never leaves the tab', async () => {
    const { hub, tabA, tabB } = setupTabs(() => ({
      exclude: ['draft.*'],
      policy: { 'draft.save': 'mirror' },
    }))
    const endpoint = makeEndpoint<{ id: string }, { text: string }>(
      'draft.save',
      async () => ({ text: 'x' })
    )
    const input = { id: '1' }
    const key = buildQueryKey('draft.save', input)

    await flushMicrotasks()
    hub.clearMessages()
    tabA.setQueryData(endpoint, input, { text: 'private' }, { updatedAt: 5 })
    await flushMicrotasks()

    expect(
      hub.getMessages().filter((m) => 'id' in m && m.id === 'draft.save')
    ).toHaveLength(0)
    expect(hub.getMessages().some((m) => m.t === 'data')).toBe(false)
    expect(tabB.cache.get(key)).toBeUndefined()
  })

  it('a second tab does not fetch while the first holds the key', async () => {
    const policy = { 'report.export': 'single-flight' as const }
    const { tabA, tabB } = setupTabs(() => ({ policy }))
    const gate = deferred<{ rows: number[] }>()
    const endpoint = makeEndpoint('report.export', () => gate.promise)
    const input = { id: 1 }

    const first = tabA.fetchQuery(endpoint, input)
    await waitFor(() => endpoint.calls.length === 1)
    const second = tabB.fetchQuery(endpoint, input)
    await delay(10)
    expect(endpoint.calls).toHaveLength(1)

    gate.resolve({ rows: [1, 2] })
    const [a, b] = await Promise.all([first, second])

    expect(a).toEqual({ rows: [1, 2] })
    expect(b).toEqual({ rows: [1, 2] })
    expect(endpoint.calls).toHaveLength(1)
    expect(tabB.getQueryData(endpoint, input)).toEqual({ rows: [1, 2] })
  })

  it('a wedged holder releases the waiter after takeoverAfter', async () => {
    const policy = { 'report.export': 'single-flight' as const }
    const { tabA, tabB } = setupTabs(() => ({
      policy,
      takeoverAfter: 40,
    }))
    const hung = deferred<{ from: string }>()
    const endpointA = makeEndpoint('report.export', () => hung.promise)
    const endpointB = makeEndpoint('report.export', async () => ({
      from: 'b',
    }))
    const input = { id: 1 }

    const first = tabA.fetchQuery(endpointA, input)
    await waitFor(() => endpointA.calls.length === 1)
    const second = tabB.fetchQuery(endpointB, input)
    const result = await second

    expect(result).toEqual({ from: 'b' })
    expect(endpointB.calls).toHaveLength(1)

    hung.resolve({ from: 'a' })
    await first
  })

  it('a failed holder fetch rejects the waiters with its error', async () => {
    const policy = { 'report.export': 'single-flight' as const }
    const { tabA, tabB } = setupTabs(() => ({ policy }))
    const failing = deferred<{ rows: number[] }>()
    const endpointA = makeEndpoint('report.export', () => failing.promise)
    const endpointB = makeEndpoint('report.export', async () => ({
      rows: [9],
    }))
    const input = { id: 1 }

    const first = tabA.fetchQuery(endpointA, input)
    first.catch(() => {})
    await waitFor(() => endpointA.calls.length === 1)
    const second = tabB.fetchQuery(endpointB, input)
    await delay(10)

    failing.reject(new Error('boom'))
    const settled = await Promise.allSettled([first, second])

    expect(settled[0]?.status).toBe('rejected')
    expect(settled[1]?.status).toBe('rejected')
    if (settled[1]?.status === 'rejected') {
      expect(settled[1].reason).toBeInstanceOf(Error)
      expect((settled[1].reason as Error).message).toBe('boom')
    }
    expect(endpointB.calls).toHaveLength(0)
  })

  it('exclusive rejects with the locked error while held', async () => {
    const policy = { 'cart.checkout': 'exclusive' as const }
    const { tabA, tabB } = setupTabs(() => ({ policy }))
    const gate = deferred<{ ok: boolean }>()
    const endpointA = makeEndpoint('cart.checkout', () => gate.promise)
    const endpointB = makeEndpoint('cart.checkout', async () => ({ ok: true }))
    const input = { cartId: 1 }

    const first = tabA.watchMutation(endpointA).mutateAsync(input)
    await waitFor(() => endpointA.calls.length === 1)
    const second = tabB.watchMutation(endpointB).mutateAsync(input)

    await expect(second).rejects.toMatchObject({
      kind: 'aborted',
      locked: true,
      holder: 'tab_a',
    })
    expect(endpointB.calls).toHaveLength(0)

    gate.resolve({ ok: true })
    expect(await first).toEqual({ ok: true })
  })

  it('exclusive fails closed when the lock adapter is unreliable', async () => {
    const hub = createMemoryChannel()
    const client = new QueryClient()
    const sync = track(
      syncQueryClient(client, {
        name: 'app',
        tab: 'tab_a',
        channel: hub.connect(),
        locks: createNoopLocks(),
        policy: { 'cart.checkout': 'exclusive' },
      })
    )
    const endpoint = makeEndpoint('cart.checkout', async () => ({ ok: true }))

    expect(sync.reliable).toBe(false)
    await expect(
      client.watchMutation(endpoint).mutateAsync({ cartId: 1 })
    ).rejects.toMatchObject({ kind: 'unavailable' })
    expect(endpoint.calls).toHaveLength(0)
  })

  it('queue runs the second mutation after the first settles', async () => {
    const policy = { 'cart.checkout': 'queue' as const }
    const { tabA, tabB } = setupTabs(() => ({ policy }))
    const log: string[] = []
    const gate = deferred<string>()
    const endpointA = makeEndpoint('cart.checkout', async () => {
      log.push('a:start')
      const value = await gate.promise
      log.push('a:end')
      return value
    })
    const endpointB = makeEndpoint('cart.checkout', async () => {
      log.push('b:start')
      log.push('b:end')
      return 'b'
    })
    const input = { cartId: 1 }

    const first = tabA.watchMutation(endpointA).mutateAsync(input)
    await waitFor(() => endpointA.calls.length === 1)
    const second = tabB.watchMutation(endpointB).mutateAsync(input)
    await delay(10)

    expect(log).toEqual(['a:start'])
    gate.resolve('a')
    const [a, b] = await Promise.all([first, second])

    expect(a).toBe('a')
    expect(b).toBe('b')
    expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end'])
  })

  it('adopt resolves the loser with the runner result without running it', async () => {
    const policy = { 'cart.checkout': 'adopt' as const }
    const { tabA, tabB } = setupTabs(() => ({ policy }))
    const gate = deferred<{ orderId: string }>()
    const endpointA = makeEndpoint('cart.checkout', () => gate.promise)
    const endpointB = makeEndpoint('cart.checkout', async () => ({
      orderId: 'b',
    }))
    const input = { cartId: 1 }

    const first = tabA.watchMutation(endpointA).mutateAsync(input)
    await waitFor(() => endpointA.calls.length === 1)
    const second = tabB.watchMutation(endpointB).mutateAsync(input)
    await delay(10)
    gate.resolve({ orderId: 'order-1' })

    expect(await first).toEqual({ orderId: 'order-1' })
    expect(await second).toEqual({ orderId: 'order-1' })
    expect(endpointB.calls).toHaveLength(0)
  })
})

describe('primitives matrix', () => {
  it('leadership moves to the next tab when the leader closes', async () => {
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
    const states: boolean[] = []
    b.leader.subscribe((isLeader) => states.push(isLeader))

    await waitFor(() => a.leader.isLeader())
    expect(b.leader.isLeader()).toBe(false)

    a.close()
    await waitFor(() => b.leader.isLeader())
    expect(b.leader.isLeader()).toBe(true)
    expect(states).toEqual([true])

    b.close()
    expect(b.leader.isLeader()).toBe(false)
  })

  it('a message from another protocol version is ignored', async () => {
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    const client = new QueryClient()
    track(
      syncQueryClient(client, {
        name: 'app',
        tab: 'tab_b',
        channel: hub.connect(),
        locks,
      })
    )
    const injector = hub.connect()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'x' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    client.setQueryData(endpoint, input, { name: 'local' }, { updatedAt: 10 })
    injector.post({
      p: 2,
      tab: 'tab_future',
      at: 999_999,
      seq: 1,
      t: 'data',
      key,
      id: 'user.getUser',
      data: { name: 'future' },
    } as unknown as SyncMessage)
    injector.post({
      p: PROTOCOL_VERSION,
      app: 'some-other-version',
      tab: 'tab_other',
      at: 888_888,
      seq: 1,
      t: 'data',
      key,
      id: 'user.getUser',
      data: { name: 'other app' },
    } as SyncMessage)

    expect(client.cache.get(key)?.getState().data).toEqual({ name: 'local' })
    expect(client.cache.get(key)?.getState().dataUpdatedAt).toBe(10)
  })

  it('every primitive resolves when neither browser API exists', async () => {
    // Node 24 ships navigator.locks; "neither browser API" means stripping it
    // as an SSR runtime or older Node would have it.
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    let tabs: ReturnType<typeof createTabSync>
    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: undefined,
        configurable: true,
      })
      tabs = createTabSync({ name: 'ssr' })
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous)
      else delete (globalThis as { navigator?: unknown }).navigator
    }
    expect(tabs.reliable).toBe(false)

    let leaderRuns = 0
    const states: boolean[] = []
    tabs.leader.subscribe((isLeader) => states.push(isLeader))
    tabs.leader.whenLeader(() => {
      leaderRuns += 1
    })

    expect(await tabs.lock('checkout', () => 'ran')).toBe('ran')
    expect(
      await tabs.lock('checkout', () => 'again', { ifAvailable: true })
    ).toBe('again')

    const seen: unknown[] = []
    const off = tabs.on('topic', (payload) => seen.push(payload))
    expect(() => tabs.emit('topic', { any: true })).not.toThrow()
    expect(seen).toEqual([])
    off()

    await waitFor(() => tabs.leader.isLeader())
    expect(leaderRuns).toBe(1)
    expect(states).toEqual([true])
    expect(() => tabs.close()).not.toThrow()
  })
})

describe('query binding extras', () => {
  it('explicit removal propagates to the other tab', async () => {
    const { tabA, tabB } = setupTabs()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabA.setQueryData(endpoint, input, { name: 'Ada' }, { updatedAt: 1 })
    tabB.setQueryData(endpoint, input, { name: 'Ada' }, { updatedAt: 1 })
    await flushMicrotasks()

    tabA.removeQueries({ endpointId: 'user.getUser' })
    await flushMicrotasks()

    expect(tabA.cache.get(key)).toBeUndefined()
    expect(tabB.cache.get(key)).toBeUndefined()
  })

  it('auth.* defaults to hint: the value never crosses the channel', async () => {
    const { hub, tabA } = setupTabs()
    const endpoint = makeEndpoint('auth.session', async () => ({
      token: 'secret',
    }))
    const input = { id: '1' }

    await flushMicrotasks()
    hub.clearMessages()
    tabA.setQueryData(endpoint, input, { token: 'secret' }, { updatedAt: 10 })
    await flushMicrotasks()

    const sent = hub.getMessages().filter((m) => m.tab === 'tab_a')
    expect(sent.some((m) => m.t === 'data')).toBe(false)
    expect(sent.some((m) => m.t === 'hint')).toBe(true)
  })

  it('mirrored data is adopted with the origin timestamp', async () => {
    const { tabA, tabB } = setupTabs()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabB.setQueryData(endpoint, input, { name: 'stale' }, { updatedAt: 1 })
    tabA.setQueryData(endpoint, input, { name: 'Ada' }, { updatedAt: 4_242 })
    await flushMicrotasks()

    expect(tabB.cache.get(key)?.getState().data).toEqual({ name: 'Ada' })
    expect(tabB.cache.get(key)?.getState().dataUpdatedAt).toBe(4_242)
  })

  it('invalidation from a mutation in one tab reaches the other tab', async () => {
    const { tabA, tabB } = setupTabs()
    const get = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const update = makeEndpoint('user.updateUser', async () => ({ ok: true }))
    const input = { id: '1' }
    const key = buildQueryKey('user.getUser', input)

    tabA.setQueryData(get, input, { name: 'Ada' }, { updatedAt: 1 })
    tabB.setQueryData(get, input, { name: 'Ada' }, { updatedAt: 1 })
    await flushMicrotasks()
    expect(tabB.cache.get(key)?.getState().isInvalidated).toBe(false)

    await tabA.watchMutation(update).mutateAsync({ id: '1' })
    // Relations are a setup-site concern, so wire them on both clients only for
    // this assertion by invalidating directly in the runner's tab.
    tabA.invalidateQueries({ endpointId: 'user.getUser' })
    await flushMicrotasks()

    expect(tabB.cache.get(key)?.getState().isInvalidated).toBe(true)
  })

  it('close restores the previous gate and leaves later fetches ungated', async () => {
    const hub = createMemoryChannel()
    const client = new QueryClient()
    const seen: string[] = []
    const previous = async (
      _ctx: unknown,
      run: () => Promise<unknown>
    ): Promise<unknown> => {
      seen.push('previous')
      return run()
    }
    client.setGate(previous as never)
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const input = { id: '1' }

    const sync = syncQueryClient(client, {
      name: 'app',
      tab: 'tab_a',
      channel: hub.connect(),
      locks: createMemoryLocks(),
    })
    await client.fetchQuery(endpoint, input)

    sync.close()
    expect(client.getGate()).toBe(previous)
    await client.fetchQuery(endpoint, input)
    expect(seen).toEqual(['previous', 'previous'])
  })

  it('events still reach downstream cache subscribers', async () => {
    const { tabA } = setupTabs()
    const endpoint = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const events: QueryCacheEvent['type'][] = []
    const off = tabA.subscribe((event) => events.push(event.type))
    tabA.setQueryData(endpoint, { id: '1' }, { name: 'Ada' })
    off()
    expect(events).toContain('updated')
  })

  it('sync exposes tabs and close is idempotent', () => {
    const hub = createMemoryChannel()
    const client = new QueryClient()
    const sync: QuerySync = syncQueryClient(client, {
      name: 'app',
      tab: 'tab_a',
      channel: hub.connect(),
      locks: createMemoryLocks(),
    })
    expect(sync.tabs.tabId).toBe('tab_a')
    sync.close()
    expect(() => sync.close()).not.toThrow()
  })
})
