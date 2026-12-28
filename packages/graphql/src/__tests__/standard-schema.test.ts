import type {
  AnySchema,
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from '@tahanabavi/typefetch'
import { DocumentGenerationError, generateDocument } from '../document'

const gen = (input: Parameters<typeof generateDocument>[0]) =>
  generateDocument(input).replace(/\s+/g, ' ').trim()

function standardSchema<Input, Output>(
  vendor: string,
  jsonSchema?: StandardJSONSchemaV1.Converter
): AnySchema {
  return {
    '~standard': {
      version: 1,
      vendor,
      validate(value: unknown) {
        return { value: value as Output }
      },
      ...(jsonSchema ? { jsonSchema } : {}),
    },
  } as AnySchema & { '~standard': StandardSchemaV1.Props<Input, Output> }
}

describe('selection sets from Standard Schema vendors', () => {
  it('generates a selection set from a valibot response schema', () => {
    const request = standardSchema('valibot', {
      input: () => ({
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      }),
      output: () => ({
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      }),
    })
    const response = standardSchema('valibot', {
      input: () => ({
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
        required: ['id', 'name'],
      }),
      output: () => ({
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
        required: ['id', 'name'],
      }),
    })

    expect(
      gen({
        operation: 'query',
        operationName: 'GetUser',
        root: 'user',
        request,
        response,
      })
    ).toBe('query GetUser($id: String!) { user(id: $id) { id name } }')
  })

  it('document generation names the vendor when introspection is unavailable', () => {
    const request = standardSchema('valibot')
    const response = standardSchema('valibot')

    expect(() =>
      gen({
        operation: 'query',
        operationName: 'GetUser',
        root: 'user',
        request,
        response,
      })
    ).toThrow(DocumentGenerationError)
    try {
      gen({
        operation: 'query',
        operationName: 'GetUser',
        root: 'user',
        request,
        response,
      })
    } catch (error) {
      expect((error as Error).message).toMatch(/valibot/)
      expect((error as Error).message).toMatch(/document/)
    }
  })
})
