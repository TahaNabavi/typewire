/**
 * Per-endpoint policy resolution.
 *
 * Identifiers are the family's `"module.member"` keys. Matching is exact id,
 * then `"module.*"`, then `"*"` — most specific wins, the same resolution order
 * `type-permission` uses. Explicit entries always beat the built-in defaults;
 * `auth.*` defaults to `hint` so a session never crosses the channel unless a
 * caller deliberately opts it in.
 */

export type SyncPolicy =
  | 'mirror'
  | 'hint'
  | 'single-flight'
  | 'exclusive'
  | 'queue'
  | 'adopt'
  | 'local'

export type PolicyMap = Record<string, SyncPolicy>

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key)

/** Whether a pattern (exact, `"module.*"` or `"*"`) matches an endpoint id. */
export function matchesId(pattern: string, id: string): boolean {
  if (pattern === '*') return true
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1) // keep the dot: "module."
    return id.startsWith(prefix)
  }
  return pattern === id
}

/** Whether any exclude pattern covers this endpoint id. */
export function isExcluded(id: string, exclude?: readonly string[]): boolean {
  if (!exclude?.length) return false
  return exclude.some((pattern) => matchesId(pattern, id))
}

/**
 * Resolve the effective policy for one endpoint.
 *
 * Reads only apply to reads and writes only to writes; a policy that does not
 * belong to the call kind is ignored by the binding rather than reinterpreted.
 */
export function resolvePolicy(
  id: string,
  policy: PolicyMap | undefined,
  kind: 'query' | 'mutation'
): SyncPolicy {
  const module = id.includes('.') ? id.slice(0, id.indexOf('.')) : id
  const candidates = [id, `${module}.*`, '*']

  if (policy) {
    for (const candidate of candidates) {
      if (hasOwn(policy, candidate)) {
        const resolved = policy[candidate]
        if (resolved !== undefined) return resolved
      }
    }
  }

  if (id.startsWith('auth.')) return 'hint'
  return kind === 'query' ? 'mirror' : 'local'
}

/** The policy a message about `id` should obey, with exclusions folded in. */
export function effectivePolicy(
  id: string,
  options: {
    policy?: PolicyMap
    exclude?: readonly string[]
  },
  kind: 'query' | 'mutation'
): SyncPolicy {
  if (isExcluded(id, options.exclude)) return 'local'
  return resolvePolicy(id, options.policy, kind)
}
