---
"@tahanabavi/type-devtools": minor
---

Surface SSE streams on the timeline:

- An SSE call renders as one row with `StreamTicks` underneath showing the
  latest event, frame count, id and `resumed` / `unknown` / `invalid` markers
  (`describeStream`), driven by `InspectorProgress.stream` from
  `@tahanabavi/type-devtools-core`.
- Add the `sse` wire to the palette (`Palette.sse`), transport colours, badge
  and filter; the detail pane shows the stream summary.

Additive and presentation-only; no new runtime dependencies.
