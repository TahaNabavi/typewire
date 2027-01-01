---
"@tahanabavi/typewire-cli": minor
---

Add `typewire snapshot` and `typewire diff` for breaking-change detection against a committed API-surface lockfile.

`snapshot` serializes each endpoint's transport-neutral surface (`transport`, `protocol`, `operation`, `target`, `auth`, `permission`, request/response/error JSON Schema) into a deterministic versioned document - no timestamps, sorted keys/enums/unions - so commits to `typewire.lock.json` show readable API-review diffs. `diff` compares the current contracts with a baseline file or git ref (`--baseline origin/main`) and classifies changes from the client's perspective: removed endpoints or changed routes, new required request fields, removed response fields, new response enum variants and response fields made optional/nullable are breaking; new optional request fields, added response fields and added errors are safe. Request and response constraints are direction-aware.

Commands support `--project` (all projects by default, with per-project baselines and fail-if-any-fails), `--output` and `--dry-run` for snapshots, `--fail-on none|breaking|any`, `--reporter default|github` for GitHub annotations, and stable versioned `--json` output. Missing/malformed baselines and unsupported snapshot versions exit `2`; failing findings exit `1`; clean runs exit `0`. No new runtime dependency; schema serialization uses `jsonSchemaOf` from `@tahanabavi/typefetch`.
