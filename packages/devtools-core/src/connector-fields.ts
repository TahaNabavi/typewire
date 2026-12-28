import type { ConnectorOptions } from './types'

/**
 * Fields every event a connector records carries when the caller configured a
 * tab id or extra tags. Returned as a spreadable object so callers that omit
 * the options keep the exact previous event shape (no `tab: undefined`).
 */
export function connectorFields(options: ConnectorOptions): {
  tab?: string
  tags?: string[]
} {
  const fields: { tab?: string; tags?: string[] } = {}
  if (options.tab !== undefined) fields.tab = options.tab
  if (options.tags !== undefined && options.tags.length > 0) {
    fields.tags = [...options.tags]
  }
  return fields
}
