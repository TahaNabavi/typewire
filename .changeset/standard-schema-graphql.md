---
"@tahanabavi/typefetch-graphql": minor
---

Standard Schema and Standard JSON Schema contracts. Selection-set generation
reads typefetch's `jsonSchemaOf()` ladder (Standard JSON Schema, direct
`toJSONSchema()`, then Zod 4) and wraps introspection failures in
`DocumentGenerationError` naming the vendor and the `document` escape hatch.
Request, response and typed-error validation use typefetch's shared `validate()`
helper, including the `safeParse` fallback for Zod 3. Existing Zod contracts
generate identical documents and validate identically; no runtime dependency
was added.
