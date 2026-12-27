---
"@tahanabavi/typefetch-query-core": minor
---

Make the cross-tab seams attachable after construction, so `syncQueryClient`
can wrap a client the app already built: `QueryClient.setGate()` / `getGate()`,
`setSources()` / `getSources()`, `QueryCache.setGate()` / `getEndpoint()`, and
`Query.setGate()`. `resolveSource(id)` now falls back to the endpoint last seen
by the cache, and existing mutation observers read the client's current gate on
each run via `MutationHooks.getGate?()`. Existing constructor options and
behaviour are unchanged.
