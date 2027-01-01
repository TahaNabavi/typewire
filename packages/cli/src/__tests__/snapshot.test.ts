import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { SnapshotError, UsageError } from '../errors'
import { parseCliArgs } from '../parse-args'
import { runCli } from '../run-cli'
import { runDiffCommand } from '../diff'
import { buildSnapshot, parseSnapshot, runSnapshotCommand, serializeSnapshot } from '../snapshot'
import { newContracts, oldContracts } from './fixtures/snapshot-contracts'

const execFileAsync = promisify(execFile)

const fixture = (name: string) =>
  resolve(__dirname, 'fixtures', name)

const snapshotConfig = fixture('snapshot.config.ts')
const multiConfig = fixture('multi.config.ts')
const collisionConfig = fixture('multi-collision.config.ts')
const safeOnlyConfig = fixture('safe-only.config.ts')

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'typewire-snapshot-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, { cwd })
  return result.stdout.trim()
}

describe('snapshot and diff args', () => {
  it('parses snapshot flags', () => {
    const parsed = parseCliArgs([
      'snapshot',
      '--dry-run',
      '--json',
      '--project',
      'admin',
      '--output',
      'api.lock.json',
      '-c',
      './typewire.config.ts',
    ])

    expect(parsed.command).toBe('snapshot')
    expect(parsed.flags).toMatchObject({
      dryRun: true,
      json: true,
      project: 'admin',
      output: 'api.lock.json',
      config: './typewire.config.ts',
    })
  })

  it('parses diff flags and the -j alias', () => {
    const parsed = parseCliArgs([
      'diff',
      '--baseline',
      'origin/main',
      '--fail-on',
      'any',
      '--reporter',
      'github',
      '-j',
    ])

    expect(parsed.command).toBe('diff')
    expect(parsed.flags).toMatchObject({
      baseline: 'origin/main',
      failOn: 'any',
      reporter: 'github',
      json: true,
    })
  })
})

