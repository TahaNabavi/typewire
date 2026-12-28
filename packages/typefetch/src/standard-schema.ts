/**
 * Standard Schema support
 * =======================
 * Validation is a protocol, not a library. A schema exposes `~standard.validate`
 * (and, for shape-reading features, `~standard.jsonSchema`); TypeFetch only calls
 * those methods. Zod 4 implements both specs, older Zod has `safeParse`, and any
 * other Standard Schema vendor works without an adapter — or a dependency.
 *
 * The local declarations mirror the spec's types so TypeFetch does not depend on
 * `@standard-schema/spec` (or on Zod) at runtime.
 */

/** The Standard Schema v1 interface. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1.Props<Input, Output>
}

export namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input>
    extends StandardTypedV1.Props<Input, Output> {
    /** Validates an unknown value, synchronously or asynchronously. */
    readonly validate: (
      value: unknown,
      options?: Options | undefined
    ) => Result<Output> | Promise<Result<Output>>
  }

  export type Result<Output> = SuccessResult<Output> | FailureResult

  export interface SuccessResult<Output> {
    readonly value: Output
    readonly issues?: undefined
  }

  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>
  }

  export interface Options {
    readonly libraryOptions?: Record<string, unknown> | undefined
  }

  export interface Issue {
    readonly message: string
    readonly path?:
      | ReadonlyArray<PropertyKey | PathSegment>
      | undefined
  }

  export interface PathSegment {
    readonly key: PropertyKey
  }

  export type InferInput<Schema extends StandardTypedV1> = StandardTypedV1.InferInput<Schema>
  export type InferOutput<Schema extends StandardTypedV1> = StandardTypedV1.InferOutput<Schema>
}

interface StandardTypedV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardTypedV1.Props<Input, Output>
}

namespace StandardTypedV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1
    readonly vendor: string
    readonly types?: Types<Input, Output> | undefined
  }

  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input
    readonly output: Output
  }

  export type InferInput<Schema extends StandardTypedV1> =
    NonNullable<Schema['~standard']['types']>['input']
  export type InferOutput<Schema extends StandardTypedV1> =
    NonNullable<Schema['~standard']['types']>['output']
}

/** The Standard JSON Schema v1 interface. */
export interface StandardJSONSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardJSONSchemaV1.Props<Input, Output>
}

export namespace StandardJSONSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1
    readonly vendor: string
    readonly types?: StandardTypedV1.Types<Input, Output> | undefined
    readonly jsonSchema: Converter
  }

  export interface Converter {
    readonly input: (options: Options) => Record<string, unknown>
    readonly output: (options: Options) => Record<string, unknown>
  }

  export type Target = 'draft-2020-12' | 'draft-07' | 'openapi-3.0' | ({} & string)

  export interface Options {
    readonly target: Target
    readonly libraryOptions?: Record<string, unknown> | undefined
  }

  export type InferInput<Schema extends StandardTypedV1> =
    NonNullable<Schema['~standard']['types']>['input']
  export type InferOutput<Schema extends StandardTypedV1> =
    NonNullable<Schema['~standard']['types']>['output']
}

/** The legacy Zod-shaped contract: `.safeParse` (and a `.parse` method). */
export type LegacySchema = {
  parse(value: unknown): unknown
  safeParse(value: unknown): any
}

/**
 * Anything TypeFetch can validate with.
 *
 * Standard Schema is tried first; a Zod-shaped schema with `safeParse` is the
 * compatibility path for Zod 3 and older pre-Standard libraries.
 */
export type AnySchema =
  | StandardSchemaV1<any, any>
  | LegacySchema

/** The input side of a schema's inferred type. */
export type InferSchemaInput<S> = S extends {
  readonly '~standard': { readonly types?: infer T }
}
  ? [NonNullable<T>] extends [never]
    ? S extends { readonly _input: infer I }
      ? I
      : unknown
    : NonNullable<T> extends { readonly input: infer I }
      ? I
      : unknown
  : S extends { readonly _input: infer I }
    ? I
    : unknown

