import { InspectorBridge } from '../bridge'
import { connectSync } from '../connect-sync'
import { connectTypeFetch } from '../connect-typefetch'
import { connectTypeSocket } from '../connect-typesocket'
import { selectEntries } from '../entries'
import type {
  SyncEventLike,
  SyncLike,
  TypeFetchRequestEvent,
  TypeSocketEvent,
} from '../types'

function fakeSync() {
  const handlers = new Set<(event: SyncEventLike) => void>()
  let instrumented = false
  const sync: SyncLike = {
    instrument(hook) {
      instrumented = true
      if (hook.on) handlers.add(hook.on)
      return () => {
        if (hook.on) handlers.delete(hook.on)
      }
    },
  }
  const emit = (event: SyncEventLike) => {
    for (const handler of [...handlers]) handler(event)
  }
  return { sync, emit, isInstrumented: () => instrumented }
}

describe('connectSync', () => {
  it('records an outbound mirror message with source, tab and tags', () => {
    const bridge = new InspectorBridge()
    const { sync, emit } = fakeSync()
    connectSync(sync, bridge)

    emit({
      type: 'message',
      tab: 'tab_a',
      ts: 10,
      direction: 'out',
      message: {
        t: 'data',
        tab: 'tab_a',
        key: 'user.getUser|{}',
        id: 'user.getUser',
        data: { name: 'Ada' },
      },
    })

    const [event] = bridge.getSnapshot()
    expect(event).toMatchObject({
      source: 'sync',
      kind: 'mirror',
      label: 'user.getUser',
      tab: 'tab_a',
      meta: { direction: 'out', messageType: 'data' },
    })
    expect(event?.tags).toEqual(['outbound', 'data', 'mirror'])

    const [entry] = selectEntries(bridge.getSnapshot())
    expect(entry?.tab).toBe('tab_a')
    expect(entry?.tags).toEqual(['outbound', 'data', 'mirror'])
  })

  it('tags inbound messages with the origin tab', () => {
    const bridge = new InspectorBridge()
    const { sync, emit } = fakeSync()
    connectSync(sync, bridge)

    emit({
      type: 'message',
      tab: 'tab_b',
      ts: 11,
      direction: 'in',
      message: {
        t: 'hint',
        tab: 'tab_a',
        key: 'user.getUser|{}',
        id: 'user.getUser',
      },
    })

    const [event] = bridge.getSnapshot()
    expect(event?.kind).toBe('hint')
    expect(event?.tab).toBe('tab_b')
    expect(event?.tags).toEqual(['inbound', 'hint', 'from:tab_a'])
  })

  it('records leader transitions', () => {
    const bridge = new InspectorBridge()
    const { sync, emit } = fakeSync()
    connectSync(sync, bridge)

    emit({
      type: 'leader',
      tab: 'tab_a',
      ts: 12,
      name: 'app',
      leader: true,
    })

    const [event] = bridge.getSnapshot()
    expect(event).toMatchObject({
      source: 'sync',
      kind: 'leader',
      label: 'app',
      tab: 'tab_a',
    })
    expect(event?.tags).toEqual(['leader', 'elected'])
  })

  it('maps an adopted gate to a success row, and a locked write to an error row', () => {
    const bridge = new InspectorBridge()
    const { sync, emit } = fakeSync()
    connectSync(sync, bridge)

    emit({
      type: 'gate',
      tab: 'tab_b',
      ts: 13,
      kind: 'query',
      endpointId: 'user.getUser',
      key: 'user.getUser|{}',
      policy: 'single-flight',
      outcome: 'adopted',
      from: 'tab_a',
    })
    emit({
      type: 'gate',
      tab: 'tab_b',
      ts: 14,
      kind: 'mutation',
      endpointId: 'cart.checkout',
      policy: 'exclusive',
      outcome: 'locked',
      holder: 'tab_a',
    })

    const entries = selectEntries(bridge.getSnapshot())
    expect(entries[0]).toMatchObject({
      label: 'user.getUser',
      status: 'success',
      tab: 'tab_b',
      tags: ['query', 'single-flight', 'adopted', 'from:tab_a'],
    })
    expect(entries[1]).toMatchObject({
      label: 'cart.checkout',
      status: 'error',
      errorKind: 'locked',
      tab: 'tab_b',
      tags: ['mutation', 'exclusive', 'locked', 'holder:tab_a'],
    })
  })

  it('unsubscribes when the detach function is called', () => {
    const bridge = new InspectorBridge()
    const { sync, emit } = fakeSync()
    const off = connectSync(sync, bridge)
    off()

    emit({
      type: 'leader',
      tab: 'tab_a',
      ts: 1,
      name: 'app',
      leader: true,
    })

    expect(bridge.getSnapshot()).toEqual([])
  })
})

describe('connector options', () => {
  it('stamps tab and tags on every typefetch event', () => {
    const bridge = new InspectorBridge()
    let on: ((event: TypeFetchRequestEvent) => void) | undefined
    connectTypeFetch(
      {
        instrument: (h) => {
          on = h.on
          return () => {}
        },
      },
      bridge,
      { tab: 'tab_a', tags: ['query'] }
    )
    on?.({
      type: 'start',
      requestId: 'r1',
      endpointId: 'user.getUser',
      method: 'GET',
      url: 'http://x/users/1',
      input: { path: { id: '1' } },
      timestamp: 1,
    })
    on?.({
      type: 'success',
      requestId: 'r1',
      endpointId: 'user.getUser',
      data: { id: '1' },
      durationMs: 3,
      fromMock: false,
    })

    const [entry] = selectEntries(bridge.getSnapshot())
    expect(entry?.tab).toBe('tab_a')
    expect(entry?.tags).toEqual(['query'])
  })

  it('stamps tab and tags on typesocket events', () => {
    const bridge = new InspectorBridge()
    let on: ((event: TypeSocketEvent) => void) | undefined
    connectTypeSocket(
      {
        instrument: (h) => {
          on = h.on
          return () => {}
        },
      },
      bridge,
      { tab: 'tab_b', tags: ['realtime'] }
    )
    on?.({
      type: 'inbound',
      frameId: 'f1',
      eventId: 'chat.message',
      event: 'chat:message',
      payload: { text: 'hi' },
      ts: 1,
      injected: false,
    })

    const [entry] = selectEntries(bridge.getSnapshot())
    expect(entry?.tab).toBe('tab_b')
    expect(entry?.tags).toEqual(['realtime'])
  })
})
