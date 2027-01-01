import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { loadTypeWireConfig, requireProjectTypeFetch, selectProjects } from '../config'
import { exists } from '../config/fs'
import { SnapshotError, UsageError } from '../errors'
import { buildSnapshot, serializeSnapshot } from './serialize'
import { snapshotPathForProject } from './paths'
import type { SnapshotCommandOptions } from '../types'

export type SnapshotFileResult = {
  project: string
  path: string
  endpoints: number
  changed: boolean
  written: boolean
}

export type SnapshotCommandResult = {
  version: 1
  dryRun: boolean
  snapshots: SnapshotFileResult[]
}

export async function runSnapshotCommand(
  options: SnapshotCommandOptions = {}
): Promise<SnapshotCommandResult> {
  const cwd = options.cwd ?? process.cwd()
  const config = await loadTypeWireConfig({
    configPath: options.config,
    cwd,
    mode: options.mode,
    command: 'snapshot',
  })
  const selected = selectProjects(config, options.project)

  if (options.output && selected.length > 1) {
    throw new UsageError(
      `snapshot --output can only write one project, but ${selected.length} ` +
        `are selected (${selected.map((p) => p.name).join(', ')}).\n` +
        `Pass --project <name>, or set a distinct "diff.baseline" per project.`
    )
  }

  // Plan and validate every target before touching disk. A collision or a
  // schema that cannot be serialised must not leave half the lockfiles written.
  const planned = selected.map((project) => {
    const section = requireProjectTypeFetch(project, 'snapshot', config.path)
    const snapshot = buildSnapshot(section.contracts, section.transports ?? [])
    const relativePath =
      options.output ??
      snapshotPathForProject(project, config.projects.length)
    return {
      project,
      snapshot,
      content: serializeSnapshot(snapshot),
      relativePath,
      fullPath: resolve(cwd, relativePath),
    }
  })

  const claimed = new Map<string, string>()
  for (const item of planned) {
    const previous = claimed.get(item.fullPath)
    if (previous) {
      throw new SnapshotError(
        `Projects "${previous}" and "${item.project.name}" both write their snapshot to "${item.relativePath}".\n` +
          `Set a distinct "diff.baseline" on each project so one surface cannot overwrite another.`
      )
    }
    claimed.set(item.fullPath, item.project.name)
  }

  const snapshots: SnapshotFileResult[] = []
  for (const item of planned) {
    const existing = (await exists(item.fullPath))
      ? await readFile(item.fullPath, 'utf8')
      : undefined
    const changed = existing !== item.content
    let written = false

    if (changed && !options.dryRun) {
      await mkdir(dirname(item.fullPath), { recursive: true })
      await writeFile(item.fullPath, item.content, 'utf8')
      written = true
    }

    snapshots.push({
      project: item.project.name,
      path: item.relativePath,
      endpoints: Object.keys(item.snapshot.endpoints).length,
      changed,
      written,
    })
  }

  return {
    version: 1,
    dryRun: Boolean(options.dryRun),
    snapshots,
  }
}
