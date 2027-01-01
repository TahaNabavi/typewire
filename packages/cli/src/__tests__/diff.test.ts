import { z } from 'zod'
import { buildSnapshot } from '../snapshot'
import { diffSnapshots, hasFailingFindings } from '../diff'
import type { Contracts } from '@tahanabavi/typefetch'

function endpoint(overrides: Record<string, unknown> = {}) {
  return {
    method: 'GET',
    path: '/users/:id',
    request: z.object({ path: z.object({ id: z.string() }) }),
    response: z.object({ id: z.string() }),
    ...overrides,
  }
}

function snapshotOf(
  contracts: Record<string, Record<string, unknown>>
) {
  return buildSnapshot(contracts as unknown as Contracts)
}

function diffOf(
  before: Record<string, Record<string, unknown>>,
  after: Record<string, Record<string, unknown>>
) {
  return diffSnapshots(snapshotOf(before), snapshotOf(after))
}

function kinds(result: ReturnType<typeof diffSnapshots>) {
  return result.findings.map((finding) => `${finding.severity}:${finding.kind}`)
}

function finding(
  result: ReturnType<typeof diffSnapshots>,
  kind: string
) {
  return result.findings.find((item) => item.kind === kind)
}

describe('API surface diff', () => {
  it('classifies removed and added endpoints', () => {
    const result = diffOf(
      {
        user: {
          getUser: endpoint(),
          oldRoute: { ...endpoint(), path: '/old' },
        },
      },
      {
        user: {
          getUser: endpoint(),
          newRoute: { ...endpoint(), path: '/new' },
        },
      }
    )

    expect(finding(result, 'endpoint-removed')).toMatchObject({
      severity: 'breaking',
      endpointId: 'user.oldRoute',
    })
    expect(finding(result, 'endpoint-added')).toMatchObject({
      severity: 'safe',
      endpointId: 'user.newRoute',
    })
  })

  it('treats path, method and transport changes as breaking', () => {
    const result = diffOf(
      { user: { getUser: endpoint() } },
      {
        user: {
          getUser: endpoint({
            method: 'POST',
            path: '/people/:id',
            transport: 'grpc',
          }),
        },
      }
    )

    expect(finding(result, 'endpoint-operation-changed')).toMatchObject({
      severity: 'breaking',
      path: 'operation',
    })
    expect(finding(result, 'endpoint-target-changed')).toMatchObject({
      severity: 'breaking',
      path: 'target',
    })
    expect(finding(result, 'endpoint-transport-changed')).toMatchObject({
      severity: 'breaking',
      path: 'transport',
    })
  })

  it('flags a new required request field but allows an optional one', () => {
    const result = diffOf(
      { user: { updateUser: endpoint({ request: z.object({ path: z.object({ id: z.string() }), body: z.object({ name: z.string() }) }) }) } },
      { user: { updateUser: endpoint({ request: z.object({ path: z.object({ id: z.string() }), body: z.object({ name: z.string(), email: z.string(), nickname: z.string().optional() }) }) }) } }
    )

    expect(finding(result, 'request-required-field-added')).toMatchObject({
      severity: 'breaking',
      path: 'request.body.email',
    })
    expect(finding(result, 'request-optional-field-added')).toMatchObject({
      severity: 'safe',
      path: 'request.body.nickname',
    })
  })

  it('flags a removed request field and a request field becoming required', () => {
    const result = diffOf(
      {
        user: {
          updateUser: endpoint({
            request: z.object({
              path: z.object({ id: z.string() }),
              body: z.object({ name: z.string(), email: z.string().optional() }),
            }),
          }),
        },
      },
      {
        user: {
          updateUser: endpoint({
            request: z.object({
              path: z.object({ id: z.string() }),
              body: z.object({ email: z.string() }),
            }),
          }),
        },
      }
    )

    expect(finding(result, 'request-field-removed')).toMatchObject({
      severity: 'breaking',
      path: 'request.body.name',
    })
    expect(finding(result, 'request-field-made-required')).toMatchObject({
      severity: 'breaking',
      path: 'request.body.email',
    })
  })

  it('allows a request field becoming optional and an enum value being added', () => {
    const result = diffOf(
      {
        user: {
          updateUser: endpoint({
            request: z.object({
              path: z.object({ id: z.string() }),
              body: z.object({
                name: z.string(),
                role: z.enum(['admin', 'member']),
              }),
            }),
          }),
        },
      },
      {
        user: {
          updateUser: endpoint({
            request: z.object({
              path: z.object({ id: z.string() }),
              body: z.object({
                name: z.string().optional(),
                role: z.enum(['admin', 'member', 'guest']),
              }),
            }),
          }),
        },
      }
    )

    expect(finding(result, 'request-field-made-optional')).toMatchObject({
      severity: 'safe',
      path: 'request.body.name',
    })
    expect(finding(result, 'request-enum-value-added')).toMatchObject({
      severity: 'safe',
      path: 'request.body.role',
    })
  })

  it('flags a request enum value being removed', () => {
    const result = diffOf(
      {
        user: {
          updateUser: endpoint({
            request: z.object({ body: z.object({ role: z.enum(['admin', 'member']) }) }),
          }),
        },
      },
      {
        user: {
          updateUser: endpoint({
            request: z.object({ body: z.object({ role: z.enum(['admin']) }) }),
          }),
        },
      }
    )

    expect(finding(result, 'request-enum-value-removed')).toMatchObject({
      severity: 'breaking',
      path: 'request.body.role',
    })
  })

  it('flags a removed response field and allows an added one', () => {
    const result = diffOf(
      { user: { getUser: endpoint({ response: z.object({ id: z.string(), email: z.string() }) }) } },
      { user: { getUser: endpoint({ response: z.object({ id: z.string(), displayName: z.string() }) }) } }
    )

    expect(finding(result, 'response-field-removed')).toMatchObject({
      severity: 'breaking',
      path: 'response.email',
    })
    expect(finding(result, 'response-field-added')).toMatchObject({
      severity: 'safe',
      path: 'response.displayName',
    })
  })

  it('flags a response field becoming optional or nullable for readers', () => {
    const result = diffOf(
      {
        user: {
          getUser: endpoint({
            response: z.object({ id: z.string(), email: z.string(), name: z.string().nullable() }),
          }),
        },
      },
      {
        user: {
          getUser: endpoint({
            response: z.object({ id: z.string(), email: z.string().optional(), name: z.string().nullable() }),
          }),
        },
      }
    )

    expect(finding(result, 'response-field-made-optional')).toMatchObject({
      severity: 'breaking',
      path: 'response.email',
    })

    const nullable = diffOf(
      { user: { getUser: endpoint({ response: z.object({ name: z.string() }) }) } },
      { user: { getUser: endpoint({ response: z.object({ name: z.string().nullable() }) }) } }
    )

    expect(finding(nullable, 'response-type-added')).toMatchObject({
      severity: 'breaking',
      path: 'response.name',
    })
    expect(finding(nullable, 'response-field-made-optional')).toBeUndefined()
  })

  it('treats a response field becoming required as safe', () => {
    const result = diffOf(
      { user: { getUser: endpoint({ response: z.object({ name: z.string().optional() }) }) } },
      { user: { getUser: endpoint({ response: z.object({ name: z.string() }) }) } }
    )

    expect(finding(result, 'response-field-made-required')).toMatchObject({
      severity: 'safe',
      path: 'response.name',
    })
  })

  it('flags a new response enum value as breaking, including inside arrays', () => {
    const result = diffOf(
      {
        user: {
          listUsers: endpoint({
            response: z.object({ items: z.array(z.object({ role: z.enum(['admin', 'member']) })) }),
          }),
        },
      },
      {
        user: {
          listUsers: endpoint({
            response: z.object({ items: z.array(z.object({ role: z.enum(['admin', 'member', 'guest']) })) }),
          }),
        },
      }
    )

    expect(finding(result, 'response-enum-value-added')).toMatchObject({
      severity: 'breaking',
      path: 'response.items[].role',
      message: 'enum value "guest" added',
    })
  })

  it('allows a removed response enum value', () => {
    const result = diffOf(
      { user: { getUser: endpoint({ response: z.object({ role: z.enum(['admin', 'member']) }) }) } },
      { user: { getUser: endpoint({ response: z.object({ role: z.enum(['admin']) }) }) } }
    )

    expect(finding(result, 'response-enum-value-removed')).toMatchObject({
      severity: 'safe',
      path: 'response.role',
    })
  })

  it('classifies error map additions as safe and removals as breaking', () => {
    const result = diffOf(
      {
        user: {
          getUser: endpoint({
            errors: { 404: z.object({ message: z.string() }), 409: z.object({ message: z.string() }) },
          }),
        },
      },
      {
        user: {
          getUser: endpoint({
            errors: { 404: z.object({ message: z.string() }), 429: z.object({ retryAfter: z.number() }) },
          }),
        },
      }
    )

    expect(finding(result, 'error-added')).toMatchObject({
      severity: 'safe',
      path: 'errors.429',
    })
    expect(finding(result, 'error-removed')).toMatchObject({
      severity: 'breaking',
      path: 'errors.409',
    })
  })

  it('classifies response constraints by whether the schema accepts more', () => {
    const result = diffOf(
      { user: { getUser: endpoint({ response: z.object({ name: z.string().min(3).max(10) }) }) } },
      { user: { getUser: endpoint({ response: z.object({ name: z.string().min(3).max(20) }) }) } }
    )

    // Accepting longer strings is a wider response: an older client would reject
    // a new payload, so the loosening is the breaking direction for readers.
    expect(finding(result, 'response-constraint-loosened')).toMatchObject({
      severity: 'breaking',
      path: 'response.name',
    })
  })

  it('classifies request constraints by whether they reject old callers', () => {
    const result = diffOf(
      { user: { getUser: endpoint({ request: z.object({ body: z.object({ name: z.string().min(3) }) }) }) } },
      { user: { getUser: endpoint({ request: z.object({ body: z.object({ name: z.string().min(5) }) }) }) } }
    )

    expect(finding(result, 'request-constraint-tightened')).toMatchObject({
      severity: 'breaking',
      path: 'request.body.name',
    })
  })

  it('fails according to --fail-on', () => {
    const safeOnly = diffOf(
      { user: { getUser: endpoint({ response: z.object({ id: z.string() }) }) } },
      { user: { getUser: endpoint({ response: z.object({ id: z.string(), extra: z.string() }) }) } }
    )
    const breaking = diffOf(
      { user: { getUser: endpoint() } },
      { user: {} }
    )

    expect(hasFailingFindings(safeOnly.findings, 'breaking')).toBe(false)
    expect(hasFailingFindings(safeOnly.findings, 'any')).toBe(true)
    expect(hasFailingFindings(safeOnly.findings, 'none')).toBe(false)
    expect(hasFailingFindings(breaking.findings, 'breaking')).toBe(true)
    expect(kinds(breaking)).toContain('breaking:endpoint-removed')
  })
})
