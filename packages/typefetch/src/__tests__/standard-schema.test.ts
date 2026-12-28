import { z } from 'zod'
import {
  ApiClient,
  RichError,
  ValidationError,
  fieldErrorsFromIssues,
  formatIssuePath,
  isSchema,
  jsonSchemaOf,
  normalizeIssuePath,
  validate,
  validateAsync,
  validationIssuesOf,
  type AnySchema,
  type StandardJSONSchemaV1,
  type StandardSchemaV1,
} from '../index'
import { generateInput } from '../modules/tester/generate-input'
import { createApiTestRunner } from '../modules/tester/runner'
import type { Contracts } from '../types'

global.fetch = jest.fn()
const fetchMock = fetch as jest.MockedFunction<typeof fetch>

type Converter = StandardJSONSchemaV1.Converter

function standardSchema<Input, Output>(
  vendor: string,
  run: (
    value: unknown
  ) =>
    | StandardSchemaV1.Result<Output>
    | Promise<StandardSchemaV1.Result<Output>>,
  jsonSchema?: Converter
): AnySchema {
  return {
    '~standard': {
      version: 1,
      vendor,
      // Present so inference helpers can recover the input/output types.
      types: undefined as unknown as { input: Input; output: Output },
      validate: (value: unknown) => run(value),
      ...(jsonSchema ? { jsonSchema } : {}),
    },
  } as AnySchema
}

function valibotUserSchema(): AnySchema {
  return standardSchema<
    { name: string },
    { name: string }
  >(
    'valibot',
    (value) => {
      const record = value as { name?: unknown } | null
      if (
        record &&
        typeof record.name === 'string' &&
        record.name.length >= 2
      ) {
        return { value: { name: record.name.trim() } }
      }
      return {
        issues: [
          {
            message: 'Invalid type: Expected string with length >= 2',
            path: [{ key: 'name' }],
          },
        ],
      }
    },
    {
      input: ({ target }) => ({
        $schema:
          target === 'draft-2020-12'
            ? 'https://json-schema.org/draft/2020-12/schema'
            : undefined,
        type: 'object',
        properties: { name: { type: 'string', minLength: 2 } },
        required: ['name'],
        additionalProperties: false,
      }),
      output: ({ target }) => ({
        $schema:
          target === 'draft-2020-12'
            ? 'https://json-schema.org/draft/2020-12/schema'
            : undefined,
        type: 'object',
        properties: { name: { type: 'string', minLength: 2 } },
        required: ['name'],
        additionalProperties: false,
      }),
    }
  )
}

function arktypeCountSchema(): AnySchema {
  return standardSchema<{ count: number }, { count: number }>(
    'arktype',
    (value) => {
      const record = value as { count?: unknown } | null
      if (record && typeof record.count === 'number' && record.count >= 0) {
        return { value: { count: record.count } }
      }
      return {
        issues: [
          {
            message: 'count must be a non-negative number',
            path: ['count'],
          },
        ],
      }
    }
  )
}