describe('snapshot command', () => {
  it('writes a canonical, committed lockfile and is stable on rerun', async () => {
    const first = await runSnapshotCommand({
      config: snapshotConfig,
      mode: 'old',
      cwd: root,
    })

    expect(first).toEqual({
      version: 1,
      dryRun: false,
      snapshots: [
        {
          project: 'default',
          path: 'typewire.lock.json',
          endpoints: 2,
          changed: true,
          written: true,
        },
      ],
    })

    const content = await readFile(join(root, 'typewire.lock.json'), 'utf8')
    const document = JSON.parse(content)
    expect(document.version).toBe(1)
    expect(Object.keys(document.endpoints)).toEqual(['user.deleteUser', 'user.getUser'])
    expect(document.endpoints['user.getUser']).toMatchObject({
      transport: 'http',
      protocol: 'HTTP',
      operation: 'GET',
      target: '/users/:id',
    })
    expect(document.endpoints['user.deleteUser'].auth).toBe(true)
    expect(content).not.toContain('$schema')
    expect(content.endsWith('\n')).toBe(true)

    const second = await runSnapshotCommand({
      config: snapshotConfig,
      mode: 'old',
      cwd: root,
    })
    expect(second.snapshots[0]).toMatchObject({ changed: false, written: false })
    await expect(readFile(join(root, 'typewire.lock.json'), 'utf8')).resolves.toBe(content)
  })

  it('writes nested custom output paths only when changed', async () => {
    const result = await runSnapshotCommand({
      config: snapshotConfig,
      mode: 'new',
      cwd: root,
      output: 'snapshots/api.lock.json',
    })

    expect(result.snapshots[0]).toMatchObject({
      path: 'snapshots/api.lock.json',
      changed: true,
      written: true,
    })
    const content = await readFile(join(root, 'snapshots', 'api.lock.json'), 'utf8')
    expect(Object.keys(JSON.parse(content).endpoints)).toContain('user.listUsers')
  })

  it('--dry-run reports would-write without creating a file', async () => {
    const result = await runSnapshotCommand({
      config: snapshotConfig,
      mode: 'new',
      cwd: root,
      dryRun: true,
    })

    expect(result.dryRun).toBe(true)
    expect(result.snapshots[0]).toMatchObject({ changed: true, written: false })
    await expect(readFile(join(root, 'typewire.lock.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('refuses a single --output when several projects are selected', async () => {
    const error = await runSnapshotCommand({
      config: multiConfig,
      cwd: root,
      output: 'api.lock.json',
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(UsageError)
    expect((error as UsageError).exitCode).toBe(2)
    expect((error as Error).message).toMatch(/--output can only write one project/)
  })

  it('writes one lockfile per project by default in a monorepo', async () => {
    const result = await runSnapshotCommand({ config: multiConfig, cwd: root })

    expect(result.snapshots.map((entry) => [entry.project, entry.path])).toEqual([
      ['admin', 'admin.lock.json'],
      ['dashboard', 'dashboard.lock.json'],
      ['landing', 'typewire.landing.lock.json'],
    ])
    await expect(readFile(join(root, 'admin.lock.json'), 'utf8')).resolves.toContain('user.getUser')
    await expect(readFile(join(root, 'dashboard.lock.json'), 'utf8')).resolves.toContain('user.listUsers')
    await expect(readFile(join(root, 'typewire.landing.lock.json'), 'utf8')).resolves.toContain('user.getUser')
  })

  it('keeps the derived multi-project path when selecting one project', async () => {
    const result = await runSnapshotCommand({
      config: multiConfig,
      cwd: root,
      project: ['landing'],
    })

    expect(result.snapshots).toEqual([
      {
        project: 'landing',
        path: 'typewire.landing.lock.json',
        endpoints: 2,
        changed: true,
        written: true,
      },
    ])
  })

  it('rejects two projects configured to overwrite the same lockfile', async () => {
    const error = await runSnapshotCommand({ config: collisionConfig, cwd: root }).catch(
      (e: unknown) => e
    )

    expect(error).toBeInstanceOf(SnapshotError)
    expect((error as SnapshotError).exitCode).toBe(2)
    expect((error as Error).message).toMatch(/both write their snapshot to "shared\.lock\.json"/)
  })
})

describe('diff command', () => {
  async function seedOldSnapshot(path = 'typewire.lock.json') {
    const content = serializeSnapshot(buildSnapshot(oldContracts))
    await writeFile(join(root, path), content, 'utf8')
  }

  it('classifies changes between the current config and the committed lockfile', async () => {
    await seedOldSnapshot()
    const result = await runDiffCommand({
      config: snapshotConfig,
      mode: 'new',
      cwd: root,
    })

    expect(result.version).toBe(1)
    expect(result.passed).toBe(false)
    expect(result.projects).toHaveLength(1)
    expect(result.projects[0]?.baseline).toBe('typewire.lock.json')
    expect(result.projects[0]?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'breaking',
          kind: 'endpoint-removed',
          endpointId: 'user.deleteUser',
        }),
        expect.objectContaining({
          severity: 'breaking',
          kind: 'response-field-removed',
          endpointId: 'user.getUser',
          path: 'response.email',
        }),
        expect.objectContaining({
          severity: 'breaking',
          kind: 'response-enum-value-added',
          endpointId: 'user.getUser',
          path: 'response.role',
        }),
        expect.objectContaining({
          severity: 'safe',
          kind: 'error-added',
          endpointId: 'user.getUser',
          path: 'errors.429',
        }),
        expect.objectContaining({
          severity: 'safe',
          kind: 'endpoint-added',
          endpointId: 'user.listUsers',
        }),
      ])
    )
    expect(result.summary.breaking).toBeGreaterThan(0)
    expect(result.summary.total).toBe(result.projects[0]?.findings.length)
  })

  it('passes when the lockfile matches the current contracts', async () => {
    await runSnapshotCommand({ config: snapshotConfig, mode: 'old', cwd: root })
    const result = await runDiffCommand({
      config: snapshotConfig,
      mode: 'old',
      cwd: root,
    })

    expect(result.passed).toBe(true)
    expect(result.summary).toEqual({ breaking: 0, safe: 0, total: 0 })
  })

  // Three config loads via jiti; cold CI runners can exceed the 5s default.
  it('honours --fail-on for safe-only changes', async () => {
    // Baseline only carries the endpoint under test, so the added response
    // field is the single difference.
    const onlyGetUser = {
      user: {
        getUser: oldContracts.user!.getUser,
      },
    }
    await writeFile(
      join(root, 'typewire.lock.json'),
      serializeSnapshot(buildSnapshot(onlyGetUser as never)),
      'utf8'
    )

    const docs = await runDiffCommand({
      config: safeOnlyConfig,
      cwd: root,
      failOn: 'breaking',
    })
    expect(docs.passed).toBe(true)
    expect(docs.projects[0]?.findings).toEqual([
      expect.objectContaining({ severity: 'safe', kind: 'response-field-added' }),
    ])

    const any = await runDiffCommand({
      config: safeOnlyConfig,
      cwd: root,
      failOn: 'any',
    })
    expect(any.passed).toBe(false)
    expect(any.projects[0]?.failOn).toBe('any')

    const none = await runDiffCommand({
      config: safeOnlyConfig,
      cwd: root,
      failOn: 'none',
    })
    expect(none.passed).toBe(true)
  }, 20_000)

  it('rejects an invalid --fail-on before reading config or baseline', async () => {
    const error = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
      failOn: 'always' as never,
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(UsageError)
    expect((error as Error).message).toMatch(/Expected one of none \| breaking \| any/)
  })

  it('compares against an explicit baseline file', async () => {
    await writeFile(
      join(root, 'baseline.json'),
      serializeSnapshot(buildSnapshot(newContracts)),
      'utf8'
    )

    const result = await runDiffCommand({
      config: snapshotConfig,
      mode: 'new',
      cwd: root,
      baseline: 'baseline.json',
    })

    expect(result.passed).toBe(true)
    expect(result.projects[0]?.baseline).toBe('baseline.json')
  })

  it('treats missing, malformed and future-version baselines as exit code 2', async () => {
    const missing = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
    }).catch((e: unknown) => e)
    expect(missing).toBeInstanceOf(SnapshotError)
    expect((missing as SnapshotError).exitCode).toBe(2)
    expect((missing as Error).message).toMatch(/No baseline snapshot[\s\S]*typewire snapshot/)

    await writeFile(join(root, 'broken.json'), '{', 'utf8')
    const malformed = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
      baseline: 'broken.json',
    }).catch((e: unknown) => e)
    expect(malformed).toBeInstanceOf(SnapshotError)
    expect((malformed as Error).message).toMatch(/not valid JSON/)

    await writeFile(join(root, 'future.json'), JSON.stringify({ version: 99, endpoints: {} }), 'utf8')
    const future = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
      baseline: 'future.json',
    }).catch((e: unknown) => e)
    expect(future).toBeInstanceOf(SnapshotError)
    expect((future as Error).message).toMatch(/uses version 99[\s\S]*Upgrade/)
  })

  it('reads a baseline from a git ref', async () => {
    await git(root, ['init', '-q'])
    await git(root, ['config', 'user.email', 'test@example.com'])
    await git(root, ['config', 'user.name', 'Test'])
    await seedOldSnapshot()
    await git(root, ['add', 'typewire.lock.json'])
    await git(root, ['commit', '-q', '-m', 'lockfile'])

    // Working tree now has a new lockfile; baseline HEAD still holds the old one.
    await runSnapshotCommand({ config: snapshotConfig, mode: 'new', cwd: root })

    const result = await runDiffCommand({
      config: snapshotConfig,
      mode: 'new',
      cwd: root,
      baseline: 'HEAD',
    })

    expect(result.projects[0]?.baseline).toBe('HEAD:typewire.lock.json')
    expect(result.passed).toBe(false)
    expect(result.projects[0]?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'endpoint-removed', endpointId: 'user.deleteUser' }),
      ])
    )
  })

  it('reports a clear exit-2 error when a git ref cannot be read', async () => {
    const notGit = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
      baseline: 'origin/main',
    }).catch((e: unknown) => e)
    expect(notGit).toBeInstanceOf(SnapshotError)
    expect((notGit as Error).message).toMatch(/neither an existing file nor a readable git ref/)

    await git(root, ['init', '-q'])
    await git(root, ['config', 'user.email', 'test@example.com'])
    await git(root, ['config', 'user.name', 'Test'])
    await seedOldSnapshot()
    await git(root, ['add', 'typewire.lock.json'])
    await git(root, ['commit', '-q', '-m', 'lockfile'])

    const missingRef = await runDiffCommand({
      config: snapshotConfig,
      cwd: root,
      baseline: 'does-not-exist',
    }).catch((e: unknown) => e)
    expect(missingRef).toBeInstanceOf(SnapshotError)
    expect((missingRef as Error).message).toMatch(/Could not read typewire\.lock\.json from git ref/)
  })

  it('checks every project and fails the command if any project fails', async () => {
    await runSnapshotCommand({ config: multiConfig, cwd: root })

    const clean = await runDiffCommand({ config: multiConfig, cwd: root })
    expect(clean.passed).toBe(true)
    expect(clean.projects.map((p) => p.project)).toEqual(['admin', 'dashboard', 'landing'])
    expect(clean.projects.map((p) => p.failOn)).toEqual(['breaking', 'any', 'breaking'])

    // Make admin's baseline describe the newer contracts while admin's config
    // still declares the old ones: only admin should fail.
    await writeFile(
      join(root, 'admin.lock.json'),
      serializeSnapshot(buildSnapshot(newContracts)),
      'utf8'
    )

    const failed = await runDiffCommand({ config: multiConfig, cwd: root })
    expect(failed.passed).toBe(false)
    expect(failed.projects.find((p) => p.project === 'admin')?.passed).toBe(false)
    expect(failed.projects.find((p) => p.project === 'dashboard')?.passed).toBe(true)
    expect(failed.projects.find((p) => p.project === 'landing')?.passed).toBe(true)
  })

  it('rejects colliding implicit baseline paths in a multi-project diff', async () => {
    const error = await runDiffCommand({ config: collisionConfig, cwd: root }).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(SnapshotError)
    expect((error as Error).message).toMatch(/both compare against "shared\.lock\.json"/)
  })
})

