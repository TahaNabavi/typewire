---
"@tahanabavi/typewire-cli": minor
---

Teach `typewire init` about tab sync: when the query layer is selected, one
follow-up question (default off) offers `@tahanabavi/typewire-sync` and wires
`syncQueryClient(queryClient)` into the generated `query.ts`, exported as
`tabSync`. Also selectable with `--features query,sync`; `--features sync`
without `query` is a usage error.
