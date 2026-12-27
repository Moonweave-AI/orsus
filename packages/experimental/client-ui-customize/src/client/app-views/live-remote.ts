/**
 * Remote answer normalization, failure classification, pagination input stepping, and row-patch merging for
 * `LiveViews`.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/live-remote
 */

import type { ReadView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { extractObjectRows, isJsonObject } from './fields.ts'
import type { AppViewsT } from './locales.ts'

/** Direct Host return or browser Typert `RemoteResult` envelope. */
export type RemoteAnswer<T> = T | RemoteResult<T>

/** Subset of `IntegrationsRemote` consumed by `LiveViews`, accepting direct promises or `RemoteResult` answers. */
export interface LiveViewsRemote {
  /**
   * Execute a read operation for the active tab.
   * @param request - connection id, operation id, and operation input.
   * @param signal - aborts the request on tab switch or unmount.
   * @returns the read result or `RemoteResult` envelope.
   */
  readonly read: (
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue },
    signal: AbortSignal,
  ) => Promise<RemoteAnswer<ReadView>>
  /**
   * Compute the exact preview text and approval digest for a row action.
   * @param request - connection id, operation id, and templated row input.
   * @param signal - aborts the request on tab switch, cancel, or unmount.
   * @returns exact preview text and digest.
   */
  readonly prepare?: (
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue },
    signal: AbortSignal,
  ) => Promise<RemoteAnswer<{ readonly preview: string; readonly digest: string }>>
  /**
   * Run an approved row action with the digest from `prepare`.
   * @param request - connection id, operation id, input, and confirmed digest.
   * @param signal - aborts the request on tab switch or unmount.
   * @returns the mutation result or `RemoteResult` envelope.
   */
  readonly run?: (
    request: { readonly id: string; readonly operation: string; readonly input: JsonValue; readonly digest: string },
    signal: AbortSignal,
  ) => Promise<RemoteAnswer<ReadView>>
}

/** Normalized failure extracted from a rejected call or `RemoteResult` error envelope. */
export interface ParsedFailure {
  /** Normalized reason code (`signed-out`, `not-allowed`, `unreachable`, etc.). */
  readonly reason: string
  /** Safe Host message, when present. */
  readonly message: string
  /** True when the request may already have taken effect (`unknown` outcome). */
  readonly uncertain: boolean
}

/** Settled outcome returned by {@link callRemote}. */
export type Unwrapped<T> = { readonly ok: true; readonly value: T } | ({ readonly ok: false } & ParsedFailure)

