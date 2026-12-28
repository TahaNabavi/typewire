import { jsonSchemaOf, type AnySchema } from '../../standard-schema'
import type { AutoInputOptions } from './types'

const DEFAULT_MAX_DEPTH = 5

/**
 * Generate a request payload from a schema's JSON Schema shape.
 *
 * This reads Standard JSON Schema, not any one library's internals: a zod,
 * Valibot or ArkType request schema walks the same tree, and a schema that
 * cannot be represented throws the vendor-named introspection error so the
 * caller can supply an explicit `input` instead.
 */
export function generateInput(
  schema: AnySchema,
  options: AutoInputOptions = {}
): unknown {
  const jsonSchema = jsonSchemaOf(schema, 'draft-2020-12', 'input', {
    libraryOptions: { unrepresentable: 'any' },
  })
  return generateValue(jsonSchema, options, [], 0, jsonSchema)
}

function generateValue(
  schema: unknown,
  options: AutoInputOptions,
  path: string[],
  depth: number,
  root: unknown
): unknown {
  const override = resolveOverride(options, path)
  if (override.exists) return override.value

  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  if (depth > maxDepth) return null

  const node = resolveSchema(schema, root)
  if (node === true) return guessByPath(path, options)
  if (node === false) return failNever(path)
  if (!isObject(node)) return guessByPath(path, options)

  if (typeof node.$ref === 'string') {
    return generateValue(
      resolveRef(node.$ref, root),
      options,
      path,
      depth + 1,
      root
    )
  }

  if ('const' in node) return node.const
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0]
  if ('default' in node) return node.default

  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = node[key]
    if (Array.isArray(branches) && branches.length) {
      return generateValue(branches[0], options, path, depth + 1, root)
    }
  }

  if (Array.isArray(node.allOf) && node.allOf.length) {
    const values = node.allOf.map((part) =>
      generateValue(part, options, path, depth + 1, root)
    )
    const objects = values.filter(isRecord)
    if (objects.length === values.length && objects.length > 0) {
      return Object.assign({}, ...objects)
    }
    return values[0]
  }

  if (isNeverSchema(node)) return failNever(path)

  const type = pickType(node.type)

  if (type === 'object' || (!type && (isObject(node.properties) || isObject(node.additionalProperties)))) {
    return generateObject(node, options, path, depth, root)
  }

  if (type === 'array' || (!type && (Array.isArray(node.prefixItems) || isObject(node.items)))) {
    return generateArray(node, options, path, depth, root)
  }

  if (type === 'string') return generateString(path, node, options)
  if (type === 'number' || type === 'integer') return generateNumber(node)
  if (type === 'boolean') return true
  if (type === 'null') return null
  if (type === 'undefined' || type === 'void') return undefined

  return guessByPath(path, options)
}

function generateObject(
  node: Record<string, unknown>,
  options: AutoInputOptions,
  path: string[],
  depth: number,
  root: unknown
): Record<string, unknown> {
  const properties = isObject(node.properties) ? node.properties : undefined
  const required = new Set(
    Array.isArray(node.required) ? node.required.map(String) : []
  )
  const output: Record<string, unknown> = {}

  if (!properties) {
    if (isObject(node.additionalProperties)) {
      return {
        key: generateValue(
          node.additionalProperties,
          options,
          path.concat('key'),
          depth + 1,
          root
        ),
      }
    }
    return output
  }

  for (const [key, childSchema] of Object.entries(properties)) {
    if (options.includeOptional === false && !required.has(key)) continue
    const value = generateValue(
      childSchema,
      options,
      path.concat(key),
      depth + 1,
      root
    )
    if (value !== undefined || options.includeOptional !== false)
      output[key] = value
  }

  return output
}

function generateArray(
  node: Record<string, unknown>,
  options: AutoInputOptions,
  path: string[],
  depth: number,
  root: unknown
): unknown[] {
  if (Array.isArray(node.prefixItems)) {
    return node.prefixItems.map((item, index) =>
      generateValue(
        item,
        options,
        path.concat(String(index)),
        depth + 1,
        root
      )
    )
  }

  if (options.includeArrayItems === false) return []
  if (!isObject(node.items)) return []
  return [
    generateValue(
      node.items,
      options,
      path.concat('0'),
      depth + 1,
      root
    ),
  ]
}

