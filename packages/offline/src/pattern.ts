import {
  collectSources,
  type AnyQuerySource,
  type QueryClient,
  type SourceResolver,
} from '@tahanabavi/typefetch-query-core'

export function isIncluded(id: string, include: readonly string[]): boolean {
  return include.some(
    (pattern) =>
      pattern === '*' ||
      (pattern.endsWith('.*')
        ? id.startsWith(pattern.slice(0, -1))
        : pattern === id)
  )
}

/**
 * Resolve a pattern map (`{ "cart.*": "cart" }`) with the family's
 * exact → `"module.*"` → `"*"` precedence. Returns the fallback when nothing
 * matches.
 */
export function resolveMappedName(
  id: string,
  map: Record<string, string> | undefined,
  fallback: string
): string {
  if (!map) return fallback
  const moduleName = id.includes('.') ? id.slice(0, id.indexOf('.')) : id
  for (const candidate of [id, `${moduleName}.*`, '*']) {
    if (candidate in map && map[candidate] !== undefined) {
      return map[candidate] as string
    }
  }
  return fallback
}

/**
 * What callers pass as `sources`: a `SourceResolver` (function or prebuilt
 * id→endpoint map), or a generated client's `.modules` tree. The design's
 * snippets pass `sources: api.modules`, so both are normalised here once at the
 * setup site.
 */
export type SourcesInput = SourceResolver | Record<string, unknown>

export type SourceLookup = (endpointId: string) => AnyQuerySource | undefined

export function createSourceLookup(
  sources: SourcesInput | undefined,
  client: QueryClient
): SourceLookup {
  let collected: Record<string, AnyQuerySource> | undefined
  return (id) => {
    if (sources) {
      const direct =
        typeof sources === 'function'
          ? sources(id)
          : (sources as Record<string, unknown>)[id]
      if (typeof direct === 'function') return direct as AnyQuerySource
      if (typeof sources !== 'function') {
        if (!collected) collected = collectSources(sources)
        const found = collected[id]
        if (found) return found
      }
    }
    return client.resolveSource(id)
  }
}
