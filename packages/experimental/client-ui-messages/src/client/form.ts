/** Staged message configuration and one atomic, revision-fenced save payload. */
import { readSources, invalidSource, sourceValue, type SourceDraft, type SourceValue } from './source-form.ts'
import { readQQ, invalidQQ, qqValue, type QQDraft } from './qq-form.ts'
export const fields = ['runtimeEnabled', 'home', 'accountIds', 'conversationIds', 'executable', 'sha256', 'timeoutMs', 'maxInflight', 'stopTimeoutMs', 'supervisorCheckMs', 'supervisorRetryMs'] as const
/** Names of controls owned by the message settings page. */
export type Field = typeof fields[number]
/** Editable fields for preparing a paused local QQ bridge. */
export const preparationFields = ['source', 'output', 'timeoutMs', 'stopTimeoutMs'] as const
/** One host preparation field. */
export type PreparationField = typeof preparationFields[number]
type PreparationDraft = Record<PreparationField, string>

/**
 * Validates absolute macOS paths and bounded preparation times.
 * @param preparation - staged source paths and timeouts.
 * @returns the invalid fields.
 */
export function invalidPreparation(preparation: PreparationDraft): PreparationField[] {
  const invalid: PreparationField[] = []
  for (const field of ['source', 'output'] as const) {
    if (!preparation[field].startsWith('/') || preparation[field].split('/').includes('..')) invalid.push(field)
  }
  for (const field of ['timeoutMs', 'stopTimeoutMs'] as const) {
    const value = Number(preparation[field])
    if (!Number.isSafeInteger(value) || value <= 0 || value > (field === 'stopTimeoutMs' ? 60000 : 2147483647)) invalid.push(field)
  }
  return invalid
}
/** User-visible draft text, independent of accepted Host configuration. */
/** Accepted local bridge values with a staged capture switch. */
export interface BridgeDraft {
  canPrepare: boolean
  preparation: PreparationDraft
  preparationPython: string
  preparationEdited?: boolean
  preparedLaunch?: Record<string, string | number>

  enabled: boolean
  account: string
  socket: string
  intervalMs: number
  requestTimeoutMs: number
  responseBytes: number
  historyPages: number
}
export type Draft = Record<Field, string> & { bridge?: BridgeDraft | undefined; sources: readonly SourceDraft[]; qq: QQDraft | undefined }

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Formats accepted Host values without creating operational defaults.
 * @param value - current Host configuration, or undefined before it is served.
 * @returns the corresponding editable fields.
 */
export function readDraft(value: unknown): Draft {
  const config = record(value)
  const native = record(config.native)
  const supervision = record(config.supervision)
  const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v) : ''
  const ids = (v: unknown) => Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string').join(', ') : ''
  const bridge = record(config.qqBridge)
  const preparation = record(bridge.preparation)
  return {
    bridge: typeof bridge.enabled === 'boolean' && typeof bridge.account === 'string' && typeof bridge.socket === 'string'
      && typeof bridge.intervalMs === 'number' && typeof bridge.requestTimeoutMs === 'number'
      && typeof bridge.responseBytes === 'number' && typeof bridge.historyPages === 'number'
      ? { preparationPython: text(preparation.python), preparation: { source: text(preparation.source), output: text(preparation.output),
        timeoutMs: text(preparation.timeoutMs), stopTimeoutMs: text(preparation.stopTimeoutMs) }, canPrepare: typeof bridge.preparation === 'object' && bridge.preparation !== null, enabled: bridge.enabled, account: bridge.account, socket: bridge.socket, intervalMs: bridge.intervalMs,
      requestTimeoutMs: bridge.requestTimeoutMs, responseBytes: bridge.responseBytes, historyPages: bridge.historyPages } : undefined,
    qq: readQQ(config.qqProvider),
    sources: readSources(config.wechatSources),
    supervisorCheckMs: text(supervision.checkIntervalMs), supervisorRetryMs: text(supervision.retryIntervalMs),
    runtimeEnabled: config.runtimeEnabled === true ? 'true' : 'false', home: text(config.home), accountIds: ids(config.accountIds), conversationIds: ids(config.conversationIds),
    executable: text(native.executable), sha256: text(native.sha256), timeoutMs: text(native.timeoutMs),
    maxInflight: text(native.maxInflight), stopTimeoutMs: text(native.stopTimeoutMs),
  }
}

