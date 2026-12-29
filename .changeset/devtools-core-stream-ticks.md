---
"@tahanabavi/type-devtools-core": minor
---

Render SSE streams on the existing progress channel:

- `InspectorProgress` gains optional `stream?: InspectorStreamProgress`
  (`event`, `frames`, `id?`, `resumed?`, `unknown?`, `invalid?`).
- `connectTypeFetch` maps each typefetch `stream` instrumentation event to
  `recordProgress`, so a stream stays one timeline row and frames never enter
  the event ring buffer.
- `InspectorStreamProgress` and `TypeFetchRequestEvent`'s `stream` member are
  exported/added.

Existing progress ticks and connectors are unchanged; no runtime dependencies.
