/** Staged managed-provider settings. No credential value is part of profile configuration. */
import type { QQProviderConfig } from '@moonweaveai/cantilune-experimental-messages/capture-types'
/** QQ provider inputs; all network services are bound to loopback by the native owner. */
export const qqFields = ['account', 'web_port', 'api_port', 'request_timeout_ms', 'download_timeout_ms', 'operation_timeout_ms', 'expanded_bytes', 'archive_entries', 'response_bytes', 'retry_interval_ms', 'history_interval_ms', 'history_pages', 'history_rows'] as const
/** Editable provider field names. */
export type QQField = typeof qqFields[number]
/** Local editable provider configuration. */
export type QQDraft = Record<QQField, string> & { enabled: boolean }
/**
 * Read provider configuration without credentials or operational side effects.
 * @param value - accepted profile field.
 * @returns staged provider settings, or undefined when no provider is configured.
 */
export function readQQ(value: unknown): QQDraft | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const config = value as Record<string, unknown>
  const text = (field: QQField) => typeof config[field] === 'number' || typeof config[field] === 'string' ? String(config[field]) : ''
  return { enabled: config.enabled === true, account: text('account'), web_port: text('web_port'), api_port: text('api_port'), request_timeout_ms: text('request_timeout_ms'), download_timeout_ms: text('download_timeout_ms'), operation_timeout_ms: text('operation_timeout_ms'), expanded_bytes: text('expanded_bytes'), archive_entries: text('archive_entries'), response_bytes: text('response_bytes'), retry_interval_ms: text('retry_interval_ms'), history_interval_ms: text('history_interval_ms'), history_pages: text('history_pages'), history_rows: text('history_rows') }
}
/**
 * Suggest editable provider budgets; no account, download, or process is authorized by this operation.
 * @returns a disabled provider draft.
 */
export function newQQ(): QQDraft {
  return { enabled: false, account: '', web_port: '3080', api_port: '3000', request_timeout_ms: '10000', download_timeout_ms: '120000', operation_timeout_ms: '180000', expanded_bytes: '268435456', archive_entries: '2000', response_bytes: '1048576', retry_interval_ms: '2000', history_interval_ms: '30000', history_pages: '5', history_rows: '50' }
}
/**
 * Validate provider settings before a revision-fenced save.
 * @param value - staged provider settings.
 * @param accounts - accepted or staged account grants.
 * @returns invalid input names.
 */
export function invalidQQ(value: QQDraft, accounts: readonly string[]): QQField[] {
  const invalid: QQField[] = []
  if (!/^[0-9]+$/.test(value.account) || !accounts.includes(value.account)) invalid.push('account')
  for (const key of qqFields.filter(field => field !== 'account')) {
    const number = Number(value[key])
    if (!Number.isSafeInteger(number) || number < 1 || number > 4294967295) invalid.push(key)
  }
  for (const key of ['web_port', 'api_port'] as const) {
    if (Number(value[key]) < 1024 || Number(value[key]) > 65535 || value.web_port === value.api_port) invalid.push(key)
  }
  if (Number(value.response_bytes) < 1024 || Number(value.response_bytes) > 1048576) invalid.push('response_bytes')
  if (Number(value.operation_timeout_ms) < Number(value.download_timeout_ms) || Number(value.operation_timeout_ms) > 2147483647) {
    invalid.push('operation_timeout_ms')
  }
  if (Number(value.history_pages) > 1000) invalid.push('history_pages')
  if (Number(value.history_rows) > 100) invalid.push('history_rows')
  return [...new Set(invalid)]
}
/**
 * Convert validated input text to the native provider's explicit numeric settings.
 * @param value - validated settings.
 * @returns credential-free profile configuration.
 */
export function qqValue(value: QQDraft): QQProviderConfig {
  return { enabled: value.enabled, account: value.account,
    web_port: Number(value.web_port), api_port: Number(value.api_port),
    request_timeout_ms: Number(value.request_timeout_ms), download_timeout_ms: Number(value.download_timeout_ms),
    operation_timeout_ms: Number(value.operation_timeout_ms),
    expanded_bytes: Number(value.expanded_bytes), archive_entries: Number(value.archive_entries),
    response_bytes: Number(value.response_bytes), retry_interval_ms: Number(value.retry_interval_ms),
    history_interval_ms: Number(value.history_interval_ms),
    history_pages: Number(value.history_pages), history_rows: Number(value.history_rows),
  }
}
