import type { QueryClient } from '@tahanabavi/typefetch-query-core'

import type { SourceLookup } from '../pattern'
import { isIncluded } from '../pattern'
import type { StorageAdapter } from '../storage/types'
import type { PersistRecord } from './dehydrate'

export interface HydrateOptions {
  client: QueryClient
  storage: StorageAdapter
  cachePrefix: string
  include: readonly string[]
  version: string
  maxAge: number
  now: () => number
  resolveSource: SourceLookup
}

/**
 * Read persisted records and write the still-valid ones into the cache with
 * their **original** `dataUpdatedAt`.
 *
 * A version mismatch discards the cache (never migrates), records older than
 * `maxAge` are discarded, and a future timestamp (clock moved backwards) is
 * clamped to now so old data cannot look fresh forever. Hydration only lists
 * `cachePrefix`, so outbox keys are never touched.
 */
export async function hydrateCache(
  options: HydrateOptions
): Promise<PersistRecord[]> {
  const {
    client,
    storage,
    cachePrefix,
    include,
    version,
    maxAge,
    now,
    resolveSource,
  } = options
  const keys = await storage.keys(cachePrefix)
  const kept: PersistRecord[] = []
  const timestamp = now()

  for (const storageKey of keys) {
    const raw = await storage.get<PersistRecord>(storageKey)
    const invalid =
      !raw ||
      typeof raw !== 'object' ||
      typeof raw.key !== 'string' ||
      typeof raw.endpointId !== 'string'
    const fresh =
      !invalid &&
      Number.isFinite(raw.dataUpdatedAt) &&
      Math.max(0, timestamp - raw.dataUpdatedAt) <= maxAge
    if (
      !fresh ||
      String(raw.version) !== version ||
      !isIncluded(raw.endpointId, include)
    ) {
      await storage.delete(storageKey)
      continue
    }
    const source = resolveSource(raw.endpointId)
    if (!source) continue

    const updatedAt = Math.min(raw.dataUpdatedAt, timestamp)
    client.setQueryData(source, raw.input as never, raw.data as never, {
      updatedAt,
    })
    kept.push({ ...raw, dataUpdatedAt: updatedAt })
  }

  return kept
}
