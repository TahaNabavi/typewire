export { diffSnapshots, hasFailingFindings } from './engine'
export type {
  DiffFinding,
  DiffSeverity,
  DiffSummary,
  SnapshotDiff,
} from './engine'
export { resolveBaseline } from './baseline'
export type { BaselineOptions, ResolvedBaseline } from './baseline'
export { runDiffCommand } from './command'
export type { DiffCommandResult, DiffProjectResult } from './command'