function generateString(
  path: string[],
  node: Record<string, unknown>,
  options: AutoInputOptions
): string | unknown {
  const key = path[path.length - 1]?.toLowerCase() ?? ''
  const fullPath = path.join('.').toLowerCase()
  const minLength =
    typeof node.minLength === 'number' ? node.minLength : undefined
  const ensureMinLength = (value: string) =>
    minLength && value.length < minLength ? value.padEnd(minLength, 'x') : value

  if (isFileField(key, fullPath))
    return options.fileFactory?.() ?? defaultFileValue()

  if (key.includes('email')) {
    const base = 'test@example.com'
    if (!minLength || base.length >= minLength) return base

    return `test${'x'.repeat(minLength - base.length)}@example.com`
  }

  if (key.includes('url') || key.includes('website')) {
    const base = 'https://example.com'
    if (!minLength || base.length >= minLength) return base

    return `${base}/${'x'.repeat(minLength - base.length)}`
  }

  if (key === 'uuid' || key.endsWith('uuid')) {
    return '550e8400-e29b-41d4-a716-446655440000'
  }

  if (key === 'id' || key.endsWith('id') || fullPath.endsWith('.path.id')) {
    return ensureMinLength('1')
  }

  if (key.includes('phone')) return ensureMinLength('+10000000000')
  if (key.includes('name')) return ensureMinLength('Test Name')
  if (key.includes('password')) return ensureMinLength('StrongPass123!')
  if (key.includes('token')) return ensureMinLength('test-token')

  return ensureMinLength('test-string')
}

function generateNumber(node: Record<string, unknown>): number {
  if (typeof node.minimum === 'number') return node.minimum
  if (typeof node.exclusiveMinimum === 'number') return node.exclusiveMinimum
  return 1
}

function guessByPath(path: string[], options: AutoInputOptions): unknown {
  const key = path[path.length - 1]?.toLowerCase() ?? ''
  const fullPath = path.join('.').toLowerCase()

  if (isFileField(key, fullPath))
    return options.fileFactory?.() ?? defaultFileValue()
  if (key.includes('count') || key.includes('page') || key.includes('limit'))
    return 1
  if (key.startsWith('is') || key.startsWith('has') || key.includes('active'))
    return true
  return 'test-value'
}

function resolveOverride(options: AutoInputOptions, path: string[]) {
  const values = options.values ?? {}
  const candidates = [
    path.join('.'),
    path.slice(-2).join('.'),
    path[path.length - 1] ?? '',
  ]

  for (const key of candidates) {
    if (key && Object.prototype.hasOwnProperty.call(values, key)) {
      const raw = values[key]
      return {
        exists: true,
        value: typeof raw === 'function' ? raw(path.join('.')) : raw,
      }
    }
  }

  return { exists: false, value: undefined }
}

function resolveSchema(schema: unknown, root: unknown): unknown {
  if (isObject(schema) && typeof schema.$ref === 'string') {
    return resolveRef(schema.$ref, root)
  }
  return schema
}

function resolveRef(ref: string, root: unknown): unknown {
  if (!ref.startsWith('#/')) return undefined
  let current: unknown = root
  for (const rawPart of ref.slice(2).split('/')) {
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isObject(current) || !(part in current)) return undefined
    current = current[part]
  }
  return current
}

function pickType(type: unknown): string | undefined {
  if (typeof type === 'string') return type
  if (Array.isArray(type)) {
    const first = type.find((entry) => entry !== 'null') ?? type[0]
    return typeof first === 'string' ? first : undefined
  }
  return undefined
}

function isNeverSchema(node: Record<string, unknown>): boolean {
  if (!isObject(node.not)) return false
  return (
    Object.keys(node.not).length === 0 &&
    node.type === undefined &&
    node.enum === undefined &&
    node.const === undefined &&
    node.anyOf === undefined &&
    node.oneOf === undefined &&
    node.allOf === undefined
  )
}

function failNever(path: string[]): never {
  throw new Error(
    `Cannot generate input for never schema at ${path.join('.') || 'root'}`
  )
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value)
}

function isFileField(key: string, fullPath: string): boolean {
  return (
    key === 'file' ||
    key.endsWith('file') ||
    key.includes('avatar') ||
    fullPath.includes('formdata')
  )
}

function defaultFileValue(): unknown {
  if (typeof Blob !== 'undefined') {
    return new Blob(['typefetch-test-file'], { type: 'text/plain' })
  }
  return 'typefetch-test-file'
}