/**
 * Validates one draft before it is sent for authoritative Host validation.
 * @param draft - current field text.
 * @param bundledNative - whether the Host verified the packaged executables.
 * @returns the fields that cannot be saved.
 */
export function invalidFields(draft: Draft, bundledNative = false): readonly (Field | 'sources' | 'qq' | 'qqPreparation')[] {
  const invalid: (Field | 'sources' | 'qq' | 'qqPreparation')[] = []
  if (draft.runtimeEnabled !== 'true' && draft.runtimeEnabled !== 'false') invalid.push('runtimeEnabled')
  const absolute = /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/
  if (!absolute.test(draft.home.trim())) invalid.push('home')
  const bundledService = bundledNative && draft.executable.trim() === '' && draft.sha256.trim() === ''
  if (!bundledService && !absolute.test(draft.executable.trim())) invalid.push('executable')
  if (!bundledService && !/^[a-f0-9]{64}$/.test(draft.sha256.trim())) invalid.push('sha256')
  for (const key of ['timeoutMs', 'maxInflight', 'stopTimeoutMs', 'supervisorCheckMs', 'supervisorRetryMs'] as const) {
    const number = Number(draft[key])
    if (!Number.isSafeInteger(number) || number <= 0 || (key !== 'maxInflight' && number > 2147483647)) invalid.push(key)
  }
  const accounts = draft.accountIds.split(',').map(id => id.trim()).filter(Boolean)
  if (draft.bridge?.preparationEdited && invalidPreparation(draft.bridge.preparation).length > 0) invalid.push('qqPreparation')
  if (draft.qq !== undefined && invalidQQ(draft.qq, accounts).length > 0) invalid.push('qq')
  if (draft.sources.length > 16 || draft.sources.some(source => invalidSource(source, draft.sources, accounts, bundledNative).length > 0)) invalid.push('sources')
  return invalid
}

/**
 * Builds the complete configuration edits submitted by one Save gesture.
 * @param draft - a valid staged draft.
 * @param bundledNative - whether the Host verified the packaged executables.
 * @returns field replacements, preserving unrelated Host configuration.
 */
export function edits(draft: Draft, bundledNative = false): { op: 'set'; path: string[]; value: boolean | string | string[] | SourceValue[] | Record<string, string | number | boolean> }[] {
  if (invalidFields(draft, bundledNative).length) throw new Error('invalid_message_settings')
  const ids = (text: string) => [...new Set(text.split(',').map(s => s.trim()).filter(Boolean))]
  const preparation = draft.bridge?.preparationEdited ? draft.bridge.preparation : undefined
  return [
    ...preparation === undefined ? [] : [{ op: 'set' as const, path: ['qqBridge', 'preparation'], value: {
      ...(draft.bridge?.preparationPython ? { python: draft.bridge.preparationPython } : {}),
      ...preparation, timeoutMs: Number(preparation.timeoutMs), stopTimeoutMs: Number(preparation.stopTimeoutMs),
    } }],
    ...draft.bridge === undefined ? [] : [{ op: 'set' as const, path: ['qqBridge', 'enabled'], value: draft.bridge.enabled }],
    ...draft.bridge?.preparedLaunch === undefined ? [] : [{ op: 'set' as const, path: ['qqBridge', 'launch'], value: draft.bridge.preparedLaunch }],
    ...draft.qq === undefined ? [] : [{ op: 'set' as const, path: ['qqProvider'], value: { ...qqValue(draft.qq) } }],
    { op: 'set', path: ['supervision'], value: { checkIntervalMs: Number(draft.supervisorCheckMs), retryIntervalMs: Number(draft.supervisorRetryMs) } },
    { op: 'set', path: ['wechatSources'], value: draft.sources.map(sourceValue) },
    { op: 'set', path: ['runtimeEnabled'], value: draft.runtimeEnabled === 'true' },
    { op: 'set', path: ['home'], value: draft.home.trim() },
    { op: 'set', path: ['accountIds'], value: ids(draft.accountIds) },
    { op: 'set', path: ['conversationIds'], value: ids(draft.conversationIds) },
    { op: 'set', path: ['native'], value: { executable: draft.executable.trim(), sha256: draft.sha256.trim(), timeoutMs: Number(draft.timeoutMs), maxInflight: Number(draft.maxInflight), stopTimeoutMs: Number(draft.stopTimeoutMs) } },
  ]
}
