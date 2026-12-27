import { useMutation, useQuery } from '@tahanabavi/typefetch-react'
import { useEffect, useState } from 'react'
import type { Stack } from '../../shared/stack.js'

const INVOICE_INPUT = { path: { id: 'inv-1' } }
const INVOICE_OPTIONS = { staleTime: 60_000 }
const REPORT_INPUT = { path: { id: 'weekly' } }

export function App({ stack }: { stack: Stack }) {
  const isLeader = useLeader(stack)

  return (
    <main>
      <header>
        <h1>TypeWire sync — the tab axis</h1>
        <p>
          Open this page in two tabs or windows side by side. Reads mirror,
          duplicate exports single-flight, checkouts take a cross-tab lock, and
          exactly one tab leads.
        </p>
      </header>

      <section className="card">
        <div className="card-head">
          <h2>This tab</h2>
          <span className={isLeader ? 'badge leader' : 'badge follower'}>
            {isLeader ? 'leader' : 'follower'}
          </span>
        </div>
        <dl className="kv">
          <dt>tab id</dt>
          <dd>
            <code>{stack.tabs.tabId}</code>
          </dd>
          <dt>locks</dt>
          <dd>
            {stack.tabs.reliable
              ? 'reliable (Web Locks)'
              : 'advisory (lease fallback)'}
          </dd>
          <dt>leader</dt>
          <dd>
            {isLeader
              ? 'holding the leader lock'
              : 'waiting for the leader to close'}
          </dd>
        </dl>
        <p className="hint">
          Close the leader tab and the follower is promoted automatically — the
          lock is released by the browser when the tab dies.
        </p>
      </section>

      <InvoiceCard stack={stack} />
      <CheckoutCard stack={stack} />
      <ReportCard stack={stack} />
    </main>
  )
}

function InvoiceCard({ stack }: { stack: Stack }) {
  const [draft, setDraft] = useState('')
  const invoice = useQuery(stack.getInvoice, INVOICE_INPUT, INVOICE_OPTIONS)
  const update = useMutation(stack.updateInvoice)

  const submit = () => {
    const total = Number(draft)
    if (!Number.isFinite(total)) return
    update.mutate({ path: { id: 'inv-1' }, body: { total } })
    setDraft('')
  }

  // A plain cache write: no endpoint call. The outgoing mirror sends the value
  // to every other tab; time-not-arrival-order stops an older tab overwriting
  // a newer local row.
  const mirrorLocalWrite = () => {
    if (!invoice.data) return
    stack.client.setQueryData(stack.getInvoice, INVOICE_INPUT, {
      ...invoice.data,
      total: invoice.data.total + 10,
      version: invoice.data.version + 1,
      updatedBy: stack.tabs.tabId,
    })
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Mirrored query</h2>
        <span className={invoice.isFetching ? 'dot fetching' : 'dot'}>
          {invoice.isFetching ? 'fetching' : invoice.isStale ? 'stale' : 'fresh'}
        </span>
      </div>

      {invoice.isLoading && <p className="muted">loading…</p>}
      {invoice.isError && <p className="error">{invoice.error?.message}</p>}
      {invoice.data && (
        <dl className="kv">
          <dt>invoice</dt>
          <dd>
            <code>{invoice.data.id}</code> — {invoice.data.customer}
          </dd>
          <dt>total</dt>
          <dd>{invoice.data.total}</dd>
          <dt>version</dt>
          <dd>{invoice.data.version}</dd>
          <dt>updated by</dt>
          <dd>
            <code>{invoice.data.updatedBy}</code>
          </dd>
        </dl>
      )}

      <div className="row">
        <input
          value={draft}
          placeholder="new total"
          inputMode="numeric"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          disabled={!draft || update.isPending}
          onClick={submit}
        >
          {update.isPending ? 'saving…' : 'save total'}
        </button>
        <button className="ghost" onClick={mirrorLocalWrite}>
          mirror local +10
        </button>
      </div>
      {update.isError && !update.isSuccess && (
        <p className="error">{update.error?.message}</p>
      )}
      <p className="hint">
        Save a new total here and the other tab updates itself. Or use{' '}
        <em>mirror local +10</em> — a cache write with no request, carried only
        by the mirror message.
      </p>
    </section>
  )
}

function CheckoutCard({ stack }: { stack: Stack }) {
  const checkout = useMutation(stack.checkout)
  const locked = lockedError(checkout.error)

  return (
    <section className="card">
      <div className="card-head">
        <h2>Exclusive write</h2>
        <span className="badge lock">cart.checkout</span>
      </div>

      <div className="row">
        <button
          disabled={checkout.isPending}
          onClick={() => checkout.mutate({ body: { total: 300 } })}
        >
          {checkout.isPending ? 'holding the lock…' : 'checkout 300'}
        </button>
      </div>

      {checkout.isPending && (
        <p className="muted">This tab holds the exclusive lock for 1.8s.</p>
      )}
      {checkout.isSuccess && checkout.data && (
        <p className="ok">
          order <code>{checkout.data.orderId}</code> — total{' '}
          {checkout.data.total}
        </p>
      )}
      {locked && (
        <p className="error">
          Already running in another tab (<code>{locked.holder}</code>) —{' '}
          <code>kind: &quot;aborted&quot;</code>, <code>locked: true</code>
        </p>
      )}
      {checkout.isError && !locked && (
        <p className="error">{checkout.error?.message}</p>
      )}

      <p className="hint">
        Press <em>checkout</em> in one tab, then the other within 1.8 seconds.
        The second tab is rejected immediately — it does not queue and it does
        not charge twice.
      </p>
    </section>
  )
}

function ReportCard({ stack }: { stack: Stack }) {
  const [report, setReport] = useState<{ id: string; rows: number } | null>(
    null
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setPending(true)
    setError(null)
    try {
      const data = await stack.client.fetchQuery(
        stack.generateReport,
        REPORT_INPUT,
        { staleTime: 0 }
      )
      setReport({ id: data.id, rows: data.rows })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Single-flight read</h2>
        <span className="badge lock">report.generate</span>
      </div>

      <div className="row">
        <button disabled={pending} onClick={() => void run()}>
          {pending ? 'generating…' : 'generate weekly report'}
        </button>
      </div>

      {report && (
        <p className="ok">
          report <code>{report.id}</code> — {report.rows} rows
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <p className="hint">
        Press in both tabs at once: one tab runs the 350 ms export, the other
        adopts its result from the channel — one request for both tabs.
      </p>
    </section>
  )
}

function useLeader(stack: Stack): boolean {
  const [isLeader, setIsLeader] = useState(() => stack.tabs.leader.isLeader())

  useEffect(() => {
    setIsLeader(stack.tabs.leader.isLeader())
    return stack.tabs.leader.subscribe(setIsLeader)
  }, [stack])

  return isLeader
}

function lockedError(error: Error | undefined) {
  if (!error) return null
  const candidate = error as Error & {
    kind?: string
    locked?: boolean
    holder?: string
  }
  return candidate.kind === 'aborted' && candidate.locked
    ? { holder: candidate.holder ?? 'unknown' }
    : null
}
