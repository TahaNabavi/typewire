/**
 * A tiny stand-in for the server. The example is about the tab axis, not
 * transport setup, so every endpoint answers through the same
 * `instrument({ resolveOverride })` seam the query example uses.
 *
 * Browser tabs share one `localStorage`-backed copy, which stands in for "the
 * server sees the write from tab A too". The headless run passes one shared
 * in-memory instance to its simulated tabs and reads its call counters for
 * assertions.
 */

export type InvoiceRecord = {
  id: string
  customer: string
  total: number
  version: number
  updatedBy: string
}

export type CheckoutResult = { orderId: string; total: number }

export type ReportResult = {
  id: string
  rows: number
  generatedAt: string
}

export type BackendCalls = {
  getInvoice: number
  updateInvoice: number
  checkout: number
  generateReport: number
}

export interface ExampleBackend {
  read(id: string): InvoiceRecord
  update(id: string, total: number, updatedBy: string): InvoiceRecord
  checkout(total: number): CheckoutResult
  generate(id: string): ReportResult
  readonly calls: BackendCalls
}

const STORAGE_KEY = 'typewire-sync-example:invoices'

function seedInvoice(id: string): InvoiceRecord {
  return {
    id,
    customer: 'Acme',
    total: 120,
    version: 1,
    updatedBy: 'seed',
  }
}

function zeroCalls(): BackendCalls {
  return { getInvoice: 0, updateInvoice: 0, checkout: 0, generateReport: 0 }
}

/** Shared in-process backend for the headless multi-tab simulation. */
export function createMemoryBackend(): ExampleBackend {
  const invoices = new Map<string, InvoiceRecord>()
  const calls = zeroCalls()
  let order = 0

  const ensure = (id: string): InvoiceRecord => {
    let record = invoices.get(id)
    if (!record) {
      record = seedInvoice(id)
      invoices.set(id, record)
    }
    return record
  }

  return {
    calls,
    read(id) {
      calls.getInvoice += 1
      return { ...ensure(id) }
    },
    update(id, total, updatedBy) {
      calls.updateInvoice += 1
      const record = ensure(id)
      record.total = total
      record.version += 1
      record.updatedBy = updatedBy
      return { ...record }
    },
    checkout(total) {
      calls.checkout += 1
      order += 1
      return { orderId: `ord_${order}`, total }
    },
    generate(id) {
      calls.generateReport += 1
      return {
        id,
        rows: 42,
        generatedAt: new Date().toISOString(),
      }
    },
  }
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

/** Browser backend backed by `localStorage`, shared by every same-origin tab. */
export function createLocalStorageBackend(storage: StorageLike): ExampleBackend {
  const calls = zeroCalls()
  let order = 0

  const load = (): Record<string, InvoiceRecord> => {
    try {
      const raw = storage.getItem(STORAGE_KEY)
      if (!raw) return {}
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, InvoiceRecord>)
        : {}
    } catch {
      return {}
    }
  }

  const save = (all: Record<string, InvoiceRecord>) => {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(all))
    } catch {
      // Private mode or quota: the example still works in-memory for this tab.
    }
  }

  const ensure = (
    all: Record<string, InvoiceRecord>,
    id: string
  ): InvoiceRecord => {
    const existing = all[id]
    if (existing) return existing
    const seeded = seedInvoice(id)
    all[id] = seeded
    save(all)
    return seeded
  }

  return {
    calls,
    read(id) {
      calls.getInvoice += 1
      const all = load()
      return { ...ensure(all, id) }
    },
    update(id, total, updatedBy) {
      calls.updateInvoice += 1
      const all = load()
      const record = ensure(all, id)
      record.total = total
      record.version += 1
      record.updatedBy = updatedBy
      save(all)
      return { ...record }
    },
    checkout(total) {
      calls.checkout += 1
      order += 1
      return { orderId: `ord_${order}_${Date.now().toString(36)}`, total }
    },
    generate(id) {
      calls.generateReport += 1
      return {
        id,
        rows: 42,
        generatedAt: new Date().toISOString(),
      }
    },
  }
}
