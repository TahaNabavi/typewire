import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { exists } from '../config/fs'
import { SnapshotError } from '../errors'

const execFileAsync = promisify(execFile)

export type ResolvedBaseline = {
  /** Human-readable source shown in the report and JSON output. */
  label: string
  content: string
}

export type BaselineOptions = {
  cwd: string
  /**
   * `--baseline`. Either a snapshot file path or a git ref holding the
   * configured lockfile path.
   */
  override?: string
  /** The project's configured/default lockfile path, relative to `cwd`. */
  configuredPath: string
}

/**
 * Load a baseline from a file, or from the same lockfile path at a git ref.
 *
 * `typewire diff --baseline origin/main` is the review workflow: compare the
 * working tree's contracts against the snapshot committed on the base branch
 * without checking it out.
 */
export async function resolveBaseline(
  options: BaselineOptions
): Promise<ResolvedBaseline> {
  const { cwd, override, configuredPath } = options

  if (override) {
    const candidate = resolve(cwd, override)
    if (await exists(candidate)) {
      return {
        label: override,
        content: await readBaselineFile(candidate, override),
      }
    }

    if (looksLikePath(override)) {
      throw new SnapshotError(
        `Baseline snapshot not found at ${candidate}.\n` +
          `Run "typewire snapshot" first, or pass --baseline <path|git-ref>.`
      )
    }

    return readFromGit(cwd, override, configuredPath)
  }

  const file = resolve(cwd, configuredPath)
  if (!(await exists(file))) {
    throw new SnapshotError(
      `No baseline snapshot at ${file}.\n` +
        `Create one with "typewire snapshot", or compare against a file or git ref with --baseline <path|git-ref>.`
    )
  }

  return {
    label: configuredPath,
    content: await readBaselineFile(file, configuredPath),
  }
}

async function readBaselineFile(
  absolutePath: string,
  label: string
): Promise<string> {
  try {
    return await readFile(absolutePath, 'utf8')
  } catch (error) {
    throw new SnapshotError(
      `Could not read baseline snapshot ${label}: ${detailOf(error)}`
    )
  }
}

function looksLikePath(value: string): boolean {
  return (
    /\.json$/i.test(value) ||
    value.startsWith('.') ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(value)
  )
}

async function readFromGit(
  cwd: string,
  ref: string,
  configuredPath: string
): Promise<ResolvedBaseline> {
  let repoRoot: string
  try {
    const result = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
    })
    repoRoot = result.stdout.trim()
  } catch (error) {
    throw new SnapshotError(
      `--baseline "${ref}" is neither an existing file nor a readable git ref.\n` +
        `Pass a path to a snapshot file, or run inside a git repository with a valid ref.\n` +
        detailOf(error)
    )
  }

  const lockFile = resolve(cwd, configuredPath)
  const repoRelative = relative(repoRoot, lockFile).replace(/\\/g, '/')
  if (
    !repoRelative ||
    repoRelative.startsWith('../') ||
    repoRelative === '..' ||
    isAbsolute(repoRelative)
  ) {
    throw new SnapshotError(
      `The lockfile ${lockFile} is outside the git repository at ${repoRoot}, ` +
        `so --baseline "${ref}" cannot read it.`
    )
  }

  try {
    const result = await execFileAsync(
      'git',
      ['show', `${ref}:${repoRelative}`],
      { cwd: repoRoot, maxBuffer: 32 * 1024 * 1024 }
    )
    return {
      label: `${ref}:${repoRelative}`,
      content: result.stdout,
    }
  } catch (error) {
    throw new SnapshotError(
      `Could not read ${repoRelative} from git ref "${ref}".\n` +
        `Make sure the ref exists and contains that lockfile, or pass a path to a snapshot file.\n` +
        detailOf(error)
    )
  }
}

function detailOf(error: unknown): string {
  const stderr =
    typeof (error as { stderr?: unknown })?.stderr === 'string'
      ? (error as { stderr: string }).stderr.trim()
      : ''
  if (stderr) return stderr
  return error instanceof Error ? error.message : String(error)
}
