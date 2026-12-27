---
"@tahanabavi/type-devtools-core": minor
---

Add an optional `tab?: string` axis to `InspectorEvent` and `InspectorEntry`.
`selectEntries` hoists the first `tab` it sees onto the collapsed row, matching
the existing `transport` rule; events without one stay unchanged.
