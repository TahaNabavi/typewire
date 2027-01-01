import type { DiffFailOn } from '../config/types'
import { isObject, jsonEqual, stableKey } from '../snapshot/canonical'
import type {
  ApiSnapshot,
  SnapshotEndpoint,
  SnapshotSchema,
} from '../snapshot/serialize'

export type DiffSeverity = 'breaking' | 'safe'

export type DiffFinding = {
  severity: DiffSeverity
  kind: string
  endpointId: string
  path: string
  message: string
}

export type DiffSummary = {
  breaking: number
  safe: number
  total: number
}

export type SnapshotDiff = {
  findings: DiffFinding[]
  summary: DiffSummary
}

type SchemaSide = 'request' | 'response'

type SchemaContext = {
  endpointId: string
  side: SchemaSide
  path: string
  findings: DiffFinding[]
}

type Direction = 'restrictive' | 'permissive' | 'neutral' | 'unknown'

const ROUTE_FIELDS = [
  'transport',
  'protocol',
  'operation',
  'target',
] as const

/**
 * Annotations describe a schema, they do not change the wire surface. A typo
 * fix in a `.describe()` call must not fail a CI gate.
 */
const ANNOTATION_KEYS = new Set([
  '$schema',
  '$id',
  'title',
  'description',
  'examples',
  '$comment',
  'deprecated',
  'readOnly',
  'writeOnly',
  'default',
])

const HANDLED_KEYS = new Set([
  'type',
  'const',
  'enum',
  'oneOf',
  'anyOf',
  'allOf',
  'properties',
  'required',
  'items',
  'additionalProperties',
])

const LOWER_BOUND_KEYS = new Set([
  'minimum',
  'exclusiveMinimum',
  'minLength',
  'minItems',
  'minProperties',
])

const UPPER_BOUND_KEYS = new Set([
  'maximum',
  'exclusiveMaximum',
  'maxLength',
  'maxItems',
  'maxProperties',
])

/**
 * Compare two snapshots.
 *
 * The two sides are deliberately asymmetric. A request schema is what callers
 * must satisfy, so tightening it breaks them and loosening it is safe. A
 * response schema is what a reader validates, so expanding it (a new enum
 * value, a nullable field, a removed field) breaks old readers and restricting
 * it is safe. That is why adding a response enum value is breaking even though
 * a server team would call it additive.
 */
export function diffSnapshots(
  baseline: ApiSnapshot,
  current: ApiSnapshot
): SnapshotDiff {
  const findings: DiffFinding[] = []
  const ids = new Set([
    ...Object.keys(baseline.endpoints),
    ...Object.keys(current.endpoints),
  ])

  for (const id of [...ids].sort(compareStrings)) {
    const before = baseline.endpoints[id]
    const after = current.endpoints[id]

    if (before && !after) {
      add(findings, 'breaking', 'endpoint-removed', id, '', 'endpoint removed')
      continue
    }

    if (!before && after) {
      add(findings, 'safe', 'endpoint-added', id, '', 'endpoint added')
      continue
    }

    if (before && after) {
      compareEndpoint(before, after, id, findings)
    }
  }

  findings.sort(compareFindings)

  const breaking = findings.filter((f) => f.severity === 'breaking').length
  return {
    findings,
    summary: {
      breaking,
      safe: findings.length - breaking,
      total: findings.length,
    },
  }
}

export function hasFailingFindings(
  findings: DiffFinding[],
  failOn: DiffFailOn
): boolean {
  if (failOn === 'none') return false
  if (failOn === 'any') return findings.length > 0
  return findings.some((finding) => finding.severity === 'breaking')
}

