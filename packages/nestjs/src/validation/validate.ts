import {
  validate,
  validationIssuesOf,
  type AnySchema,
} from '@tahanabavi/typefetch'

export type SafeValidationResult<T = unknown> =
  | { success: true; data: T }
  | { success: false; error: unknown }

/**
 * Run a schema through typefetch's sync `validate()` without throwing on
 * validation failure. Unsupported or async schemas are configuration errors,
 * not field errors, so those still propagate.
 */
export function safeValidate<T = unknown>(
  schema: AnySchema,
  value: unknown
): SafeValidationResult<T> {
  try {
    return { success: true, data: validate<T>(schema, value) }
  } catch (error) {
    if (validationIssuesOf(error)) return { success: false, error }
    throw error
  }
}