function parseErrorObject(err: unknown): ParsedFailure {
  if (typeof err === 'object' && err !== null) {
    const rec = err as {
      readonly code?: unknown
      readonly message?: unknown
      readonly problem?: unknown
      readonly uncertain?: unknown
      readonly details?: { readonly problem?: unknown; readonly uncertain?: unknown } | undefined
    }
    const rawCode = typeof rec.problem === 'string'
      ? rec.problem
      : typeof rec.details?.problem === 'string'
        ? rec.details.problem
        : typeof rec.code === 'string'
          ? rec.code
          : ''
    const reason = rawCode.toLowerCase().replace(/^integrations\//, '').replace(/^integration_/, '').replace(/_/g, '-')
    const message = typeof rec.message === 'string' ? rec.message : ''
    const uncertain = rec.uncertain === true || rec.details?.uncertain === true
    return { reason, message, uncertain }
  }
  return { reason: 'transport', message: typeof err === 'string' ? err : '', uncertain: false }
}

function isRemoteResultEnvelope<T>(raw: RemoteAnswer<T>): raw is RemoteResult<T> {
  if (typeof raw !== 'object' || raw === null || !('ok' in raw)) return false
  const candidate = raw as { readonly ok?: unknown; readonly value?: unknown; readonly error?: unknown }
  if (candidate.ok === true) return 'value' in candidate
  if (candidate.ok === false) return 'error' in candidate || !('data' in candidate)
  return false
}

/**
 * Invoke a `LiveViewsRemote` method and normalize direct promises, `RemoteResult` envelopes, and thrown errors.
 * @param work - thunk invoking the Remote method.
 * @returns settled success value or structured failure.
 */
export async function callRemote<T>(work: () => Promise<RemoteAnswer<T>>): Promise<Unwrapped<T>> {
  try {
    const raw = await work()
    if (isRemoteResultEnvelope(raw)) {
      if (raw.ok) return { ok: true, value: raw.value }
      return { ok: false, ...parseErrorObject(raw.error) }
    }
    return { ok: true, value: raw }
  } catch (error: unknown) {
    return { ok: false, ...parseErrorObject(error) }
  }
}

/**
 * Map a {@link ParsedFailure} to localized, actionable user copy.
 * @param failure - normalized failure reason and flags.
 * @param appName - display name of the connected app.
 * @param action - true when reporting a row mutation rather than a view read.
 * @param t - translator.
 * @returns localized failure sentence.
 */
export function describeFailure(failure: ParsedFailure, appName: string, action: boolean, t: AppViewsT): string {
  if (failure.uncertain) return t('live.unknownOutcome', { app: appName })
  if (typeof navigator !== 'undefined' && !navigator.onLine) return t('live.offline')
  switch (failure.reason) {
    case 'signed-out':
    case 'unauthenticated':
      return t('live.signedOut')
    case 'forbidden':
    case 'not-allowed':
      return t('live.noPermission')
    case 'unreachable':
    case 'transport':
      return t('live.unreachable')
    case 'rate-limited':
      return t('live.rateLimited')
    case 'paid-refused':
      return t('live.paidRefused')
    case 'not-found':
      return t('live.notFound', { app: appName })
    case 'invalid-input':
      // The Host names the field to correct, which no general sentence can.
      if (failure.message.trim() !== '') return failure.message
      return t(action ? 'live.actionFailed' : 'live.failed')
    default:
      // Other Host messages are English only.
      return t(action ? 'live.actionFailed' : 'live.failed')
  }
}

/**
 * Test whether a read answer holds zero items for `view`.
 * @param data - read result payload.
 * @param view - optional `ResultView` for the operation.
 * @returns true when the view should show its localized empty sentence.
 */
export function isEmptyPayload(data: JsonValue, view: ResultView | undefined): boolean {
  if (data === null) return true
  if (typeof data === 'string') return data.trim() === ''
  if (Array.isArray(data)) return data.length === 0
  if (view !== undefined && 'rows' in view) {
    const extracted = extractObjectRows(data, view.rows)
    if (extracted.status === 'ok') return extracted.rows.length === 0
  }
  if (isJsonObject(data)) {
    const extracted = extractObjectRows(data)
    if (extracted.status === 'ok') return extracted.rows.length === 0
    return Object.keys(data).length === 0
  }
  return false
}

/**
 * Advance `page` or `limit` on inputs that declare them; leave strict inputs untouched.
 * @param input - base operation input.
 * @param step - 1-based `"Show more"` increment.
 * @returns next input payload.
 */
export function nextPagedInput(input: JsonValue, step: number): JsonValue {
  if (!isJsonObject(input)) return input
  if (typeof input['page'] === 'number' && Number.isFinite(input['page'])) {
    return { ...input, page: input['page'] + step }
  }
  if (typeof input['limit'] === 'number' && Number.isFinite(input['limit'])) {
    return { ...input, limit: input['limit'] * (step + 1) }
  }
  return input
}

/**
 * Patch one mutated row in place with the object returned by `remote.run`, or replace the list when `run` returned an
 * array.
 * @param currentData - current `ReadView.data` on screen.
 * @param rowIndex - zero-based index of the mutated row.
 * @param patchData - `ReadView.data` returned by `remote.run`.
 * @param view - active `ResultView`, when present.
 * @returns updated `JsonValue` payload.
 */
export function mergeRowData(currentData: JsonValue, rowIndex: number, patchData: JsonValue, view: ResultView | undefined): JsonValue {
  if (Array.isArray(patchData)) return patchData
  if (!isJsonObject(patchData)) return currentData
  if (Array.isArray(currentData)) {
    return currentData.map((item, idx) => (idx === rowIndex && isJsonObject(item) ? { ...item, ...patchData } : item))
  }
  const rowsField = view !== undefined && 'rows' in view ? view.rows : undefined
  if (rowsField !== undefined && isJsonObject(currentData) && !rowsField.includes('.')) {
    const existing = currentData[rowsField]
    if (Array.isArray(existing)) {
      return {
        ...currentData,
        [rowsField]: existing.map((item, idx) => (idx === rowIndex && isJsonObject(item) ? { ...item, ...patchData } : item)),
      }
    }
  }
  return currentData
}

/**
 * Whether `nextPagedInput` can ask for further rows of an operation.
 * @param input - base operation input.
 * @returns true when the input declares `page` or `limit`.
 */
export function canPage(input: JsonValue): boolean {
  return nextPagedInput(input, 1) !== input
}

/**
 * Merge the answer to `"Show more"` with the payload on screen. A further `page` follows the rows shown; a higher `limit`
 * repeats them and replaces the payload.
 * @param previous - previously displayed data.
 * @param incoming - newly fetched data.
 * @param input - base operation input, which decides between the two.
 * @param rowsField - field of the payload that holds the rows, absent when the payload is the list itself.
 * @returns combined payload.
 */
export function appendMoreData(previous: JsonValue, incoming: JsonValue, input: JsonValue, rowsField: string | undefined): JsonValue {
  if (!isJsonObject(input) || typeof input['page'] !== 'number') return incoming
  if (Array.isArray(previous) && Array.isArray(incoming)) return [...previous, ...incoming]
  if (rowsField === undefined || !isJsonObject(previous) || !isJsonObject(incoming)) return incoming
  const [shown, added] = [previous[rowsField], incoming[rowsField]]
  return Array.isArray(shown) && Array.isArray(added) ? { ...incoming, [rowsField]: [...shown, ...added] } : incoming
}