function compareEndpoint(
  before: SnapshotEndpoint,
  after: SnapshotEndpoint,
  endpointId: string,
  findings: DiffFinding[]
) {
  for (const field of ROUTE_FIELDS) {
    if (before[field] !== after[field]) {
      add(
        findings,
        'breaking',
        `endpoint-${field}-changed`,
        endpointId,
        field,
        `${field} changed from ${show(before[field])} to ${show(after[field])}`
      )
    }
  }

  const beforeAuth = before.auth === true
  const afterAuth = after.auth === true
  if (beforeAuth !== afterAuth) {
    add(
      findings,
      'breaking',
      'endpoint-auth-changed',
      endpointId,
      'auth',
      `auth changed from ${beforeAuth} to ${afterAuth}`
    )
  }

  if (!jsonEqual(before.permission, after.permission)) {
    add(
      findings,
      'breaking',
      'endpoint-permission-changed',
      endpointId,
      'permission',
      `permission changed from ${show(before.permission)} to ${show(after.permission)}`
    )
  }

  diffSchema(before.request, after.request, {
    endpointId,
    side: 'request',
    path: 'request',
    findings,
  })

  diffSchema(before.response, after.response, {
    endpointId,
    side: 'response',
    path: 'response',
    findings,
  })

  const beforeErrors = before.errors ?? {}
  const afterErrors = after.errors ?? {}
  const errorKeys = new Set([
    ...Object.keys(beforeErrors),
    ...Object.keys(afterErrors),
  ])

  for (const key of [...errorKeys].sort(compareStrings)) {
    const inBefore = hasOwn(beforeErrors, key)
    const inAfter = hasOwn(afterErrors, key)
    const path = `errors.${key}`

    if (!inBefore && inAfter) {
      add(
        findings,
        'safe',
        'error-added',
        endpointId,
        path,
        `error response ${key} added`
      )
    } else if (inBefore && !inAfter) {
      add(
        findings,
        'breaking',
        'error-removed',
        endpointId,
        path,
        `error response ${key} removed`
      )
    } else {
      diffSchema(beforeErrors[key], afterErrors[key], {
        endpointId,
        side: 'response',
        path,
        findings,
      })
    }
  }
}

function diffSchema(
  before: unknown,
  after: unknown,
  ctx: SchemaContext
): void {
  if (jsonEqual(before, after)) return

  if (!isObject(before) || !isObject(after)) {
    add(
      ctx.findings,
      'breaking',
      `${ctx.side}-schema-changed`,
      ctx.endpointId,
      ctx.path,
      `schema changed from ${show(before)} to ${show(after)}`
    )
    return
  }

  diffType(before, after, ctx)
  diffConst(before, after, ctx)
  diffEnum(before, after, ctx)
  diffUnion(before, after, ctx, 'oneOf')
  diffUnion(before, after, ctx, 'anyOf')
  diffAllOf(before, after, ctx)
  diffObjectShape(before, after, ctx)
  diffItems(before, after, ctx)
  diffAdditionalProperties(before, after, ctx)
  diffRemaining(before, after, ctx)
}

function diffType(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const beforeHas = hasOwn(before, 'type')
  const afterHas = hasOwn(after, 'type')
  if (!beforeHas && !afterHas) return

  const beforeTypes = beforeHas ? typesOf(before.type) : undefined
  const afterTypes = afterHas ? typesOf(after.type) : undefined

  if (!beforeTypes || !afterTypes) {
    if (!jsonEqual(before.type, after.type)) {
      add(
        ctx.findings,
        'breaking',
        `${ctx.side}-schema-changed`,
        ctx.endpointId,
        ctx.path,
        `type changed from ${show(before.type)} to ${show(after.type)}`
      )
    }
    return
  }

  if (!beforeHas && afterHas) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-type-restricted`,
      ctx.endpointId,
      ctx.path,
      `type restricted to ${[...afterTypes].sort(compareStrings).join(' | ')}`
    )
    return
  }

  if (beforeHas && !afterHas) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-type-relaxed`,
      ctx.endpointId,
      ctx.path,
      `type restriction removed`
    )
    return
  }

  for (const type of [...afterTypes].sort(compareStrings)) {
    if (!beforeTypes.has(type)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'permissive'),
        `${ctx.side}-type-added`,
        ctx.endpointId,
        ctx.path,
        `type "${type}" added`
      )
    }
  }

  for (const type of [...beforeTypes].sort(compareStrings)) {
    if (!afterTypes.has(type)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'restrictive'),
        `${ctx.side}-type-removed`,
        ctx.endpointId,
        ctx.path,
        `type "${type}" removed`
      )
    }
  }
}

