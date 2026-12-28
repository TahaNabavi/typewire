---
"@tahanabavi/typefetch-encryption": minor
---

Widen `encryptionMiddleware` from `Middleware<z.ZodTypeAny, z.ZodTypeAny>` to
`Middleware<AnySchema, AnySchema>` so it attaches to contracts built with any
Standard Schema validator accepted by TypeFetch 2.1. Existing Zod contracts and
all encryption behaviour are unchanged; no runtime dependency was added.
