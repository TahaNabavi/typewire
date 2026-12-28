import {
  InspectorBridge,
  connectQueryClient,
  connectSync,
  connectTypeFetch,
} from '@tahanabavi/type-devtools-core'
import { ApiClient } from '@tahanabavi/typefetch'
import { collectSources, QueryClient } from '@tahanabavi/typefetch-query-core'
import type { ChannelAdapter, LockAdapter } from '@tahanabavi/typewire-sync'
import { syncQueryClient } from '@tahanabavi/typewire-sync/query'
import {
  createLocalStorageBackend,
  createMemoryBackend,
  type ExampleBackend,
} from './backend.js'
import { httpContracts } from './contracts.js'

export interface StackOptions {
  name?: string
  app?: string
  tab?: string
  channel?: ChannelAdapter
  locks?: LockAdapter
  backend?: ExampleBackend
  baseUrl?: string
  /** Test hook: shorten the real delays without changing the policy map. */
  readLatencyMs?: number
  checkoutLatencyMs?: number
  generateLatencyMs?: number
}

/**
 * One tab's stack. The headless run calls this once per simulated tab with
 * memory adapters; the React app calls it once in the browser and gets the
 * real BroadcastChannel + Web Locks defaults.
 *
 * `syncQueryClient` is the only line that mentions tabs. The endpoints stay
 * ordinary contracts and the daily call sites stay ordinary `useQuery` /
 * `useMutation` calls.
 */
export function createStack(options: StackOptions = {}) {
  const backend =
    options.backend ??
    (typeof window !== 'undefined' && window.localStorage
      ? createLocalStorageBackend(window.localStorage)
      : createMemoryBackend())

  const http = new ApiClient(
    {
      baseUrl: options.baseUrl ?? 'http://localhost:9311',
      mockDelay: { min: 0, max: 0 },
    },
    httpContracts
  )
  http.init()

  const client = new QueryClient({
    // Declared once at the setup site. A mutation refetches its related query
    // without any call site naming a key.
    relations: { 'invoice.updateInvoice': ['invoice.getInvoice'] },
    // Every endpoint this client knows, so an inbound mirror can write through
    // the typed `setQueryData` even before a tab has mounted the key itself.
    sources: collectSources(http.modules),
  })

  const sync = syncQueryClient(client, {
    name: options.name ?? 'typewire-sync-example',
    app: options.app ?? 'sync-example@0.1',
    // Read policies default to `mirror`; these two writes/reads opt into locks.
    policy: {
      'cart.checkout': 'exclusive',
      'report.generate': 'single-flight',
    },
    ...(options.channel !== undefined ? { channel: options.channel } : {}),
    ...(options.locks !== undefined ? { locks: options.locks } : {}),
    ...(options.tab !== undefined ? { tab: options.tab } : {}),
  })

  const getInvoice = http.modules.invoice.getInvoice
  const updateInvoice = http.modules.invoice.updateInvoice
  const checkout = http.modules.cart.checkout
  const generateReport = http.modules.report.generate

  http.instrument({
    resolveOverride: (endpointId, input) => {
      switch (endpointId) {
        case 'invoice.getInvoice': {
          const { path } = input as { path: { id: string } }
          return {
            mock: backend.read(path.id),
            latencyMs: options.readLatencyMs ?? 80,
          }
        }
        case 'invoice.updateInvoice': {
          const { path, body } = input as {
            path: { id: string }
            body: { total: number }
          }
          const updated = backend.update(
            path.id,
            body.total,
            sync.tabs.tabId
          )
          return { mock: { ok: true, version: updated.version } }
        }
        case 'cart.checkout': {
          const { body } = input as { body: { total: number } }
          return {
            mock: backend.checkout(body.total),
            latencyMs: options.checkoutLatencyMs ?? 1800,
          }
        }
        case 'report.generate': {
          const { path } = input as { path: { id: string } }
          return {
            mock: backend.generate(path.id),
            latencyMs: options.generateLatencyMs ?? 350,
          }
        }
        default:
          return undefined
      }
    },
  })

  // DevTools picks up the sync axis here: the connector stamps the tab id on
  // every HTTP row, and connectSync records mirror/hint/lock/leader events as
  // their own rows, tagged so the panel can filter and label them.
  const bridge = new InspectorBridge()
  connectTypeFetch(http, bridge, { tab: sync.tabs.tabId })
  connectSync(sync, bridge)
  const queries = connectQueryClient(client)

  return {
    backend,
    http,
    client,
    sync,
    tabs: sync.tabs,
    bridge,
    queries,
    getInvoice,
    updateInvoice,
    checkout,
    generateReport,
  }
}

export type Stack = ReturnType<typeof createStack>