/** The output side of a schema's inferred type. */
export type InferSchemaOutput<S> = S extends {
  readonly '~standard': { readonly types?: infer T }
}
  ? [NonNullable<T>] extends [never]
    ? S extends { readonly _output: infer O }
      ? O
      : S extends {
            safeParse(value: unknown): { success: true; data: infer O }
          }
        ? O
        : unknown
    : NonNullable<T> extends { readonly output: infer O }
      ? O
      : unknown
  : S extends { readonly _output: infer O }
    ? O
    : S extends {
          safeParse(value: unknown): { success: true; data: infer O }
        }
      ? O
      : unknown

/**
 * Thrown when a value fails its contract schema.
 *
 * Constructed by TypeFetch from the vendor's returned `issues`, so `kind` is
 * set by construction rather than by an `instanceof` check against whichever
 * copy of Zod happens to be loaded.
 */
export class ValidationError extends Error {
  readonly kind = 'validation' as const
  readonly issues: ReadonlyArray<StandardSchemaV1.Issue>
  readonly vendor: string

  constructor(
    issues: ReadonlyArray<StandardSchemaV1.Issue>,
    vendor = 'unknown',
    message?: string
  ) {
    const list = Array.isArray(issues) ? issues : []
    super(
      message ??
        `Validation error: ${list.map((issue) => issue.message).join(', ')}`
    )
    this.name = 'ValidationError'
    this.issues = list
    this.vendor = vendor
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

/** True when a value is a Standard Schema or a Zod-shaped schema. */
export function isSchema(value: unknown): value is AnySchema {
  return hasStandardValidate(value) || hasSafeParse(value)
}

/** Alias kept intentionally explicit for setup-time validation. */
export function isSupportedSchema(value: unknown): value is AnySchema {
  return isSchema(value)
}

/**
 * Setup-time guard: an unsupported contract schema must fail where the contract
 * is configured, naming the endpoint/event, not on the first production call.
 */
export function assertSchema(
  value: unknown,
  context: string
): asserts value is AnySchema {
  if (!isSchema(value)) {
    throw new Error(
      `[typefetch] ${context} has an unsupported schema: expected a Standard ` +
        `Schema (~standard.validate) or a schema with safeParse().`
    )
  }
}

function hasStandardValidate(value: unknown): boolean {
  const std = (value as any)?.['~standard']
  return Boolean(std) && typeof std.validate === 'function'
}

function hasSafeParse(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as any).safeParse === 'function'
  )
}

function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as any).then === 'function'
  )
}

function vendorOf(schema: AnySchema): string {
  const std = (schema as any)?.['~standard']
  if (std && typeof std.vendor === 'string') return std.vendor
  const ctor = (schema as any)?.constructor?.name
  if (typeof ctor === 'string' && /zod/i.test(ctor)) return 'zod'
  return 'unknown'
}

function toStandardIssue(raw: any): StandardSchemaV1.Issue {
  const issue: StandardSchemaV1.Issue = {
    message:
      typeof raw?.message === 'string' ? raw.message : 'Invalid input',
  }
  if (Array.isArray(raw?.path)) {
    ;(issue as { path?: StandardSchemaV1.Issue['path'] }).path = raw.path
  }
  return issue
}

function issuesFromError(error: any): StandardSchemaV1.Issue[] {
  const raw = Array.isArray(error?.issues)
    ? error.issues
    : Array.isArray(error?.errors)
      ? error.errors
      : undefined
  if (raw) return raw.map(toStandardIssue)
  return [
    toStandardIssue({
      message:
        typeof error?.message === 'string' ? error.message : 'Validation failed',
    }),
  ]
}

/**
 * Validate synchronously, or throw `ValidationError`.
 *
 * A schema whose `~standard.validate` returns a promise is rejected with a
 * clear error instead of leaking a promise out as if it were parsed data. Use
 * {@link validateAsync} for genuinely asynchronous contracts.
 */
