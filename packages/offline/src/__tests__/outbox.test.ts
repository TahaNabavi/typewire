import {
  buildQueryKey,
  QueryClient,
} from '@tahanabavi/typefetch-query-core'
import {
  createMemoryChannel,
  createMemoryLocks,
  createNoopChannel,
  createNoopLocks,
  createTabSync,
} from '@tahanabavi/typewire-sync'

import type { OutboxTabs, OutboxEntry } from '../outbox/entry'
import { createOutbox, type Outbox } from '../outbox/queue'
import { persistQueryClient } from '../persist/persist'
import { createMemoryStorage, type MemoryStorage } from '../storage/memory'
import type { StorageAdapter } from '../storage/types'
import {
  delay,
  kindError,
  makeEndpoint,
  waitFor,
  waitForAsync,
} from './helpers'

const closers: Array<() => void> = []

afterEach(() => {
  while (closers.length > 0) closers.pop()!()
})

function trackOutbox(outbox: Outbox): Outbox {
  closers.push(() => outbox.close())
  return outbox
}

function outboxKeys(storage: MemoryStorage): string[] {
  return Object.keys(storage.snapshot()).filter((key) =>
    key.includes(':outbox:')
  )
}

async function entriesOf(outbox: Outbox): Promise<OutboxEntry[]> {
  return outbox.entries()
}

