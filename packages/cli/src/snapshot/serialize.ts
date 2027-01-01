import {
  describeEndpoint,
  httpTransport,
  jsonSchemaOf,
} from '@tahanabavi/typefetch'
import type {
  AnyEndpointDefZ,
  AnySchema,
  Contracts,
  TransportAdapter,
} from '@tahanabavi/typefetch'
import { SnapshotError } from '../errors'
import { canonicalizeJson, isObject } from './canonical'

export const SNAPSHOT_VERSION = 1

export type SnapshotSchema = Record<string, unknown>

export type SnapshotEndpoint = {
  transport: string
  protocol: string
  operation: string
  target: string
  auth?: true
  permission?: unknown
  request: SnapshotSchema
  response: SnapshotSchema
  errors?: Record<string, SnapshotSchema>
}

export type ApiSnapshot = {
  version: typeof SNAPSHOT_VERSION
  endpoints: Record<string, SnapshotEndpoint>
}

/**
 * Turn contracts into the stable, transport-neutral API surface.
 *
 * There is no timestamp or generator version in the document: every field is
 * something a reviewer would want to see change in a pull request. Routes go
 * through `describeEndpoint` so this keeps working for transports that were
 * added after the CLI shipped.
 */
export function buildSnapshot(
  contracts: Contracts,
  transports: TransportAdapter[] = []
): ApiSnapshot {
  const adapters: TransportAdapter[] = [
    httpTransport as TransportAdapter,
    ...transports,
  ]
  const endpoints: Record<string, SnapshotEndpoint> = {}

  for (const moduleName of Object.keys(contracts).sort()) {
    const module = contracts[moduleName]
    if (!isObject(module)) {
      throw new SnapshotError(
        `Contract module "${moduleName}" is not an object of endpoints.`
      )
    }

    for (const endpointName of Object.keys(module).sort()) {
      const endpoint = module[endpointName] as AnyEndpointDefZ | undefined
      const id = `${moduleName}.${endpointName}`

      if (!isObject(endpoint)) {
        throw new SnapshotError(
          `Endpoint "${id}" is not a contract endpoint object.`
        )
      }

      const route = describeEndpoint(endpoint, adapters)
      const rawTransport = (endpoint as { transport?: unknown }).transport
      const transport = typeof rawTransport === 'string' ? rawTransport : 'http'

      const entry: SnapshotEndpoint = {
        transport,
        protocol: route.protocol,
        operation: route.operation,
        target: route.target,
        ...(endpoint.auth === true ? { auth: true as const } : {}),
        ...(endpoint.permission !== undefined
          ? { permission: canonicalizeJson(endpoint.permission) }
          : {}),
        request: schemaFor(endpoint.request, 'input', `${id} request`),
        response: schemaFor(endpoint.response, 'output', `${id} response`),
      }

      if (endpoint.errors && Object.keys(endpoint.errors).length > 0) {
        const errors: Record<string, SnapshotSchema> = {}
        for (const key of Object.keys(endpoint.errors).sort()) {
          const schema = endpoint.errors[key]
          if (!schema) {
            throw new SnapshotError(
              `Endpoint "${id}" has an empty schema for error "${key}".`
            )
          }
          errors[key] = schemaFor(schema, 'output', `${id} errors.${key}`)
        }
        entry.errors = errors
      }

      endpoints[id] = entry
    }
  }

  return { version: SNAPSHOT_VERSION, endpoints }
}

export function serializeSnapshot(snapshot: ApiSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`
}

export function parseSnapshot(
  raw: string,
  source: string
): ApiSnapshot {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new SnapshotError(
      `Baseline snapshot ${source} is not valid JSON: ${messageOf(error)}`
    )
  }

  if (!isObject(parsed)) {
    throw new SnapshotError(
      `Baseline snapshot ${source} is not a TypeWire snapshot object.`
    )
  }

  const version = parsed.version
  if (version !== SNAPSHOT_VERSION) {
    if (typeof version === 'number' && version > SNAPSHOT_VERSION) {
      throw new SnapshotError(
        `Baseline snapshot ${source} uses version ${version}, but this CLI supports version ${SNAPSHOT_VERSION}. Upgrade @tahanabavi/typewire-cli.`
      )
    }
    throw new SnapshotError(
      `Baseline snapshot ${source} has an unsupported version ` +
        `(${JSON.stringify(version)}). Expected ${SNAPSHOT_VERSION}.`
    )
  }

  if (!isObject(parsed.endpoints)) {
    throw new SnapshotError(
      `Baseline snapshot ${source} has no "endpoints" object.`
    )
  }

  for (const [id, endpoint] of Object.entries(parsed.endpoints)) {
    if (!isObject(endpoint)) {
      throw new SnapshotError(
        `Baseline snapshot ${source} has an invalid endpoint "${id}".`
      )
    }
    for (const field of ['transport', 'protocol', 'operation', 'target']) {
      if (typeof endpoint[field] !== 'string') {
        throw new SnapshotError(
          `Baseline snapshot ${source} endpoint "${id}" is missing string "${field}".`
        )
      }
    }
    if (!isObject(endpoint.request) || !isObject(endpoint.response)) {
      throw new SnapshotError(
        `Baseline snapshot ${source} endpoint "${id}" must carry request and response schemas.`
      )
    }
    if (endpoint.errors !== undefined) {
      if (!isObject(endpoint.errors)) {
        throw new SnapshotError(
          `Baseline snapshot ${source} endpoint "${id}" has an invalid "errors" map.`
        )
      }
      for (const [key, schema] of Object.entries(endpoint.errors)) {
        if (!isObject(schema)) {
          throw new SnapshotError(
            `Baseline snapshot ${source} endpoint "${id}" error "${key}" is not a schema object.`
          )
        }
      }
    }
  }

  return parsed as ApiSnapshot
}

function schemaFor(
  schema: AnySchema,
  io: 'input' | 'output',
  label: string
): SnapshotSchema {
  try {
    return canonicalizeJson(
      jsonSchemaOf(schema, 'draft-2020-12', io, {
        // Date, bigint and friends have no JSON Schema representation. Mapping
        // them to `{}` keeps one exotic field from making the whole snapshot
        // impossible while still surfacing a change if its type later moves.
        libraryOptions: { unrepresentable: 'any' },
      })
    ) as SnapshotSchema
  } catch (error) {
    throw new SnapshotError(
      `Cannot snapshot ${label}: ${messageOf(error)}`
    )
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
