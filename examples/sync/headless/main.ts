import { selectEntries } from '@tahanabavi/type-devtools-core'
import {
  createMemoryChannel,
  createMemoryLocks,
} from '@tahanabavi/typewire-sync'
import assert from 'node:assert/strict'
import { createMemoryBackend } from '../shared/backend.js'
import { createStack } from '../shared/stack.js'

/**
 * The same stack the React app uses, with two simulated tabs in one process.
 *
 * Memory adapters are the Layer 0 seams with the browser APIs swapped out, so
 * this exercises the real protocol, query binding, locks and leader election
 * without a browser — and asserts every step, because `pnpm test` runs it.
 */

const name = 'typewire-sync-example'
const hub = createMemoryChannel()
const locks = createMemoryLocks()
const backend = createMemoryBackend()

const makeTab = (tab: string) =>
  createStack({
    name,
    tab,
    channel: hub.connect(),
    locks,
    backend,
    readLatencyMs: 10,
    checkoutLatencyMs: 200,
    generateLatencyMs: 120,
  })

const tabA = makeTab('tab_a')
const tabB = makeTab('tab_b')
const invoiceInput = { path: { id: 'inv-1' } }

try {
  // ── 1. Declared relation reaches the other tab ───────────────────────────
  const observerA = tabA.client.watchQuery(tabA.getInvoice, invoiceInput, {
    staleTime: 60_000,
  })
  const observerB = tabB.client.watchQuery(tabB.getInvoice, invoiceInput, {
    staleTime: 60_000,
  })
  const offA = observerA.subscribe(() => {})
  const offB = observerB.subscribe(() => {})

  await waitFor(
    () =>
      observerA.getSnapshot().isSuccess && observerB.getSnapshot().isSuccess
  )
  assert.equal(observerA.getSnapshot().data?.version, 1)
  assert.equal(observerB.getSnapshot().data?.version, 1)

  // The mutation names no cache key; the setup-site relation does. The other
  // tab still ends up on the new total.
  await tabA.client.watchMutation(tabA.updateInvoice).mutateAsync({
    path: { id: 'inv-1' },
    body: { total: 300 },
  })
  await waitFor(() => observerB.getSnapshot().data?.total === 300)
  assert.equal(observerB.getSnapshot().data?.version, 2)
  assert.equal(backend.calls.updateInvoice, 1)

  // ── 2. Mirror: one cache write becomes both tabs' value ──────────────────
  const getsBeforeMirror = backend.calls.getInvoice
  const newer =
    Math.max(
      observerA.getSnapshot().dataUpdatedAt,
      observerB.getSnapshot().dataUpdatedAt
    ) + 1
  tabA.client.setQueryData(
    tabA.getInvoice,
    invoiceInput,
    {
      id: 'inv-1',
      customer: 'Acme',
      total: 340,
      version: 3,
      updatedBy: 'tab_a',
    },
    { updatedAt: newer }
  )
  await waitFor(() => observerB.getSnapshot().data?.version === 3)

  assert.equal(observerB.getSnapshot().data?.total, 340)
  assert.equal(
    observerB.getSnapshot().data?.updatedBy,
    'tab_a',
    'the origin tab id travels with the mirrored row'
  )
  assert.equal(
    backend.calls.getInvoice,
    getsBeforeMirror,
    'mirroring the write must not make the other tab refetch'
  )

  offA()
  offB()
  observerA.destroy()
  observerB.destroy()

  // ── 3. Single-flight: two tabs, one export request ───────────────────────
  const generatesBefore = backend.calls.generateReport
  const [reportA, reportB] = await Promise.all([
    tabA.client.fetchQuery(tabA.generateReport, { path: { id: 'weekly' } }),
    tabB.client.fetchQuery(tabB.generateReport, { path: { id: 'weekly' } }),
  ])

  assert.deepEqual(reportA, reportB)
  assert.equal(reportA.rows, 42)
  assert.equal(
    backend.calls.generateReport,
    generatesBefore + 1,
    'the second tab adopts the holder result instead of running its own request'
  )

  // ── 4. Exclusive write: the loser fails closed, with the holder named ────
  const firstCheckout = tabA.client
    .watchMutation(tabA.checkout)
    .mutateAsync({ body: { total: 300 } })
  await waitFor(() =>
    hub
      .getMessages()
      .some((message) => message.t === 'claim' && message.lock.startsWith('m:'))
  )

  await assert.rejects(
    () => tabB.client.watchMutation(tabB.checkout).mutateAsync({ body: { total: 300 } }),
    (error: Error & {
      kind?: string
      locked?: boolean
      holder?: string
    }) => {
      assert.equal(error.kind, 'aborted')
      assert.equal(error.locked, true)
      assert.equal(error.holder, 'tab_a')
      return true
    },
    'a second tab gets a locked error instead of charging twice'
  )

  const checkoutResult = await firstCheckout
  assert.equal(checkoutResult.total, 300)
  assert.equal(backend.calls.checkout, 1, 'only the winning tab reached checkout')

  // ── 5. User topics cross the channel ─────────────────────────────────────
  const seen: unknown[] = []
  const offTopic = tabB.tabs.on('toast', (payload) => seen.push(payload))
  tabA.tabs.emit('toast', { text: 'saved' })
  assert.deepEqual(seen, [{ text: 'saved' }])
  offTopic()

  // ── 6. Leader: exactly one tab, failover when the holder closes ──────────
  // DevTools sees the tab axis and sync tags for the traffic above.
  const entriesA = selectEntries(tabA.bridge.getSnapshot())
  const entriesB = selectEntries(tabB.bridge.getSnapshot())

  assert.ok(
    entriesA.some(
      (entry) => entry.source === 'http' && entry.tab === 'tab_a'
    ),
    'the HTTP connector stamps this tab id onto its rows'
  )
  assert.ok(
    entriesB.some(
      (entry) =>
        entry.source === 'sync' &&
        entry.label === 'cart.checkout' &&
        entry.tab === 'tab_b' &&
        entry.status === 'error' &&
        entry.errorKind === 'locked' &&
        entry.tags?.includes('locked') === true &&
        entry.tags?.includes('holder:tab_a') === true
    ),
    'the locked checkout is a tagged error row on the devtools timeline'
  )
  assert.ok(
    entriesB.some(
      (entry) =>
        entry.label === 'report.generate' &&
        entry.tags?.includes('adopted') === true &&
        entry.tags?.includes('from:tab_a') === true
    ),
    'the adopted report carries the adopting policy and origin tab tags'
  )

  await waitFor(
    () => tabA.tabs.leader.isLeader() || tabB.tabs.leader.isLeader()
  )
  assert.notEqual(
    tabA.tabs.leader.isLeader(),
    tabB.tabs.leader.isLeader(),
    'exactly one tab leads'
  )

  const leader = tabA.tabs.leader.isLeader() ? tabA : tabB
  const follower = leader === tabA ? tabB : tabA
  assert.equal(follower.tabs.leader.isLeader(), false)

  // Closing the leader's sync releases the Web Lock / memory lock; the
  // follower is promoted without polling or a heartbeat.
  leader.sync.close()
  await waitFor(() => follower.tabs.leader.isLeader())

  follower.sync.close()
} catch (error) {
  tabA.sync.close()
  tabB.sync.close()
  throw error
}

/** Poll until `predicate` holds; locks and leader election settle in microtasks. */
async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
