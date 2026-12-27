# examples

Runnable demos. All private, none published.

| Example                      | What it shows                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`basic`](./basic)           | typesocket in four files — contract, server, client, run. No UI, prints an annotated frame log and exits. Start here.                                                                                                                                                                                                                                    |
| [`transports`](./transports) | One client, three wires: REST, GraphQL and gRPC on a single contract. The GraphQL query is generated from the zod response schema, and all three failure shapes normalize to one `error.kind`. Headless and self-asserting; also demonstrates `typewire list`.                                                                                           |
| [`chat`](./chat)             | A real app: multi-room chat with presence, typing, history, and a live frame inspector. socket.io server + React UI on one contract.                                                                                                                                                                                                                     |
| [`query`](./query)           | The query layer end to end: `useQuery` / `useMutation` over HTTP **and** WebSocket, declared invalidation, and the devtools panel showing both transports in one timeline. Also covers `responseType: "file"` and upload/download progress, against a real endpoint pair. Ships a React app _and_ a headless run that asserts, so `pnpm test` covers it. |
| [`sync`](./sync)             | Cross-tab sync on one `QueryClient`: mirrored cache values, single-flight reads, an exclusive write lock and a leader tab. Open the React app in two tabs to see it live, or run the headless memory-adapter harness that asserts each behaviour. |

```bash
pnpm install
pnpm --filter @typewire-examples/basic start
pnpm --filter @typewire-examples/transports start  # headless, asserts and exits
pnpm --filter @typewire-examples/transports list   # typewire list, no server needed
pnpm --filter @typewire-examples/chat dev
pnpm --filter @typewire-examples/query dev     # React app + devtools panel
pnpm --filter @typewire-examples/query start   # headless, asserts and exits
pnpm --filter @typewire-examples/sync dev      # React app — open two tabs
pnpm --filter @typewire-examples/sync start    # headless, asserts and exits
```

Each example depends on its package through `workspace:*`, so it always runs
against the local source rather than a published version. The packages resolve
through their `dist/`, which is gitignored — so `start` and `dev` run
`build:deps` first (`pnpm --filter "<example>^..." build`, its workspace
dependencies only). A fresh clone needs nothing but `pnpm install`, and you can
never run an example against a stale build.

They carry a `typecheck` script and run under `pnpm -r typecheck` in CI — if a
package change breaks an example, the PR goes red instead of the example quietly
rotting. `typecheck` and query's `test` stay bare on purpose: CI builds
everything up front, and a nested build racing `pnpm -r test` could rewrite a
`dist/` another package is reading.
