---
"@tahanabavi/typewire-nestjs": minor
---

Accept Standard Schema contracts on every wire. Request/response validation for
HTTP, gRPC, GraphQL and socket endpoints now uses typefetch's `validate()`
helper via an internal `safeValidate()`, and `formatZodIssues()` accepts
`ValidationError`, structural Zod errors or any vendor's issue list. OpenAPI
generation uses `jsonSchemaOf()` (Standard JSON Schema, direct
`toJSONSchema()`, then Zod 4). Structured request detection and wire coercion
still read Zod schema internals, so non-Zod contracts validate flat request
shapes but do not get coercion or form-data/structured introspection. Existing
Zod contracts validate and coerce identically; Zod remains the documented
default and peer dependency. No runtime dependency was added.
