/**
 * Canonical JSON for a snapshot.
 *
 * A lockfile is committed and reviewed as text, so two contracts that describe
 * the same surface must serialise to the same bytes. Object key order, a
 * reordered `required` list or a reordered response enum are not surface
 * changes; sorting them here keeps them out of the diff.
 */

const UNORDERED_ARRAY_KEYS = new Set([
  'required',
  'enum',
  'anyOf',
  'oneOf',
  'allOf',
])

export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson)
  }

  if (isObject(value)) {
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (key === '$schema') continue
      result[key] = canonicalizeJson(value[key])
    }

    for (const key of Object.keys(result)) {
      const current = result[key]
      if (!Array.isArray(current)) continue
      if (UNORDERED_ARRAY_KEYS.has(key)) {
        result[key] = [...current].sort((a, b) =>
          compareStrings(stableKey(a), stableKey(b))
        )
      } else if (key === 'type' && current.every((v) => typeof v === 'string')) {
        result[key] = [...current].sort((a, b) =>
          compareStrings(String(a), String(b))
        )
      }
    }

    return result
  }

  return value
}

export function stableKey(value: unknown): string {
  return JSON.stringify(canonicalizeJson(value)) ?? 'undefined'
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  return stableKey(a) === stableKey(b)
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
