import {
  buildQueryKey,
  QueryClient,
} from '@tahanabavi/typefetch-query-core'

import { persistQueryClient } from '../persist/persist'
import { createMemoryStorage } from '../storage/memory'
import { createQuotaStorage, type QuotaStorage } from './quota-storage'
import { makeEndpoint } from './helpers'

describe('persistQueryClient', () => {
  it('hydrated data keeps its original updatedAt', async () => {
    const storage = createMemoryStorage()
    const getProfile = makeEndpoint(
      'user.getProfile',
      async () => ({ name: 'Ada' })
    )
    const sources = { user: { getProfile } }

    const client1 = new QueryClient()
    const persisted1 = persistQueryClient(client1, {
      sources,
      include: ['user.getProfile'],
      version: '1',
      maxAge: 60_000,
      throttleMs: 0,
      storage,
      now: () => 5_000,
    })
    await persisted1.ready
    client1.setQueryData(
      getProfile,
      { id: '1' },
      { name: 'Ada' },
      { updatedAt: 1_000 }
    )
    await persisted1.flush()
    await persisted1.close()

    const client2 = new QueryClient()
    const persisted2 = persistQueryClient(client2, {
      sources,
      include: ['user.getProfile'],
      version: '1',
      maxAge: 60_000,
      throttleMs: 0,
      storage,
      now: () => 5_000,
    })
    await persisted2.ready

    const key = buildQueryKey('user.getProfile', { id: '1' })
    const state = client2.cache.get(key)?.getState()
    expect(state?.data).toEqual({ name: 'Ada' })
    expect(state?.dataUpdatedAt).toBe(1_000)
    expect(state?.status).toBe('success')
    await persisted2.close()
  })

  it('an excluded id is never written to storage', async () => {
    const storage = createMemoryStorage()
    const getProfile = makeEndpoint('user.getProfile', async () => 'profile')
    const getToken = makeEndpoint('secret.getToken', async () => 'token')
    const client = new QueryClient()

    const persisted = persistQueryClient(client, {
      sources: { api: { user: { getProfile }, secret: { getToken } } },
      include: ['user.*'],
      version: '1',
      throttleMs: 0,
      storage,
    })
    await persisted.ready
    client.setQueryData(getProfile, { id: '1' }, 'profile')
    client.setQueryData(getToken, {}, 'token')
    await persisted.flush()

    const keys = await storage.keys('')
    expect(keys).toHaveLength(1)
    expect(keys[0]).toContain('user.getProfile')
    await persisted.close()
  })

  it('a version mismatch discards the cache and keeps the outbox', async () => {
    const storage = createMemoryStorage({
      'ns:cache:user.getProfile|{"id":"1"}': {
        key: 'user.getProfile|{"id":"1"}',
        endpointId: 'user.getProfile',
        input: { id: '1' },
        data: { name: 'old' },
        dataUpdatedAt: 1_000,
        version: '1',
      },
      'ns:outbox:entry-1': {
        id: 'entry-1',
        queue: 'default',
        endpointId: 'cart.add',
        input: {},
        state: 'pending',
        attempts: 0,
        createdAt: 10,
      },
    })

    const getProfile = makeEndpoint(
      'user.getProfile',
      async () => ({ name: 'new' })
    )
    const client = new QueryClient()
    const persisted = persistQueryClient(client, {
      sources: { getProfile },
      include: ['user.*'],
      version: '2',
      throttleMs: 0,
      storage,
      namespace: 'ns',
      now: () => 2_000,
    })
    await persisted.ready

    expect(await storage.keys('ns:cache:')).toEqual([])
    expect(await storage.keys('ns:outbox:')).toEqual(['ns:outbox:entry-1'])
    expect(client.cache.getAll()).toHaveLength(0)
    await persisted.close()
  })

  it('drops records older than maxAge and clamps future timestamps', async () => {
    const storage = createMemoryStorage({
      'ns:cache:user.getProfile|{"id":"old"}': {
        key: 'user.getProfile|{"id":"old"}',
        endpointId: 'user.getProfile',
        input: { id: 'old' },
        data: 'expired',
        dataUpdatedAt: 1_000,
        version: '1',
      },
      'ns:cache:user.getProfile|{"id":"future"}': {
        key: 'user.getProfile|{"id":"future"}',
        endpointId: 'user.getProfile',
        input: { id: 'future' },
        data: 'future',
        dataUpdatedAt: 10_000,
        version: '1',
      },
    })
    const getProfile = makeEndpoint('user.getProfile', async () => 'fresh')
    const client = new QueryClient()
    const now = 5_000
    const persisted = persistQueryClient(client, {
      sources: { getProfile },
      include: ['user.*'],
      version: '1',
      maxAge: 1_000,
      throttleMs: 0,
      storage,
      namespace: 'ns',
      now: () => now,
    })
    await persisted.ready

    expect(client.getQueryData(getProfile, { id: 'old' })).toBeUndefined()
    expect(client.getQueryData(getProfile, { id: 'future' })).toBe('future')
    const state = client.cache.get(
      buildQueryKey('user.getProfile', { id: 'future' })
    )?.getState()
    expect(state?.dataUpdatedAt).toBe(now)
    await persisted.close()
  })

  it('clear removes cache records but not outbox entries', async () => {
    const storage = createMemoryStorage()
    const getProfile = makeEndpoint('user.getProfile', async () => 'profile')
    const client = new QueryClient()
    const persisted = persistQueryClient(client, {
      sources: { getProfile },
      include: ['user.*'],
      version: '1',
      throttleMs: 0,
      storage,
    })
    await persisted.ready
    client.setQueryData(getProfile, { id: '1' }, 'profile')
    await persisted.flush()
    await storage.set('typewire-offline:outbox:e1', { id: 'e1' })

    await persisted.clear()
    expect(await storage.keys('typewire-offline:cache:')).toEqual([])
    expect(await storage.keys('typewire-offline:outbox:')).toEqual([
      'typewire-offline:outbox:e1',
    ])
    await persisted.close()
  })

  it('quota pressure evicts cache records before outbox entries', async () => {
    const inner = createMemoryStorage({
      'ns:cache:x.old': {
        key: 'x.old',
        endpointId: 'x.old',
        input: {},
        data: 1,
        dataUpdatedAt: 1,
        version: '1',
      },
      'ns:cache:x.mid': {
        key: 'x.mid',
        endpointId: 'x.mid',
        input: {},
        data: 2,
        dataUpdatedAt: 2,
        version: '1',
      },
      'ns:outbox:e1': { id: 'e1', queue: 'default', endpointId: 'x.w', input: {}, state: 'pending', attempts: 0, createdAt: 1 },
    })
    const storage = createQuotaStorage(inner, 3) as QuotaStorage
    const getData = makeEndpoint('app.getData', async () => 'fresh')
    const client = new QueryClient()
    const persisted = persistQueryClient(client, {
      sources: { getData },
      include: ['*'],
      version: '1',
      maxAge: 1_000_000,
      throttleMs: 0,
      storage,
      namespace: 'ns',
      now: () => 5_000,
    })
    await persisted.ready
    client.setQueryData(getData, {}, 'fresh', { updatedAt: 3_000 })
    await persisted.flush()

    const keys = (await storage.keys('')).sort()
    expect(keys).toContain('ns:outbox:e1')
    expect(keys).toContain(buildQueryKey('app.getData', {}).replace(/^/, 'ns:cache:'))
    expect(keys).not.toContain('ns:cache:x.old')
    await persisted.close()
  })
})
