import {
  buildQueryKey,
  QueryClient,
} from '@tahanabavi/typefetch-query-core'

import { createMemoryChannel } from '../channel/memory'
import type { TabSyncEvent } from '../instrument'
import { createMemoryLocks } from '../lock/memory'
import { syncQueryClient } from '../query'
import { createTabSync } from '../tab-sync'
import {
  deferred,
  flushMicrotasks,
  makeEndpoint,
  waitFor,
} from './helpers'

const closers: Array<() => void> = []

afterEach(() => {
  while (closers.length > 0) closers.pop()!()
})

describe('tab sync instrumentation', () => {
  it('reports outbound and inbound messages with tab ids', async () => {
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
    closers.push(() => a.close(), () => b.close())

    const eventsA: TabSyncEvent[] = []
    const eventsB: TabSyncEvent[] = []
    a.instrument({ on: (event) => eventsA.push(event) })
    b.instrument({ on: (event) => eventsB.push(event) })

    a.emit('cart:changed', { id: 4 })
    await flushMicrotasks()

    expect(eventsA).toContainEqual(
      expect.objectContaining({
        type: 'message',
        tab: 'tab_a',
        direction: 'out',
        message: expect.objectContaining({
          t: 'user',
          tab: 'tab_a',
          topic: 'cart:changed',
        }),
      })
    )
    expect(eventsB).toContainEqual(
      expect.objectContaining({
        type: 'message',
        tab: 'tab_b',
        direction: 'in',
        message: expect.objectContaining({
          t: 'user',
          tab: 'tab_a',
          topic: 'cart:changed',
        }),
      })
    )
  })

  it('reports leader transitions and stops after unsubscribe', async () => {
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
    closers.push(() => a.close(), () => b.close())

    const eventsA: TabSyncEvent[] = []
    const eventsB: TabSyncEvent[] = []
    const offA = a.instrument({ on: (event) => eventsA.push(event) })
    b.instrument({ on: (event) => eventsB.push(event) })

    await waitFor(() => a.leader.isLeader())
    expect(eventsA).toContainEqual(
      expect.objectContaining({
        type: 'leader',
        tab: 'tab_a',
        name: 'app',
        leader: true,
      })
    )

    const before = eventsA.length
    offA()
    a.close()
    expect(eventsA).toHaveLength(before)

    await waitFor(() => b.leader.isLeader())
    expect(eventsB).toContainEqual(
      expect.objectContaining({
        type: 'leader',
        tab: 'tab_b',
        name: 'app',
        leader: true,
      })
    )
  })

  it('reports gate decisions for locked and adopted work', async () => {
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    const policy = { 'cart.checkout': 'exclusive' as const }
    const tabA = new QueryClient()
    const tabB = new QueryClient()
    const syncA = syncQueryClient(tabA, {
      name: 'app',
      tab: 'tab_a',
      channel: hub.connect(),
      locks,
      policy,
    })
    const syncB = syncQueryClient(tabB, {
      name: 'app',
      tab: 'tab_b',
      channel: hub.connect(),
      locks,
      policy,
    })
    closers.push(() => syncA.close(), () => syncB.close())

    const eventsA: TabSyncEvent[] = []
    const eventsB: TabSyncEvent[] = []
    syncA.instrument({ on: (event) => eventsA.push(event) })
    syncB.instrument({ on: (event) => eventsB.push(event) })

    const gate = deferred<{ ok: boolean }>()
    const checkoutA = makeEndpoint('cart.checkout', () => gate.promise)
    const checkoutB = makeEndpoint('cart.checkout', async () => ({
      ok: true,
    }))
    const input = { cartId: 1 }

    const first = tabA.watchMutation(checkoutA).mutateAsync(input)
    await waitFor(() => checkoutA.calls.length === 1)
    await expect(
      tabB.watchMutation(checkoutB).mutateAsync(input)
    ).rejects.toMatchObject({ kind: 'aborted', locked: true })

    expect(eventsA).toContainEqual(
      expect.objectContaining({
        type: 'gate',
        tab: 'tab_a',
        kind: 'mutation',
        endpointId: 'cart.checkout',
        policy: 'exclusive',
        outcome: 'ran',
      })
    )
    expect(eventsB).toContainEqual(
      expect.objectContaining({
        type: 'gate',
        tab: 'tab_b',
        kind: 'mutation',
        endpointId: 'cart.checkout',
        policy: 'exclusive',
        outcome: 'locked',
        holder: 'tab_a',
      })
    )

    gate.resolve({ ok: true })
    expect(await first).toEqual({ ok: true })

    const get = makeEndpoint('user.getUser', async () => ({ name: 'Ada' }))
    const key = buildQueryKey('user.getUser', { id: '1' })
    tabB.setQueryData(get, { id: '1' }, { name: 'stale' }, { updatedAt: 1 })
    tabA.setQueryData(get, { id: '1' }, { name: 'Ada' }, { updatedAt: 10 })
    await flushMicrotasks()

    expect(tabB.cache.get(key)?.getState().data).toEqual({ name: 'Ada' })
    expect(eventsB).toContainEqual(
      expect.objectContaining({
        type: 'gate',
        tab: 'tab_b',
        kind: 'query',
        endpointId: 'user.getUser',
        outcome: 'adopted',
        from: 'tab_a',
      })
    )
  })
})