function diffConst(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const beforeHas = hasOwn(before, 'const')
  const afterHas = hasOwn(after, 'const')
  if (!beforeHas && !afterHas) return

  if (beforeHas && afterHas) {
    if (!jsonEqual(before.const, after.const)) {
      add(
        ctx.findings,
        'breaking',
        `${ctx.side}-const-changed`,
        ctx.endpointId,
        ctx.path,
        `const changed from ${show(before.const)} to ${show(after.const)}`
      )
    }
    return
  }

  if (!beforeHas && afterHas) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-const-added`,
      ctx.endpointId,
      ctx.path,
      `const ${show(after.const)} added`
    )
  } else {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-const-removed`,
      ctx.endpointId,
      ctx.path,
      `const ${show(before.const)} removed`
    )
  }
}

function diffEnum(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const beforeValues = Array.isArray(before.enum) ? before.enum : undefined
  const afterValues = Array.isArray(after.enum) ? after.enum : undefined
  if (!beforeValues && !afterValues) return

  if (!beforeValues && afterValues) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-enum-restricted`,
      ctx.endpointId,
      ctx.path,
      `enum constraint added: ${show(afterValues)}`
    )
    return
  }

  if (beforeValues && !afterValues) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-enum-relaxed`,
      ctx.endpointId,
      ctx.path,
      `enum constraint removed`
    )
    return
  }

  if (!beforeValues || !afterValues) return

  const beforeKeys = new Map(beforeValues.map((value) => [stableKey(value), value]))
  const afterKeys = new Map(afterValues.map((value) => [stableKey(value), value]))

  for (const [key, value] of afterKeys) {
    if (!beforeKeys.has(key)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'permissive'),
        `${ctx.side}-enum-value-added`,
        ctx.endpointId,
        ctx.path,
        `enum value ${show(value)} added`
      )
    }
  }

  for (const [key, value] of beforeKeys) {
    if (!afterKeys.has(key)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'restrictive'),
        `${ctx.side}-enum-value-removed`,
        ctx.endpointId,
        ctx.path,
        `enum value ${show(value)} removed`
      )
    }
  }
}

function diffUnion(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext,
  keyword: 'oneOf' | 'anyOf'
) {
  const beforeVariants = Array.isArray(before[keyword])
    ? before[keyword]
    : undefined
  const afterVariants = Array.isArray(after[keyword])
    ? after[keyword]
    : undefined
  if (!beforeVariants && !afterVariants) return

  if (beforeVariants && !afterVariants) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-union-removed`,
      ctx.endpointId,
      ctx.path,
      `${keyword} removed`
    )
    return
  }

  if (!beforeVariants && afterVariants) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-union-added`,
      ctx.endpointId,
      ctx.path,
      `${keyword} added`
    )
    return
  }

  if (!beforeVariants || !afterVariants) return

  const beforeKeys = new Map(
    beforeVariants.map((value) => [stableKey(value), value])
  )
  const afterKeys = new Map(
    afterVariants.map((value) => [stableKey(value), value])
  )

  for (const [key, value] of afterKeys) {
    if (!beforeKeys.has(key)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'permissive'),
        `${ctx.side}-union-variant-added`,
        ctx.endpointId,
        ctx.path,
        `${keyword} variant added: ${show(value)}`
      )
    }
  }

  for (const [key, value] of beforeKeys) {
    if (!afterKeys.has(key)) {
      add(
        ctx.findings,
        severityFor(ctx.side, 'restrictive'),
        `${ctx.side}-union-variant-removed`,
        ctx.endpointId,
        ctx.path,
        `${keyword} variant removed: ${show(value)}`
      )
    }
  }
}

function diffAllOf(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  if (!hasOwn(before, 'allOf') && !hasOwn(after, 'allOf')) return
  if (!jsonEqual(before.allOf, after.allOf)) {
    add(
      ctx.findings,
      'breaking',
      `${ctx.side}-schema-changed`,
      ctx.endpointId,
      ctx.path,
      `allOf changed`
    )
  }
}

