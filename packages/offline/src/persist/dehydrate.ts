/**
 * The persisted shape of one cache entry. Deliberately narrow: only facts that
 * mean something in a future process are written. The error, fetch status and
 * observer count are all process-local and would only confuse a hydration.
 */
export interface PersistRecord {
  /** The query cache key: `endpointId|hash(input)`. */
  key: string
  endpointId: string
  input: unknown
  data: unknown
  dataUpdatedAt: number
  version: string
}

export function buildRecord(input: {
  key: string
  endpointId: string
  input: unknown
  data: unknown
  dataUpdatedAt: number
  version: string
}): PersistRecord {
  return {
    key: input.key,
    endpointId: input.endpointId,
    input: input.input,
    data: input.data,
    dataUpdatedAt: input.dataUpdatedAt,
    version: input.version,
  }
}