describe('runCli wiring', () => {
  let cwd: string
  let output: string[]
  let logSpy: jest.SpyInstance

  beforeEach(() => {
    cwd = process.cwd()
    process.chdir(root)
    output = []
    logSpy = jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    logSpy.mockRestore()
    process.chdir(cwd)
    process.exitCode = undefined
  })

  it('prints a stable JSON document for snapshot --json', async () => {
    await runCli([
      'node',
      'typewire',
      'snapshot',
      '--config',
      snapshotConfig,
      '--mode',
      'old',
      '--json',
    ])

    const json = JSON.parse(output.join('\n'))
    expect(json).toEqual({
      version: 1,
      dryRun: false,
      snapshots: [
        {
          project: 'default',
          path: 'typewire.lock.json',
          endpoints: 2,
          changed: true,
          written: true,
        },
      ],
    })
  })

  it('prints JSON for diff and sets exit code 1 when findings fail', async () => {
    await runCli([
      'node',
      'typewire',
      'snapshot',
      '--config',
      snapshotConfig,
      '--mode',
      'old',
      '--json',
    ])
    output = []

    await runCli([
      'node',
      'typewire',
      'diff',
      '--config',
      snapshotConfig,
      '--mode',
      'new',
      '--json',
    ])

    expect(process.exitCode).toBe(1)
    const json = JSON.parse(output.join('\n'))
    expect(json.version).toBe(1)
    expect(json.passed).toBe(false)
    expect(json.projects[0].findings.length).toBeGreaterThan(0)
  })

  it('prints GitHub annotations with --reporter github', async () => {
    await runCli([
      'node',
      'typewire',
      'snapshot',
      '--config',
      snapshotConfig,
      '--mode',
      'old',
    ])
    output = []

    await runCli([
      'node',
      'typewire',
      'diff',
      '--config',
      snapshotConfig,
      '--mode',
      'new',
      '--reporter',
      'github',
    ])

    expect(process.exitCode).toBe(1)
    const text = output.join('\n')
    expect(text).toMatch(/^::error title=TypeWire breaking change \(user\.deleteUser\)::endpoint removed/m)
    expect(text).toMatch(/^::notice title=TypeWire safe change \(user\.listUsers\)::endpoint added/m)
  })

  it('rejects an unknown diff reporter with exit 2', async () => {
    const error = await runCli([
      'node',
      'typewire',
      'diff',
      '--config',
      snapshotConfig,
      '--reporter',
      'junit',
    ]).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(UsageError)
    expect((error as UsageError).exitCode).toBe(2)
  })
})