function diffObjectShape(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const hasShape =
    hasOwn(before, 'properties') ||
    hasOwn(after, 'properties') ||
    hasOwn(before, 'required') ||
    hasOwn(after, 'required')
  if (!hasShape) return

  const beforeProps = isObject(before.properties) ? before.properties : {}
  const afterProps = isObject(after.properties) ? after.properties : {}
  const beforeRequired = stringSet(before.required)
  const afterRequired = stringSet(after.required)
  const keys = new Set([
    ...Object.keys(beforeProps),
    ...Object.keys(afterProps),
  ])

  for (const key of [...keys].sort(compareStrings)) {
    const inBefore = hasOwn(beforeProps, key)
    const inAfter = hasOwn(afterProps, key)
    const path = ctx.path ? `${ctx.path}.${key}` : key

    if (!inBefore && inAfter) {
      if (ctx.side === 'request') {
        const required = afterRequired.has(key)
        add(
          ctx.findings,
          required ? 'breaking' : 'safe',
          required
            ? 'request-required-field-added'
            : 'request-optional-field-added',
          ctx.endpointId,
          path,
          required ? 'required field added' : 'optional field added'
        )
      } else {
        add(
          ctx.findings,
          'safe',
          'response-field-added',
          ctx.endpointId,
          path,
          'field added'
        )
      }
      continue
    }

    if (inBefore && !inAfter) {
      add(
        ctx.findings,
        'breaking',
        `${ctx.side}-field-removed`,
        ctx.endpointId,
        path,
        'field removed'
      )
      continue
    }

    const wasRequired = beforeRequired.has(key)
    const isRequired = afterRequired.has(key)

    if (wasRequired && !isRequired) {
      if (ctx.side === 'request') {
        add(
          ctx.findings,
          'safe',
          'request-field-made-optional',
          ctx.endpointId,
          path,
          'field became optional'
        )
      } else {
        add(
          ctx.findings,
          'breaking',
          'response-field-made-optional',
          ctx.endpointId,
          path,
          'field became optional'
        )
      }
    } else if (!wasRequired && isRequired) {
      if (ctx.side === 'request') {
        add(
          ctx.findings,
          'breaking',
          'request-field-made-required',
          ctx.endpointId,
          path,
          'field became required'
        )
      } else {
        add(
          ctx.findings,
          'safe',
          'response-field-made-required',
          ctx.endpointId,
          path,
          'field became required'
        )
      }
    }

    diffSchema(beforeProps[key], afterProps[key], {
      ...ctx,
      path,
    })
  }
}

function diffItems(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const beforeHas = hasOwn(before, 'items')
  const afterHas = hasOwn(after, 'items')
  if (!beforeHas && !afterHas) return

  const beforeItems = before.items
  const afterItems = after.items

  if (!beforeHas && afterHas) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-items-added`,
      ctx.endpointId,
      ctx.path,
      'array item schema added'
    )
    return
  }

  if (beforeHas && !afterHas) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-items-removed`,
      ctx.endpointId,
      ctx.path,
      'array item schema removed'
    )
    return
  }

  if (isObject(beforeItems) && isObject(afterItems)) {
    diffSchema(beforeItems, afterItems, {
      ...ctx,
      path: `${ctx.path}[]`,
    })
    return
  }

  if (!jsonEqual(beforeItems, afterItems)) {
    add(
      ctx.findings,
      'breaking',
      `${ctx.side}-schema-changed`,
      ctx.endpointId,
      ctx.path,
      'array item schema changed'
    )
  }
}

function diffAdditionalProperties(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const beforeHas = hasOwn(before, 'additionalProperties')
  const afterHas = hasOwn(after, 'additionalProperties')
  if (!beforeHas && !afterHas) return

  // JSON Schema defaults additionalProperties to true when absent.
  const beforeValue = beforeHas ? before.additionalProperties : true
  const afterValue = afterHas ? after.additionalProperties : true
  if (jsonEqual(beforeValue, afterValue)) return

  if (isObject(beforeValue) && isObject(afterValue)) {
    diffSchema(beforeValue, afterValue, {
      ...ctx,
      path: ctx.path ? `${ctx.path}.*` : '*',
    })
    return
  }

  const rank = (value: unknown) =>
    value === true ? 2 : value === false ? 0 : 1
  const beforeRank = rank(beforeValue)
  const afterRank = rank(afterValue)

  if (afterRank < beforeRank) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'restrictive'),
      `${ctx.side}-additional-properties-tightened`,
      ctx.endpointId,
      ctx.path,
      'additional properties tightened'
    )
  } else if (afterRank > beforeRank) {
    add(
      ctx.findings,
      severityFor(ctx.side, 'permissive'),
      `${ctx.side}-additional-properties-loosened`,
      ctx.endpointId,
      ctx.path,
      'additional properties loosened'
    )
  } else {
    add(
      ctx.findings,
      'breaking',
      `${ctx.side}-schema-changed`,
      ctx.endpointId,
      ctx.path,
      `additionalProperties changed from ${show(beforeValue)} to ${show(afterValue)}`
    )
  }
}

