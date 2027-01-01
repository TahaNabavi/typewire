import { resolve } from 'node:path'
import {
  DIFF_FAIL_ON,
  loadTypeWireConfig,
  requireProjectTypeFetch,
  selectProjects,
} from '../config'
import { SnapshotError, UsageError } from '../errors'
import { snapshotPathForProject } from '../snapshot/paths'
import { buildSnapshot, parseSnapshot } from '../snapshot/serialize'
import { resolveBaseline } from './baseline'
import { diffSnapshots, hasFailingFindings } from './engine'
import type { DiffConfig, DiffFailOn } from '../config'
import type { DiffCommandOptions } from '../types'
import type { DiffFinding, DiffSummary } from './engine'

export type DiffProjectResult = {
  project: string
  baseline: string
  failOn: DiffFailOn
  findings: DiffFinding[]
  summary: DiffSummary
  passed: boolean
}

export type DiffCommandResult = {
  version: 1
  projects: DiffProjectResult[]
  summary: DiffSummary
  passed: boolean
}

export async function runDiffCommand(
  options: DiffCommandOptions = {}
): Promise<DiffCommandResult> {
  const cwd = options.cwd ?? process.cwd()

  if (
    options.failOn !== undefined &&
    !DIFF_FAIL_ON.includes(options.failOn as DiffFailOn)
  ) {
    throw new UsageError(
      `Invalid --fail-on value "${options.failOn}". Expected one of ${DIFF_FAIL_ON.join(' | ')}.`
    )
  }

  const config = await loadTypeWireConfig({
    configPath: options.config,
    cwd,
    mode: options.mode,
    command: 'diff',
  })
  const selected = selectProjects(config, options.project)

  if (selected.length > 1 && !options.baseline) {
    const claimed = new Map<string, string>()
    for (const project of selected) {
      const relativePath = snapshotPathForProject(
        project,
        config.projects.length
      )
      const lockPath = resolve(cwd, relativePath)
      const previous = claimed.get(lockPath)
      if (previous) {
        throw new SnapshotError(
          `Projects "${previous}" and "${project.name}" both compare against "${relativePath}".\n` +
            `Set a distinct "diff.baseline" on each project so each surface is checked against its own snapshot.`
        )
      }
      claimed.set(lockPath, project.name)
    }
  }

  const projects: DiffProjectResult[] = []
  for (const project of selected) {
    const section = requireProjectTypeFetch(project, 'diff', config.path)
    const current = buildSnapshot(section.contracts, section.transports ?? [])
    const configuredPath = snapshotPathForProject(
      project,
      config.projects.length
    )
    const baseline = await resolveBaseline({
      cwd,
      override: options.baseline,
      configuredPath,
    })
    const parsed = parseSnapshot(baseline.content, baseline.label)
    const result = diffSnapshots(parsed, current)
    const failOn = resolveFailOn(options.failOn, project.diff)
    const failed = hasFailingFindings(result.findings, failOn)

    projects.push({
      project: project.name,
      baseline: baseline.label,
      failOn,
      findings: result.findings,
      summary: result.summary,
      passed: !failed,
    })
  }

  const summary = projects.reduce<DiffSummary>(
    (totals, project) => ({
      breaking: totals.breaking + project.summary.breaking,
      safe: totals.safe + project.summary.safe,
      total: totals.total + project.summary.total,
    }),
    { breaking: 0, safe: 0, total: 0 }
  )

  return {
    version: 1,
    projects,
    summary,
    passed: projects.every((project) => project.passed),
  }
}

function resolveFailOn(
  flag: string | undefined,
  config: DiffConfig
): DiffFailOn {
  if (flag !== undefined) return flag as DiffFailOn
  return config.failOn ?? 'breaking'
}