describe('outbox', () => {
  it('a queued mutation survives a simulated reload', async () => {
    const storage = createMemoryStorage()
    let online = false
    const endpoint1 = makeEndpoint('cart.add', async (input) => input)
    const client1 = new QueryClient()
    const outbox1 = trackOutbox(
      createOutbox(client1, {
        sources: { cart: { add: endpoint1 } },
        storage,
        probe: () => online,
      })
    )
    await outbox1.ready
    const queued = await outbox1.enqueue(endpoint1, { sku: 'a' })
    expect(queued.id).toBeTruthy()
    expect(outboxKeys(storage)).toHaveLength(1)
    outbox1.close()

    online = true
    const received: Array<{ input: unknown; options: unknown }> = []
    const endpoint2 = makeEndpoint('cart.add', async (input, options) => {
      received.push({ input, options })
      return { ok: true }
    })
    const client2 = new QueryClient()
    const outbox2 = trackOutbox(
      createOutbox(client2, {
        sources: { cart: { add: endpoint2 } },
        storage,
        probe: () => online,
        retryDelay: 0,
      })
    )
    await outbox2.ready
    await waitFor(() => received.length === 1)
    await waitFor(() => outboxKeys(storage).length === 0)

    expect(received[0]?.input).toEqual({ sku: 'a' })
    expect(
      (received[0]?.options as { idempotencyKey?: string }).idempotencyKey
    ).toBe(queued.id)
  })

  it('replays an entry left in sending state after a crash', async () => {
    const storage = createMemoryStorage()
    await storage.set('typewire-offline:outbox:crashed', {
      id: 'crashed',
      queue: 'default',
      endpointId: 'cart.add',
      input: { sku: 'x' },
      state: 'sending',
      attempts: 1,
      createdAt: 10,
    })
    const received: unknown[] = []
    const add = makeEndpoint('cart.add', async (input) => {
      received.push(input)
      return 'ok'
    })
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add },
        storage,
        probe: () => true,
        retryDelay: 0,
      })
    )
    await outbox.ready
    await waitFor(() => received.length === 1)
    expect(received[0]).toEqual({ sku: 'x' })
    expect(await entriesOf(outbox)).toEqual([])
  })

  it('a queue drains in order and stops at the first retryable failure', async () => {
    const storage = createMemoryStorage()
    let online = false
    const received: unknown[] = []
    const sync = makeEndpoint('cart.sync', async (input) => {
      received.push(input)
      if (input === 'a') throw kindError('network')
      return input
    })
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { cart: { sync } },
        storage,
        probe: () => online,
        retryDelay: 60_000,
        maxAttempts: 5,
      })
    )
    await outbox.ready
    await outbox.enqueue(sync, 'a')
    await outbox.enqueue(sync, 'b')

    online = true
    const result = await outbox.drain()
    expect(received).toEqual(['a'])
    expect(result.failed).toBe(1)
    expect(result.succeeded).toBe(0)

    const entries = await entriesOf(outbox)
    expect(entries.map((entry) => entry.input)).toEqual(['a', 'b'])
    expect(entries[0]?.attempts).toBe(1)
    expect(entries[0]?.state).toBe('pending')
    expect(entries[1]?.attempts).toBe(0)

    await delay(20)
    expect(received).toEqual(['a'])
  })

  it('a terminal failure consults onConflict instead of wedging the queue', async () => {
    const storage = createMemoryStorage()
    let online = false
    const received: unknown[] = []
    const sync = makeEndpoint('cart.sync', async (input) => {
      received.push(input)
      if (input === 'a') throw kindError('invalid_argument')
      return input
    })
    const conflicts: Array<{ entry: OutboxEntry; kind: unknown }> = []
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { cart: { sync } },
        storage,
        probe: () => online,
        retryDelay: 0,
        onConflict: (entry, error) => {
          conflicts.push({
            entry,
            kind: (error as { kind?: unknown }).kind,
          })
          return 'drop'
        },
      })
    )
    await outbox.ready
    await outbox.enqueue(sync, 'a')
    await outbox.enqueue(sync, 'b')

    online = true
    const result = await outbox.drain()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.entry.input).toBe('a')
    expect(conflicts[0]?.kind).toBe('invalid_argument')
    expect(received).toEqual(['a', 'b'])
    expect(result.dropped).toBe(1)
    expect(result.succeeded).toBe(1)
    expect(await entriesOf(outbox)).toEqual([])
  })

  it('onConflict can replace the input and retry', async () => {
    const storage = createMemoryStorage()
    let online = false
    const received: unknown[] = []
    const add = makeEndpoint('cart.add', async (input) => {
      received.push(input)
      if ((input as { sku: string }).sku === 'old') {
        throw kindError('already_exists')
      }
      return input
    })
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add },
        storage,
        probe: () => online,
        retryDelay: 0,
        onConflict: () => ({ replace: { sku: 'new' } }),
      })
    )
    await outbox.ready
    await outbox.enqueue(add, { sku: 'old' })

    online = true
    const result = await outbox.drain()
    expect(received).toEqual([{ sku: 'old' }, { sku: 'new' }])
    expect(result.replaced).toBe(1)
    expect(result.succeeded).toBe(1)
    expect(await entriesOf(outbox)).toEqual([])
  })

  it('an entry that exhausts maxAttempts is dead, not deleted', async () => {
    const storage = createMemoryStorage()
    let online = false
    const endpoint = makeEndpoint('cart.add', async () => {
      throw kindError('unavailable')
    })
    const deadEntries: OutboxEntry[] = []
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add: endpoint },
        storage,
        probe: () => online,
        retryDelay: 0,
        maxAttempts: 2,
        onDead: (entry) => {
          deadEntries.push(entry)
        },
      })
    )
    await outbox.ready
    await outbox.enqueue(endpoint, { sku: 'a' })

    online = true
    const result = await outbox.drain()
    expect(result.dead).toBe(1)
    expect(result.failed).toBe(2)
    expect(endpoint.calls).toHaveLength(2)
    expect(deadEntries).toHaveLength(1)

    const entries = await entriesOf(outbox)
    expect(entries).toHaveLength(1)
    expect(entries[0]?.state).toBe('dead')
    expect(entries[0]?.attempts).toBe(2)
    expect(entries[0]?.lastError?.kind).toBe('unavailable')
    expect(outboxKeys(storage)).toHaveLength(1)

    await outbox.clearDead()
    expect(await outbox.entries()).toEqual([])
  })

  it('an optimistic patch is re-applied after hydration', async () => {
    const storage = createMemoryStorage()
    const getCart = makeEndpoint(
      'cart.get',
      async (): Promise<{ items: string[] }> => ({ items: [] })
    )
    const addItem = makeEndpoint('cart.add', async (input) => input)
    const sources = { api: { cart: { getCart, addItem } } }
    let online = false

    const client1 = new QueryClient()
    const persisted1 = persistQueryClient(client1, {
      sources,
      include: ['cart.*'],
      version: '1',
      throttleMs: 0,
      storage,
      now: () => 5_000,
    })
    closers.push(() => void persisted1.close())
    await persisted1.ready
    client1.setQueryData(
      getCart,
      { id: 'c' },
      { items: ['seed'] },
      { updatedAt: 1_000 }
    )
    await persisted1.flush()
    await persisted1.close()

    const outbox1 = trackOutbox(
      createOutbox(client1, {
        sources,
        storage,
        probe: () => online,
      })
    )
    await outbox1.ready
    await outbox1.enqueue(
      addItem,
      { id: 'c', item: 'milk' },
      {
        optimistic: (draft) =>
          draft.patch(getCart, { id: 'c' }, (previous) => ({
            items: [...(previous?.items ?? []), 'milk'],
          })),
      }
    )
    expect(client1.getQueryData(getCart, { id: 'c' })).toEqual({
      items: ['seed', 'milk'],
    })
    outbox1.close()

    const client2 = new QueryClient()
    const persisted2 = persistQueryClient(client2, {
      sources,
      include: ['cart.*'],
      version: '1',
      throttleMs: 0,
      storage,
      now: () => 5_000,
    })
    closers.push(() => void persisted2.close())
    await persisted2.ready
    expect(client2.getQueryData(getCart, { id: 'c' })).toEqual({
      items: ['seed'],
    })
    await persisted2.close()

    const outbox2 = trackOutbox(
      createOutbox(client2, {
        sources,
        storage,
        probe: () => online,
      })
    )
    await outbox2.ready
    expect(client2.getQueryData(getCart, { id: 'c' })).toEqual({
      items: ['seed', 'milk'],
    })
  })

  it('a dead entry rolls its patch back by invalidating, not by restoring', async () => {
    const storage = createMemoryStorage()
    let online = false
    const getCart = makeEndpoint(
      'cart.get',
      async (): Promise<{ items: string[] }> => ({ items: [] })
    )
    const addItem = makeEndpoint('cart.add', async () => {
      throw kindError('unavailable')
    })
    const client = new QueryClient()
    client.setQueryData(getCart, { id: 'c' }, { items: ['base'] })
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { getCart, addItem },
        storage,
        probe: () => online,
        retryDelay: 0,
        maxAttempts: 1,
      })
    )
    await outbox.ready
    await outbox.enqueue(
      addItem,
      { id: 'c', item: 'opt' },
      {
        optimistic: (draft) =>
          draft.patch(getCart, { id: 'c' }, { items: ['base', 'opt'] }),
      }
    )
    online = true
    await outbox.drain()

    const query = client.cache.get(
      buildQueryKey('cart.get', { id: 'c' })
    )
    const state = query?.getState()
    expect(state?.isInvalidated).toBe(true)
    // The previous value is deliberately not written back — while invalidated
    // the next read comes from the server.
    expect(state?.data).toEqual({ items: ['base', 'opt'] })
  })

  it('two outboxes on one storage do not both drain', async () => {
    const storage = createMemoryStorage()
    const hub = createMemoryChannel()
    const locks = createMemoryLocks()
    let received = 0
    const add = makeEndpoint('cart.add', async (input) => {
      received += 1
      return input
    })
    const tabsA = createTabSync({
      name: 'app',
      tab: 'a',
      channel: hub.connect(),
      locks,
    })
    const tabsB = createTabSync({
      name: 'app',
      tab: 'b',
      channel: hub.connect(),
      locks,
    })
    closers.push(() => tabsA.close())
    closers.push(() => tabsB.close())

    const clientA = new QueryClient()
    const clientB = new QueryClient()
    const outboxA = trackOutbox(
      createOutbox(clientA, {
        sources: { add },
        storage,
        tabs: tabsA,
        probe: () => true,
      })
    )
    const outboxB = trackOutbox(
      createOutbox(clientB, {
        sources: { add },
        storage,
        tabs: tabsB,
        probe: () => true,
      })
    )
    await Promise.all([outboxA.ready, outboxB.ready])
    await waitFor(
      () => tabsA.leader.isLeader() || tabsB.leader.isLeader()
    )

    await outboxA.enqueue(add, { sku: 'a' })
    await waitForAsync(async () => (await outboxA.entries()).length === 0)
    await delay(30)
    expect(received).toBe(1)
  })

  it('the drain refuses when the lock adapter is unreliable', async () => {
    const storage = createMemoryStorage()
    let received = 0
    const add = makeEndpoint('cart.add', async (input) => {
      received += 1
      return input
    })
    const tabs = createTabSync({
      name: 'app',
      channel: createNoopChannel(),
      locks: createNoopLocks(),
    }) as OutboxTabs
    closers.push(() => {
      if ('close' in tabs && typeof tabs.close === 'function') tabs.close()
    })
    expect(tabs.reliable).toBe(false)

    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add },
        storage,
        tabs,
        probe: () => true,
      })
    )
    await outbox.ready
    await outbox.enqueue(add, { sku: 'a' })
    await delay(30)
    expect(received).toBe(0)

    const result = await outbox.drain()
    expect(result.skipped).toBe('unreliable')
    expect(received).toBe(0)
    expect(await outbox.entries()).toHaveLength(1)
  })

  it('the gate queues an offline mutation and resolves optimistically', async () => {
    const storage = createMemoryStorage()
    let online = false
    let received: unknown[] = []
    const add = makeEndpoint('cart.add', async (input) => {
      received.push(input)
      return { ok: true }
    })
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add },
        storage,
        probe: () => online,
      })
    )
    await outbox.ready
    const mutation = client.watchMutation(add)
    await expect(mutation.mutateAsync({ sku: 'offline' })).resolves.toBeUndefined()
    expect(received).toEqual([])
    expect(await outbox.entries()).toHaveLength(1)

    online = true
    await outbox.drain()
    expect(received).toEqual([{ sku: 'offline' }])
    expect(await outbox.entries()).toEqual([])
  })

  it('the gate queues a mutation that fails with kind network', async () => {
    const storage = createMemoryStorage()
    let online = true
    let shouldFail = true
    const received: unknown[] = []
    const add = makeEndpoint('cart.add', async (input) => {
      received.push(input)
      if (shouldFail) {
        online = false
        throw kindError('network')
      }
      return { ok: true }
    })
    const client = new QueryClient()
    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { add },
        storage,
        probe: () => online,
      })
    )
    await outbox.ready
    const mutation = client.watchMutation(add)
    await expect(mutation.mutateAsync({ sku: 'retry' })).resolves.toBeUndefined()
    expect(received).toHaveLength(1)
    expect(await outbox.entries()).toHaveLength(1)

    shouldFail = false
    online = true
    await outbox.drain()
    expect(received).toHaveLength(2)
    expect(await outbox.entries()).toEqual([])
  })

  it('every API resolves with no IndexedDB and no localStorage', async () => {
    const client = new QueryClient()
    const endpoint = makeEndpoint('cart.get', async () => [])
    const persisted = persistQueryClient(client, {
      sources: { get: endpoint },
      include: ['cart.*'],
      version: '1',
      throttleMs: 0,
    })
    await expect(persisted.ready).resolves.toBeUndefined()
    client.setQueryData(endpoint, { id: '1' }, [])
    await expect(persisted.flush()).resolves.toBeUndefined()
    await expect(persisted.clear()).resolves.toBeUndefined()
    await expect(persisted.close()).resolves.toBeUndefined()

    const outbox = trackOutbox(
      createOutbox(client, {
        sources: { get: endpoint },
        probe: () => false,
      })
    )
    await expect(outbox.ready).resolves.toBeUndefined()
    await expect(outbox.enqueue(endpoint, { id: '1' })).resolves.toBeTruthy()
    await expect(outbox.drain()).resolves.toMatchObject({ skipped: 'offline' })
    await expect(outbox.entries()).resolves.toHaveLength(1)
    await expect(outbox.clearDead()).resolves.toBeUndefined()
  })
})
