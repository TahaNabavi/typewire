import type { Contracts, RequestOptions } from '@tahanabavi/typefetch'
import type {
  ApiTestMode,
  ApiTestReportFormat,
  ApiTestRunnerOptions,
} from '@tahanabavi/typefetch'

export type TypeFetchCliCommand =
  | 'test'
  | 'list'
  | 'init'
  | 'snapshot'
  | 'diff'
  | 'release-doc'
  | 'help'
  | 'version'

export type ParsedCliArgs = {
  command: TypeFetchCliCommand
  flags: Record<string, string | boolean | string[]>
  positionals: string[]
  raw: string[]
}

export type TypeFetchClientLike = {
  init?: () => void
  modules: Record<
    string,
    Record<string, (input: any, options?: RequestOptions) => Promise<any>>
  >
}

export type TypeFetchCreateClientOptions = {
  baseUrl?: string
  token?: string
}

export type TypeFetchReportConfig = {
  /** Path base or full file path. Examples: ./typefetch-report/report or ./typefetch-report/report.md */
  output?: string
  formats?: ApiTestReportFormat[]
}

export type TypeFetchCliTestConfig<C extends Contracts = Contracts> = {
  contracts: C

  /** Use client for simple projects. */
  client?: TypeFetchClientLike

  /** Prefer createClient when you want CLI flags like --base-url and --token to work. */
  createClient?: (
    options: TypeFetchCreateClientOptions
  ) => TypeFetchClientLike | Promise<TypeFetchClientLike>

  options?: ApiTestRunnerOptions
  context?: Record<string, unknown>
  report?: TypeFetchReportConfig
}

export type CliResolvedOptions = {
  mode?: ApiTestMode
  baseUrl?: string
  token?: string
  timeout?: number
  includeTags?: string[]
  excludeTags?: string[]
  includeDestructive?: boolean
  stopOnFail?: boolean
  output?: string
  formats?: ApiTestReportFormat[]
  config?: string
}

export type InitCommandOptions = {
  force?: boolean
  /** Point at contracts that already exist instead of generating an example. */
  contractsPath?: string
  output?: string
}

export type ReleaseDocCommandOptions = {
  force?: boolean
  version?: string
  outputDir?: string
  title?: string
}

export type SnapshotCommandOptions = {
  config?: string
  mode?: string
  project?: string[]
  output?: string
  dryRun?: boolean
  cwd?: string
}

export type DiffCommandOptions = {
  config?: string
  mode?: string
  project?: string[]
  baseline?: string
  failOn?: 'none' | 'breaking' | 'any'
  cwd?: string
}