function diffRemaining(
  before: SnapshotSchema,
  after: SnapshotSchema,
  ctx: SchemaContext
) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])

  for (const key of [...keys].sort(compareStrings)) {
    if (HANDLED_KEYS.has(key) || ANNOTATION_KEYS.has(key)) continue

    const inBefore = hasOwn(before, key)
    const inAfter = hasOwn(after, key)
    const beforeValue = inBefore ? before[key] : undefined
    const afterValue = inAfter ? after[key] : undefined
    if (jsonEqual(beforeValue, afterValue)) continue

    const direction = keywordDirection(key, beforeValue, afterValue)
    if (direction === 'neutral') continue

    if (direction === 'unknown') {
      add(
        ctx.findings,
        'breaking',
        `${ctx.side}-schema-changed`,
        ctx.endpointId,
        ctx.path,
        `"${key}" changed from ${show(beforeValue)} to ${show(afterValue)}`
      )
      continue
    }

    const severity = severityFor(ctx.side, direction)
    const kind =
      `${ctx.side}-constraint-` +
      (direction === 'restrictive' ? 'tightened' : 'loosened')
    const detail =
      !inBefore && inAfter
        ? `constraint "${key}" added (${show(afterValue)})`
        : inBefore && !inAfter
          ? `constraint "${key}" removed`
          : `constraint "${key}" changed from ${show(beforeValue)} to ${show(afterValue)}`

    add(
      ctx.findings,
      severity,
      kind,
      ctx.endpointId,
      ctx.path,
      detail
    )
  }
}

function keywordDirection(
  key: string,
  before: unknown,
  after: unknown
): Direction {
  if (before === undefined && after !== undefined) return 'restrictive'
  if (before !== undefined && after === undefined) return 'permissive'
  if (jsonEqual(before, after)) return 'neutral'

  if (
    LOWER_BOUND_KEYS.has(key) &&
    typeof before === 'number' &&
    typeof after === 'number'
  ) {
    return after > before
      ? 'restrictive'
      : after < before
        ? 'permissive'
        : 'neutral'
  }

  if (
    UPPER_BOUND_KEYS.has(key) &&
    typeof before === 'number' &&
    typeof after === 'number'
  ) {
    return after < before
      ? 'restrictive'
      : after > before
        ? 'permissive'
        : 'neutral'
  }

  if (
    key === 'uniqueItems' &&
    typeof before === 'boolean' &&
    typeof after === 'boolean'
  ) {
    return after && !before
      ? 'restrictive'
      : !after && before
        ? 'permissive'
        : 'neutral'
  }

  return 'unknown'
}

function severityFor(side: SchemaSide, direction: Direction): DiffSeverity {
  if (direction === 'unknown') return 'breaking'
  if (side === 'request') {
    return direction === 'restrictive' ? 'breaking' : 'safe'
  }
  return direction === 'restrictive' ? 'safe' : 'breaking'
}

function typesOf(value: unknown): Set<string> | undefined {
  if (typeof value === 'string') return new Set([value])
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
    return new Set(value)
  }
  return undefined
}

function stringSet(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set()
  return new Set(value.filter((v): v is string => typeof v === 'string'))
}

function add(
  findings: DiffFinding[],
  severity: DiffSeverity,
  kind: string,
  endpointId: string,
  path: string,
  message: string
) {
  findings.push({ severity, kind, endpointId, path, message })
}

function compareFindings(a: DiffFinding, b: DiffFinding): number {
  return (
    compareStrings(a.endpointId, b.endpointId) ||
    compareStrings(a.path, b.path) ||
    compareStrings(a.severity, b.severity) ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.message, b.message)
  )
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function show(value: unknown): string {
  if (value === undefined) return 'unset'
  if (typeof value === 'string') return JSON.stringify(value)
  return JSON.stringify(value) ?? String(value)
}
