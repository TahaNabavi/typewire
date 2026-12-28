---
"@tahanabavi/typefetch": minor
---

Standard Schema support across contracts, validation and schema introspection.
`validate()` runs any Standard Schema v1 validator (Zod 4, Valibot, ArkType,
custom) with a `safeParse` fallback for Zod 3, returns normalized issues, and
throws a shared `ValidationError` carrying `kind: 'validation'`, `issues` and
`vendor` instead of relying on `instanceof z.ZodError`. `validateAsync()` handles
async schemas; sync call sites reject async validators with a clear error.
`jsonSchemaOf()` reads Standard JSON Schema, a direct `toJSONSchema()`, or Zod
4's converter, and GraphQL selection sets, NestJS OpenAPI generation and the
tester's auto-input all use it. The tester's `generateInput()` walks JSON Schema
rather than Zod internals. Existing Zod contracts behave identically, Zod stays
the documented default and peer dependency, and no runtime dependency was added.
