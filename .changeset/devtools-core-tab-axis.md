---
"@tahanabavi/type-devtools-core": minor
---

Add optional `tab?: string` and `tags?: string[]` fields to `InspectorEvent`
and `InspectorEntry`. `selectEntries` hoists the first `tab` it sees onto the
collapsed row (matching the existing `transport` rule) and aggregates tags across
the row, deduped in first-seen order.

`connectTypeFetch` and `connectTypeSocket` accept an optional `{ tab, tags }`
third argument stamped on every event they record. Add `connectSync(sync,
bridge)`, a structural connector that maps the sync layer's `instrument` seam
into `source: "sync"` rows with tab badges, action tags, adopted successes and
typed locked/unavailable errors. The package stays dependency-free.
