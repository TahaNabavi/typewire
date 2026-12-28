import {
  ValidationError,
  type AnySchema,
} from '@tahanabavi/typefetch'
import type { EndpointDefZ } from '@tahanabavi/typefetch'
import { ContractValidationException, formatZodIssues } from '../exceptions'
import { validateRequest } from '../validation/request-validator'
import { safeValidate } from '../validation/validate'

function standardSchema<Input, Output>(
  vendor: string,
  check: (value: unknown) => boolean,
  transform: (value: any) => Output = (value) => value as Output
): AnySchema {
  return {
    '~standard': {
      version: 1,
      vendor,
      validate(value: unknown) {
        if (check(value)) return { value: transform(value) }
        return {
          issues: [
            {
              message: `Invalid ${vendor} value`,
              path: [{ key: 'title' }],
            },
          ],
        }
      },
    },
  } as AnySchema
}

const emptyRaw = { params: {}, query: {}, body: undefined, headers: {} }

describe('safeValidate', () => {
  it('runs a Standard Schema and returns the parsed output', () => {
    const schema = standardSchema(
      'valibot',
      (v) => typeof (v as any)?.title === 'string',
      (v) => ({ title: (v as any).title.trim() })
    )
    expect(safeValidate(schema, { title: '  hello  ' })).toEqual({
      success: true,
      data: { title: 'hello' },
    })
  })

  it('returns validation failures without throwing', () => {
    const schema = standardSchema('valibot', () => false)
    const result = safeValidate(schema, {})
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error).toBeInstanceOf(ValidationError)
      expect(result.error).toMatchObject({
        kind: 'validation',
        vendor: 'valibot',
      })
    }
  })

  it('propagates configuration errors instead of treating them as field errors', () => {
    expect(() => safeValidate({} as AnySchema, {})).toThrow(
      /Unsupported schema/
    )

    const asyncSchema: AnySchema = {
      '~standard': {
        version: 1,
        vendor: 'valibot',
        validate: async () => ({ value: {} }),
      },
    } as AnySchema
    expect(() => safeValidate(asyncSchema, {})).toThrow(
      /validates asynchronously/
    )
  })
})

describe('formatZodIssues', () => {
  it('formats Standard Schema issues, including { key } paths and root issues', () => {
    const error = new ValidationError(
      [
        {
          message: 'Too short',
          path: [{ key: 'profile' }, { key: 'name' }],
        },
        { message: 'Root problem' },
      ],
      'valibot'
    )

    expect(formatZodIssues(error, 'body')).toEqual({
      'body.profile.name': ['Too short'],
      body: ['Root problem'],
    })
    expect(formatZodIssues(error)).toEqual({
      'profile.name': ['Too short'],
      _root: ['Root problem'],
    })
  })

  it('accepts a structural ZodError from another zod copy', () => {
    const foreign = {
      name: 'ZodError',
      issues: [{ message: 'Expected string', path: ['id'] }],
    }
    expect(formatZodIssues(foreign, 'query')).toEqual({
      'query.id': ['Expected string'],
    })
  })
})

describe('validateRequest with a non-zod Standard Schema', () => {
  const createNote: EndpointDefZ = {
    method: 'POST',
    path: '/notes',
    request: standardSchema<{ title: string }, { title: string }>(
      'valibot',
      (v) =>
        typeof (v as any)?.title === 'string' &&
        (v as any).title.length >= 2,
      (v) => ({ title: (v as any).title.trim() })
    ),
    response: standardSchema<{ id: string }, { id: string }>(
      'valibot',
      (v) => typeof (v as any)?.id === 'string'
    ),
  }

  it('validates and returns the parsed flat body', () => {
    const parsed = validateRequest(
      createNote,
      { ...emptyRaw, body: { title: '  hi  ' } },
      { coerce: true }
    )
    expect(parsed.isStructured).toBe(false)
    expect(parsed.body).toEqual({ title: 'hi' })
    expect(parsed.input).toEqual({ title: 'hi' })
  })

  it('reports a 400 with the failing path from a non-zod vendor', () => {
    try {
      validateRequest(
        createNote,
        { ...emptyRaw, body: { title: 'x' } },
        { coerce: true }
      )
      throw new Error('expected ContractValidationException')
    } catch (error) {
      expect(error).toBeInstanceOf(ContractValidationException)
      expect((error as ContractValidationException).errors).toEqual({
        'body.title': ['Invalid valibot value'],
      })
    }
  })
})
