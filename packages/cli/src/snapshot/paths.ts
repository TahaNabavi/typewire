import type { ResolvedProject } from '../config'

export const DEFAULT_SNAPSHOT_FILE = 'typewire.lock.json'

/**
 * Where a project's snapshot lives.
 *
 * `diff.baseline` wins when configured, which is also what lets a monorepo
 * keep one reviewable lockfile per API surface. An unnamed single project uses
 * the documented default; several projects without baselines get a name-derived
 * default so they never silently overwrite each other.
 */
export function snapshotPathForProject(
  project: ResolvedProject,
  projectCount: number
): string {
  if (project.diff.baseline) return project.diff.baseline
  if (project.implicit || projectCount === 1) return DEFAULT_SNAPSHOT_FILE
  return `typewire.${project.name}.lock.json`
}