describe('snapshot serialization', () => {
  it('keeps key order and schema shape deterministic regardless of contract declaration order', () => {
    const schema = z.object({ a: z.string(), b: z.string() })
    const endpoint = {
      method: 'GET',
      path: '/a',
      request: z.object({ query: schema }),
      response: schema,
    }
    const a = buildSnapshot({
      zeta: { route: { ...endpoint, path: '/z' } },
      alpha: { route: endpoint },
    } as never)
    const b = buildSnapshot({
      alpha: { route: endpoint },
      zeta: { route: { ...endpoint, path: '/z' } },
    } as never)

    expect(Object.keys(a.endpoints)).toEqual(['alpha.route', 'zeta.route'])
    expect(serializeSnapshot(a)).toBe(serializeSnapshot(b))
    // z.object({ a, b }) and the same shape with properties declared in the
    // other order must produce the same bytes.
    const reordered = z.object({ b: z.string(), a: z.string() })
    const c = buildSnapshot({
      user: {
        route: {
          ...endpoint,
          response: reordered,
        },
      },
    } as never)
    const d = buildSnapshot({
      user: {
        route: {
          ...endpoint,
          response: schema,
        },
      },
    } as never)
    expect(serializeSnapshot(c)).toBe(serializeSnapshot(d))
    expect(c.endpoints['user.route']?.response).toMatchObject({
      type: 'object',
      required: ['a', 'b'],
    })
    const response = c.endpoints['user.route']?.response as {
      properties?: Record<string, unknown>
      required?: string[]
    }
    expect(Object.keys(response.properties ?? {})).toEqual(['a', 'b'])
    expect(response.required).toEqual(['a', 'b'])
  })

  it('rejects malformed baseline documents and reports unsupported schemas', () => {
    expect(() => parseSnapshot('[]', 'baseline.json')).toThrow(/not a TypeWire snapshot object/)
    expect(() => parseSnapshot('{"version":1}', 'baseline.json')).toThrow(/has no "endpoints"/)
    expect(() =>
      parseSnapshot(
        JSON.stringify({
          version: 1,
          endpoints: { 'user.getUser': { transport: 'http' } },
        }),
        'baseline.json'
      )
    ).toThrow(/missing string "protocol"/)

    const bad = {
      user: {
        getUser: {
          method: 'GET',
          path: '/users/:id',
          request: {
            toJSONSchema: () => {
              throw new Error('boom')
            },
          },
          response: { safeParse: () => ({ success: true, data: {} }) },
        },
      },
    }
    expect(() => buildSnapshot(bad as never)).toThrow(/Cannot snapshot user\.getUser request/)
  })
})
