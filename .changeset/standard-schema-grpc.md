---
"@tahanabavi/typefetch-grpc": minor
---

Standard Schema contracts. Request, response and declared typed-error schemas
validate through typefetch's shared `validate()` helper, accepting any Standard
Schema v1 validator with a `safeParse` fallback for Zod 3. Typed error bodies
remain fail-open: a body that does not match keeps the real transport failure
with raw `data` and `dataParsed: false`. Existing Zod contracts behave
identically; no runtime dependency was added.
