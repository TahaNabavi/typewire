---
"@tahanabavi/type-devtools": minor
---

Render the sync axis in the panel: tab badges on rows, action tags from
`connectSync` and connector `{ tags }`, a traffic-derived tab filter, and
search/copy support for `tab` and `tags`. Re-export `connectSync` and the new
`ConnectorOptions` / sync-like types from core. `transportColor` understands the
`sync` wire. Existing timelines without tabs or tags remain unchanged.
