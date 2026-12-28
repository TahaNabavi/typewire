import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common'
import {
  normalizeIssuePath,
  validationIssuesOf,
  type StandardSchemaV1,
} from '@tahanabavi/typefetch'

/**
 * Flatten validation issues into `{ "part.field.path": ["message", ...] }`.
 *
 * The shape intentionally matches the `errors` field the typefetch client's
 * `RichError` picks up from error response bodies, so backend validation
 * failures surface on the frontend as first-class `RichError.errors`. Accepts
 * a `ValidationError` or a structural ZodError; issue paths may use either
 * plain keys or `{ key }` segments.
 */
export function formatZodIssues(
  error: unknown,
  prefix?: string
): Record<string, string[]> {
  const errors: Record<string, string[]> = {}
  const issues = issuesOf(error)

  for (const issue of issues) {
    const segments = [
      ...(prefix ? [prefix] : []),
      ...normalizeIssuePath(issue.path).map((p) => String(p)),
    ]
    const key = segments.length > 0 ? segments.join('.') : '_root'
    ;(errors[key] ??= []).push(issue.message)
  }

  return errors
}

function issuesOf(error: unknown): ReadonlyArray<StandardSchemaV1.Issue> {
  const issues = validationIssuesOf(error)
  if (issues) return issues
  const candidate = (error as { issues?: unknown } | null)?.issues
  return Array.isArray(candidate) ? candidate : []
}

/**
 * 400 thrown when the incoming request does not satisfy the contract's
 * `request` schema. Body shape:
 *
 * ```json
 * {
 *   "statusCode": 400,
 *   "message": "Request validation failed",
 *   "code": "VALIDATION_ERROR",
 *   "errors": { "body.name": ["Too small: expected string to have >=2 characters"] }
 * }
 * ```
 */
export class ContractValidationException extends BadRequestException {
  constructor(public readonly errors: Record<string, string[]>) {
    super({
      statusCode: 400,
      message: 'Request validation failed',
      code: 'VALIDATION_ERROR',
      errors,
    })
  }
}

/**
 * 500 thrown when the handler's return value violates the contract's
 * `response` schema — the backend drifted from the contract. Issues are
 * only included in the body when `exposeResponseErrors` is enabled;
 * they are always available on the exception instance for logging.
 */
export class ContractResponseViolationException extends InternalServerErrorException {
  constructor(
    public readonly errors: Record<string, string[]>,
    expose = false
  ) {
    super({
      statusCode: 500,
      message: 'Response contract violation',
      code: 'RESPONSE_CONTRACT_VIOLATION',
      ...(expose ? { errors } : {}),
    })
  }
}
