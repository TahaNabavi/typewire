# sync

The tab axis, on one query layer: mirrored cache values, single-flight reads,
an exclusive write lock, and a leader tab — demonstrated with two real browser
tabs and a headless run that simulates them in one process.

```bash
pnpm --filter @typewire-examples/sync dev     # React app on http://127.0.0.1:5275
pnpm --filter @typewire-examples/sync start   # headless, asserts and exits
```

Open the dev URL in **two tabs or windows side by side** to see the browser
version:

- The **leader** badge is on exactly one tab. Close it and the other becomes
  leader automatically.
- **Save total** in one tab; the other tab's query updates without a manual
  refresh.
- **mirror local +10** writes the cache directly in one tab and the other tab
  adopts the value — no endpoint call at all.
- **Checkout 300** holds an exclusive lock for 1.8 seconds. Press it in the
  other tab during that window and the second tab is rejected immediately with
  `{ kind: "aborted", locked: true, holder }`.
- **Generate weekly report** in both tabs at once: one tab runs the export and
  the other adopts its result, so `report.generate` is single-flight.
- **DevTools** (the ⚡ toggle, lower right) shows the same traffic with a tab
  badge on every row: HTTP calls carry this tab's id, and `source: "sync"` rows
  surface mirror/hint messages, lock claims, leader elections and gate outcomes
  with tags such as `mirror`, `locked`, `holder:tab_a` or `from:tab_a`. With two
  tabs open, the tab filter narrows the timeline to one runtime.

## How it is wired

There is no server. The invoice, cart and report endpoints answer through
`instrument({ resolveOverride })` — the same runtime seam the query example
uses. The browser tabs share a tiny `localStorage`-backed backend, standing in
for "the server saw tab A's write too"; the headless run passes one shared
in-memory backend to its simulated tabs so it can assert exactly how many
requests happened.

All the sync wiring lives at the setup site:

```ts
const sync = syncQueryClient(client, {
  name: 'typewire-sync-example',
  app: 'sync-example@0.1',
  policy: {
    'cart.checkout': 'exclusive',
    'report.generate': 'single-flight',
  },
})

// DevTools: one bridge, tab-stamped HTTP rows and sync activity with tags.
const bridge = new InspectorBridge()
connectTypeFetch(http, bridge, { tab: sync.tabs.tabId })
connectSync(sync, bridge)
```

The endpoints are ordinary contracts; the React components use ordinary
`useQuery` and `useMutation` calls and never mention a tab, lock or channel key.
In the browser no adapters are passed, so `createTabSync` uses
`BroadcastChannel` + `navigator.locks` by default. The headless run injects the
memory channel and memory locks so two tabs fit in one Node process.

## Layout

```txt
shared/contracts.ts   ordinary Zod endpoints — no sync in the contract
shared/backend.ts     shared in-memory / localStorage stand-in backend
shared/stack.ts       wires contracts, QueryClient, sync and policy once
client/               the React app: open it in two tabs
headless/main.ts      the same stack with memory adapters, asserting every step
```

`client/` and `headless/` both import `createStack()`, so the UI demonstrates
the same wiring the assertions cover.

## Why it is also a test

`pnpm test` runs `headless/main.ts`. It asserts:

1. a cache write in one tab mirrors into the other, keyed on the same
   `endpointId|hash(input)` query key, with no extra read;
2. a declared mutation relation invalidates and reaches the other tab;
3. concurrent `report.generate` calls make one backend request in total;
4. the losing `cart.checkout` fails with `kind: "aborted"` and the holder's tab
   id, and only one checkout runs;
5. user topics cross the channel;
6. leadership is unique and moves to the follower when the leader closes;
7. DevTools rows carry the tab id and sync action tags (including the locked
   checkout as a typed error row and the adopted report with its origin tab).

A package change that breaks any of those turns the build red instead of
leaving the example to rot.