function legacyZod3Schema(): AnySchema {
  const parse = (value: unknown) => {
    const record = value as { id?: unknown } | null
    if (record && typeof record.id === 'string' && record.id.length > 0) {
      return { id: record.id }
    }
    throw new Error('invalid id')
  }
  return {
    parse,
    safeParse(value: unknown) {
      try {
        return { success: true, data: parse(value) }
      } catch {
        return {
          success: false,
          error: {
            name: 'ZodError',
            issues: [
              {
                message: 'Invalid type: Expected string',
                path: ['id'],
              },
            ],
          },
        }
      }
    },
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('validate()', () => {
  it('uses ~standard.validate and returns the parsed output', () => {
    const schema = valibotUserSchema()
    expect(validate(schema, { name: '  Ada  ' })).toEqual({ name: 'Ada' })
  })

  it('throws our ValidationError carrying vendor, issues and kind', () => {
    const schema = valibotUserSchema()
    try {
      validate(schema, { name: 'A' })
      throw new Error('expected validate() to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError)
      const validation = error as ValidationError
      expect(validation.name).toBe('ValidationError')
      expect(validation.kind).toBe('validation')
      expect(validation.vendor).toBe('valibot')
      expect(validation.issues).toEqual([
        expect.objectContaining({ message: expect.stringContaining('string') }),
      ])
      expect(validationIssuesOf(validation)).toBe(validation.issues)
    }
  })

  it('normalizes plain-key and { key } issue paths for every vendor', () => {
    const valibotError = (() => {
      try {
        validate(valibotUserSchema(), {})
      } catch (error) {
        return error
      }
      return undefined
    })()
    const arktypeError = (() => {
      try {
        validate(arktypeCountSchema(), { count: -1 })
      } catch (error) {
        return error
      }
      return undefined
    })()

    expect(normalizeIssuePath(validationIssuesOf(valibotError)![0]!.path)).toEqual([
      'name',
    ])
    expect(normalizeIssuePath(validationIssuesOf(arktypeError)![0]!.path)).toEqual([
      'count',
    ])
    expect(formatIssuePath(validationIssuesOf(valibotError)![0]!)).toBe('name')
    expect(formatIssuePath({ message: 'root' })).toBe('<root>')
    expect(fieldErrorsFromIssues(validationIssuesOf(valibotError)!)).toEqual({
      name: ['Invalid type: Expected string with length >= 2'],
    })
    expect(fieldErrorsFromIssues(validationIssuesOf(arktypeError)!)).toEqual({
      count: ['count must be a non-negative number'],
    })
  })

  it('reports an unsupported schema clearly', () => {
    expect(isSchema({})).toBe(false)
    expect(() => validate({} as AnySchema, {})).toThrow(/Unsupported schema/)
  })

  it('a zod 3 schema still validates through safeParse', () => {
    const schema = legacyZod3Schema()
    expect(isSchema(schema)).toBe(true)
    expect(validate(schema, { id: 'abc' })).toEqual({ id: 'abc' })
    expect(() => validate(schema, {})).toThrow(ValidationError)
  })

  it('an async schema throws rather than returning a promise as data', async () => {
    const schema = standardSchema<{ name: string }, { name: string }>(
      'valibot',
      async (value) => {
        await Promise.resolve()
        const record = value as { name?: unknown } | null
        return record && typeof record.name === 'string'
          ? { value: { name: record.name } }
          : { issues: [{ message: 'Expected a name', path: [{ key: 'name' }] }] }
      }
    )

    expect(() => validate(schema, { name: 'Ada' })).toThrow(
      /validates asynchronously.*validateAsync/
    )
    await expect(validateAsync(schema, { name: 'Ada' })).resolves.toEqual({
      name: 'Ada',
    })
    await expect(validateAsync(schema, {})).rejects.toBeInstanceOf(
      ValidationError
    )
  })
})

describe('ApiClient Standard Schema contracts', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('a valibot contract validates on the way out and the way in', async () => {
    const contractSchema = valibotUserSchema()
    const contracts = {
      user: {
        create: {
          method: 'POST',
          path: '/users',
          request: contractSchema,
          response: contractSchema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()

    fetchMock.mockResolvedValueOnce(jsonResponse({ name: '  Grace  ' }))
    const result = await client.modules.user.create({ name: '  Ada  ' })

    expect(result).toEqual({ name: 'Grace' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/users',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Ada' }),
      })
    )
  })

  it('an arktype contract validates on the way out and the way in', async () => {
    const countSchema = arktypeCountSchema()
    const contracts = {
      metrics: {
        add: {
          method: 'POST',
          path: '/metrics',
          request: countSchema,
          response: countSchema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()

    fetchMock.mockResolvedValueOnce(jsonResponse({ count: 4 }))
    await expect(client.modules.metrics.add({ count: 2 })).resolves.toEqual({
      count: 4,
    })

    const error = await client.modules.metrics
      .add({ count: -1 })
      .catch((e) => e)
    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('validation')
    expect(error.errors).toEqual({
      count: ['count must be a non-negative number'],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a zod 3 schema still validates through safeParse', async () => {
    const schema = legacyZod3Schema()
    const contracts = {
      user: {
        get: {
          method: 'GET',
          path: '/users/:id',
          request: z.object({ path: z.object({ id: z.string() }) }),
          response: schema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()

    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'u1' }))
    await expect(
      client.modules.user.get({ path: { id: 'u1' } })
    ).resolves.toEqual({ id: 'u1' })
  })

  it('a schema with neither interface fails at client construction', () => {
    const contracts = {
      user: {
        broken: {
          method: 'GET',
          path: '/broken',
          request: {} as any,
          response: {} as any,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    expect(() => client.init()).toThrow(/user\.broken.*unsupported schema/i)
  })

  it('issues carry the failing path for every vendor', async () => {
    const valibotContracts = {
      user: {
        create: {
          method: 'POST',
          path: '/users',
          request: valibotUserSchema(),
          response: valibotUserSchema(),
        },
      },
    } satisfies Contracts
    const valibotClient = new ApiClient(
      { baseUrl: 'https://api.test' },
      valibotContracts
    )
    valibotClient.init()

    await expect(
      valibotClient.modules.user.create({ name: 'A' })
    ).rejects.toMatchObject({
      kind: 'validation',
      errors: { name: [expect.any(String)] },
    })

    const arktypeContracts = {
      metrics: {
        add: {
          method: 'POST',
          path: '/metrics',
          request: arktypeCountSchema(),
          response: arktypeCountSchema(),
        },
      },
    } satisfies Contracts
    const arktypeClient = new ApiClient(
      { baseUrl: 'https://api.test' },
      arktypeContracts
    )
    arktypeClient.init()
    fetchMock.mockResolvedValueOnce(jsonResponse({ count: -5 }))

    await expect(
      arktypeClient.modules.metrics.add({ count: 1 })
    ).rejects.toMatchObject({
      kind: 'validation',
      errors: { count: ['count must be a non-negative number'] },
    })
  })

  it('a validation failure is kind "validation" with two zod copies loaded', async () => {
    // A ZodError constructed by another copy of zod: same name/shape, different
    // constructor, so the old `instanceof z.ZodError` check classified it as
    // `unknown`.
    class ForeignZodError extends Error {
      issues = [
        { message: 'Expected string', code: 'invalid_type', path: ['id'] },
      ]
      constructor() {
        super('Validation failed')
        this.name = 'ZodError'
      }
    }
    const foreignError = new ForeignZodError()

    expect(validationIssuesOf(foreignError)).toEqual(foreignError.issues)
    expect(foreignError).not.toBeInstanceOf(z.ZodError)

    const foreignSchema: AnySchema = {
      parse(value: unknown) {
        throw foreignError
      },
      safeParse(value: unknown) {
        return { success: false, error: foreignError }
      },
    }
    const contracts = {
      user: {
        get: {
          method: 'GET',
          path: '/user',
          request: z.object({}),
          response: foreignSchema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'ok' }))

    const error = (await client.modules.user.get({}).catch((e) => e)) as RichError
    expect(error).toBeInstanceOf(RichError)
    expect(error.kind).toBe('validation')
    expect(error.errors).toEqual({ id: ['Expected string'] })
  })

  it('an async schema fails instead of leaking a promise', async () => {
    const asyncSchema = standardSchema<{ name: string }, { name: string }>(
      'valibot',
      async (value) => {
        await Promise.resolve()
        return { value: value as { name: string } }
      }
    )
    const contracts = {
      user: {
        create: {
          method: 'POST',
          path: '/users',
          request: asyncSchema,
          response: asyncSchema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()

    const error = await client.modules.user
      .create({ name: 'Ada' })
      .catch((e) => e)
    expect(error).toBeInstanceOf(RichError)
    expect(error.message).toMatch(/validates asynchronously/)
  })
})

describe('jsonSchemaOf()', () => {
  it('prefers Standard JSON Schema and forwards target, io and libraryOptions', () => {
    const calls: Array<{ io: 'input' | 'output'; options: any }> = []
    const converter: Converter = {
      input: (options) => {
        calls.push({ io: 'input', options })
        return { type: 'string', title: 'Input' }
      },
      output: (options) => {
        calls.push({ io: 'output', options })
        return { type: 'string', title: 'Output' }
      },
    }
    const schema = standardSchema<string, string>(
      'valibot',
      (value) => ({ value: String(value) }),
      converter
    )

    expect(jsonSchemaOf(schema, 'draft-2020-12', 'input')).toEqual({
      type: 'string',
      title: 'Input',
    })
    expect(calls[0]).toEqual({
      io: 'input',
      options: { target: 'draft-2020-12' },
    })
    expect(jsonSchemaOf(schema, 'openapi-3.0', 'output')).toEqual({
      type: 'string',
      title: 'Output',
    })
    expect(calls[1]).toEqual({
      io: 'output',
      options: { target: 'openapi-3.0' },
    })

    jsonSchemaOf(schema, 'draft-07', 'input', {
      libraryOptions: { unrepresentable: 'any' },
    })
    expect(calls[2]).toEqual({
      io: 'input',
      options: {
        target: 'draft-07',
        libraryOptions: { unrepresentable: 'any' },
      },
    })
  })

  it('falls back to a direct toJSONSchema() implementation', () => {
    const toJSONSchema = jest.fn(() => ({
      type: 'object',
      properties: { id: { type: 'string' } },
    }))
    const schema: AnySchema = {
      parse: (value: unknown) => value,
      safeParse: (value: unknown) => ({ success: true, data: value }),
      toJSONSchema,
    } as AnySchema

    expect(jsonSchemaOf(schema, 'openapi-3.0', 'input')).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
    })
    expect(toJSONSchema).toHaveBeenCalledWith({
      target: 'openapi-3.0',
      io: 'input',
    })
  })

  it('handles Zod 4 schemas through the shared ladder', () => {
    const json = jsonSchemaOf(
      z.object({ id: z.string(), count: z.number() }),
      'draft-2020-12'
    ) as any
    expect(json.type).toBe('object')
    expect(json.properties.id.type).toBe('string')
    expect(json.properties.count.type).toBe('number')
  })

  it('names the vendor and the escape hatches when introspection is unavailable', () => {
    const noJsonSchema = standardSchema<{ id: string }, { id: string }>(
      'valibot',
      (value) => ({ value: value as { id: string } })
    )
    expect(() => jsonSchemaOf(noJsonSchema)).toThrow(
      /vendor "valibot".*document.*input/s
    )
  })

  it('wraps a converter failure with the vendor and escape hatches', () => {
    const failing = standardSchema<string, string>(
      'arktype',
      (value) => ({ value: String(value) }),
      {
        input: () => {
          throw new Error('unsupported recursion')
        },
        output: () => {
          throw new Error('unsupported recursion')
        },
      }
    )
    expect(() => jsonSchemaOf(failing, 'draft-2020-12', 'input')).toThrow(
      /vendor "arktype".*unsupported recursion.*document.*input/s
    )
  })
})

describe('tester auto-input from Standard JSON Schema', () => {
  const requestSchema = standardSchema<
    {
      path: { id: string }
      query: { page: number }
      body: { name: string; active: boolean }
    },
    {
      path: { id: string }
      query: { page: number }
      body: { name: string; active: boolean }
    }
  >(
    'valibot',
    (value) => ({ value: value as any }),
    {
      input: () => ({
        type: 'object',
        properties: {
          path: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
          query: {
            type: 'object',
            properties: { page: { type: 'number', minimum: 1 } },
            required: ['page'],
          },
          body: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 2 },
              active: { type: 'boolean' },
            },
            required: ['name', 'active'],
          },
        },
        required: ['path', 'query', 'body'],
      }),
      output: () => ({ type: 'object', properties: {} }),
    }
  )

  it('auto-generated input matches a valibot request schema', () => {
    const input = generateInput(requestSchema)
    expect(input).toEqual({
      path: { id: '1' },
      query: { page: 1 },
      body: { name: 'Test Name', active: true },
    })
    expect(() => validate(requestSchema, input)).not.toThrow()
  })

  it('runs the schema phase for a non-zod contract', async () => {
    const contracts = {
      user: {
        create: {
          method: 'POST',
          path: '/users',
          request: requestSchema,
          response: requestSchema,
        },
      },
    } satisfies Contracts
    const client = new ApiClient({ baseUrl: 'https://api.test' }, contracts)
    client.init()

    const report = await createApiTestRunner({
      client,
      contracts,
      options: { mode: 'schema' },
    }).run()

    expect(report.summary).toEqual(
      expect.objectContaining({ total: 1, passed: 1, failed: 0 })
    )
    expect(report.results[0]).toEqual(
      expect.objectContaining({
        endpoint: 'create',
        caseName: 'auto-generated',
        phase: 'schema',
        status: 'passed',
      })
    )
  })
})