export function validate<T = unknown>(schema: AnySchema, value: unknown): T {
  if (!isSchema(schema)) {
    throw new Error(
      '[typefetch] Unsupported schema: expected a Standard Schema or a schema with safeParse().'
    )
  }

  const std = (schema as any)['~standard']
  if (std && typeof std.validate === 'function') {
    const result = std.validate(value)
    if (isThenable(result)) {
      throw new Error(
        '[typefetch] This schema validates asynchronously; validate() is ' +
          'synchronous. Use validateAsync() for schemas that need async validation.'
      )
    }
    if (result && Array.isArray(result.issues)) {
      throw new ValidationError(result.issues, vendorOf(schema))
    }
    return (result as { value: T }).value
  }

  const result = (schema as LegacySchema).safeParse(value)
  if (isThenable(result)) {
    throw new Error(
      '[typefetch] This schema validates asynchronously; validate() is ' +
        'synchronous. Use validateAsync() for schemas that need async validation.'
    )
  }
  if (result?.success) return result.data as T
  throw new ValidationError(issuesFromError(result?.error), vendorOf(schema))
}

/** Validate a value, awaiting a Standard Schema that validates asynchronously. */
export async function validateAsync<T = unknown>(
  schema: AnySchema,
  value: unknown
): Promise<T> {
  if (!isSchema(schema)) {
    throw new Error(
      '[typefetch] Unsupported schema: expected a Standard Schema or a schema with safeParse().'
    )
  }

  const std = (schema as any)['~standard']
  if (std && typeof std.validate === 'function') {
    const result = await std.validate(value)
    if (result && Array.isArray(result.issues)) {
      throw new ValidationError(result.issues, vendorOf(schema))
    }
    return (result as { value: T }).value
  }

  const result = await (schema as LegacySchema).safeParse(value)
  if (result?.success) return result.data as T
  throw new ValidationError(issuesFromError(result?.error), vendorOf(schema))
}

/** Normalize a Standard Schema issue path (plain keys or `{ key }` segments). */
export function normalizeIssuePath(
  path: StandardSchemaV1.Issue['path'] | undefined
): PropertyKey[] {
  if (!Array.isArray(path)) return []
  return path.map((segment) =>
    segment !== null &&
    typeof segment === 'object' &&
    'key' in segment
      ? (segment as StandardSchemaV1.PathSegment).key
      : (segment as PropertyKey)
  )
}

/** Format one issue's path as a dot-separated string. */
export function formatIssuePath(
  issue: StandardSchemaV1.Issue,
  fallback = '<root>'
): string {
  const segments = normalizeIssuePath(issue.path)
  return segments.length ? segments.map(String).join('.') : fallback
}

/** Extract issues from a ValidationError or a structural Zod-like error. */
export function validationIssuesOf(
  error: unknown
): ReadonlyArray<StandardSchemaV1.Issue> | undefined {
  if (error instanceof ValidationError) return error.issues
  if (!error || typeof error !== 'object') return undefined
  const candidate = error as any
  if (
    Array.isArray(candidate.issues) &&
    (candidate.kind === 'validation' ||
      candidate.name === 'ValidationError' ||
      candidate.name === 'ZodError')
  ) {
    return candidate.issues
  }
  if (candidate.name === 'ZodError' && Array.isArray(candidate.errors)) {
    return candidate.errors
  }
  return undefined
}

/**
 * Flatten issues into `{ [firstPathSegment]: messages[] }`, matching Zod's
 * `flattenError().fieldErrors` shape used by `RichError.errors`. Root-level
 * issues have no field and are skipped here.
 */
export function fieldErrorsFromIssues(
  issues: ReadonlyArray<StandardSchemaV1.Issue>
): Record<string, string[]> {
  const errors: Record<string, string[]> = {}
  for (const issue of issues) {
    const segments = normalizeIssuePath(issue.path)
    if (!segments.length) continue
    const key = String(segments[0])
    ;(errors[key] ??= []).push(issue.message)
  }
  return errors
}

