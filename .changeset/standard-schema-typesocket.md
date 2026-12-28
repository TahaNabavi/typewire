---
"@tahanabavi/typesocket": minor
---

Standard Schema event contracts. `request`, `ack` and `payload` schemas accept
any Standard Schema v1 validator (Zod 4, Valibot, ArkType, custom) with the
`safeParse` fallback for Zod 3, using `@tahanabavi/typefetch`'s shared
`validate()` helper. `SocketValidationError.issues` is now a list of Standard
Schema issues (`SocketIssue`), and unsupported schemas fail at client
construction or in `validateSocketContracts()` with the event and field named.
Adds `@tahanabavi/typefetch` (`^2.0.0`) as a peer dependency (workspace dev
dependency for the monorepo) - it supplies the shared validation helper and
schema inference types. Existing Zod contracts and error codes are unchanged.