export type JsonSchemaTarget = StandardJSONSchemaV1.Target
export type JsonSchemaIo = 'input' | 'output'

export type JsonSchemaOptions = {
  /**
   * Vendor-specific conversion options. Only passed to the converter when the
   * caller actually supplies them, so third-party Standard JSON Schema
   * implementations receive the standard `{ target }` shape by default.
   */
  libraryOptions?: Record<string, unknown>
}

function tryLoadZod(): any | undefined {
  try {
    const proc = (globalThis as any).process
    const getBuiltin =
      proc && typeof proc.getBuiltinModule === 'function'
        ? proc.getBuiltinModule.bind(proc)
        : undefined
    if (getBuiltin) {
      const nodeModule = getBuiltin('module')
      const createRequire = nodeModule?.createRequire
      if (typeof createRequire === 'function') {
        const bases = [
          proc.argv?.[1] ? String(proc.argv[1]) : undefined,
          proc.cwd ? `${proc.cwd()}/noop.js` : undefined,
        ].filter((base): base is string => Boolean(base))
        for (const base of bases) {
          try {
            const req = createRequire(base)
            return req('zod')
          } catch {
            /* try the next base */
          }
        }
      }
    }
  } catch {
    /* no Node module loader in this environment */
  }

  try {
    // CommonJS bundles can still resolve an optional peer without a static
    // import, which is what keeps Zod out of a Valibot-only bundle.
    const req =
      typeof require === 'function'
        ? require
        : undefined
    return req?.('zod')
  } catch {
    return undefined
  }
}

/**
 * Produce JSON Schema for a contract schema.
 *
 * Ladder: Standard JSON Schema (`~standard.jsonSchema`) first; then a Zod-4
 * `toJSONSchema` fallback reached without a static Zod import; otherwise a
 * vendor-named error pointing at the escape hatch (`document` for GraphQL, an
 * explicit `input` for the tester).
 */
export function jsonSchemaOf(
  schema: AnySchema,
  target: JsonSchemaTarget = 'draft-2020-12',
  io: JsonSchemaIo = 'output',
  options?: JsonSchemaOptions
): Record<string, unknown> {
  const vendor = vendorOf(schema)
  const std = (schema as any)?.['~standard']
  const converter = std?.jsonSchema

  const converterCallOptions = options?.libraryOptions
    ? { target, libraryOptions: options.libraryOptions }
    : { target }

  if (converter && typeof converter[io] === 'function') {
    try {
      return converter[io](converterCallOptions) as Record<string, unknown>
    } catch (error) {
      throw conversionError(vendor, error)
    }
  }

  const direct = (schema as any)?.toJSONSchema
  if (typeof direct === 'function') {
    try {
      return direct.call(schema, {
        target,
        io,
        ...(options?.libraryOptions ?? {}),
      }) as Record<string, unknown>
    } catch (error) {
      throw conversionError(vendor, error)
    }
  }

  const zod = tryLoadZod()
  if (zod && typeof zod.toJSONSchema === 'function') {
    try {
      return zod.toJSONSchema(schema, {
        target,
        io,
        ...(options?.libraryOptions ?? {}),
      }) as Record<string, unknown>
    } catch (error) {
      throw conversionError(vendor, error)
    }
  }

  throw new Error(
    `[typefetch] Cannot derive JSON Schema for schema from vendor "${vendor}": ` +
      `it does not implement Standard JSON Schema (~standard.jsonSchema). ` +
      `Supply an explicit \`document\` for GraphQL or an explicit \`input\` ` +
      `for the tester.`
  )
}

function conversionError(vendor: string, cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return new Error(
    `[typefetch] Cannot derive JSON Schema for schema from vendor "${vendor}": ` +
      `${detail}. Supply an explicit \`document\` for GraphQL or an explicit ` +
      `\`input\` for the tester.`,
    cause instanceof Error ? { cause } : undefined
  )
}
