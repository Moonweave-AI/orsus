/**
 * Pure slice parsing and state projection for the `connector_call` conversation card.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/connector-model
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { isJsonObject } from './fields.ts'
import type { AppViewsT } from './locales.ts'

/** Structural view of one `tool.call.toolview` block across `preparing`, `start`, and `result` phases. */
export interface ConnectorToolBlockLike {
  /** Stable tool call identifier. */
  readonly callId: string
  /** In-flight phase when not yet settled. */
  readonly phase?: 'preparing' | 'start' | undefined
  /** Raw JSON argument text on an unsettled call. */
  readonly argsRaw?: string | undefined
  /** True while waiting on a member's approval decision. */
  readonly awaitingApproval?: boolean | undefined
  /** Discriminant present on settled `ToolResultNode` records. */
  readonly kind?: string | undefined
  /** Paired call head on a settled `ToolResultNode`. */
  readonly call?: { readonly name: string; readonly argsRaw: string } | null | undefined
  /** Result content blocks on a settled `ToolResultNode`. */
  readonly content?: readonly { readonly type: string; readonly text?: string | undefined }[] | undefined
  /** True when the tool execution threw or was denied. */
  readonly isError?: boolean | undefined
  /** True when held for approval on a settled snapshot. */
  readonly heldForApproval?: boolean | undefined
  /** Persisted `presentationMeta` (`{ app, operation, connection }`). */
  readonly meta?: unknown
  /** Structured failure metadata on a settled error result. */
  readonly error?: {
    readonly name?: string | undefined
    readonly code?: string | undefined
    readonly message?: string | undefined
    readonly uncertain?: boolean | undefined
  } | undefined
}

/** Visual lifecycle state of one `connector_call` row. */
export type CardState = 'preparing' | 'running' | 'waiting' | 'ok' | 'unknown' | 'error' | 'stopped'

/** Extracted call and result facts for one `connector_call` block. */
export interface ParsedConnectorSlice {
  /** App id from `meta` or result payload. */
  readonly appId: string
  /** Operation id from `meta`, arguments, or result payload. */
  readonly operationId: string
  /** Connection id from `meta`, arguments, or result payload. */
  readonly connectionId: string
  /** Operation input JSON object. */
  readonly input: JsonValue
  /** True when call arguments carried an explicit `input` value. */
  readonly hasInput: boolean
  /** Settled `data` payload from the operation result. */
  readonly resultData: JsonValue | undefined
  /** True when a settled result carried `data`. */
  readonly hasResultData: boolean
  /** Flattened error message for `error` state. */
  readonly errorText: string
  /** Computed card lifecycle state. */
  readonly state: CardState
}

function parseJsonSafe(raw: string | undefined): JsonValue | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    return JSON.parse(raw) as JsonValue
  } catch {
    return undefined
  }
}

function flattenBlockText(block: ConnectorToolBlockLike): string {
  const parts: string[] = []
  for (const item of block.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  if (parts.length === 0 && block.error !== undefined) {
    const label = [block.error.name, block.error.code, block.error.message].filter(Boolean).join(': ')
    if (label !== '') parts.push(label)
  }
  return parts.join('\n')
}

function isUnknownOutcome(block: ConnectorToolBlockLike, resultObj: Record<string, JsonValue> | undefined, rawText: string): boolean {
  if (block.error?.uncertain === true || block.error?.code === 'INTEGRATION_UNKNOWN') return true
  if (typeof block.meta === 'object' && block.meta !== null) {
    const meta = block.meta as { readonly status?: unknown; readonly receipt?: { readonly status?: unknown } | undefined }
    if (meta.status === 'unknown' || meta.receipt?.status === 'unknown') return true
  }
  if (resultObj !== undefined) {
    if (resultObj['status'] === 'unknown') return true
    const receipt = resultObj['receipt']
    if (isJsonObject(receipt) && receipt['status'] === 'unknown') return true
  }
  // The text of a successful call is the app's data and may hold any words.
  return block.isError === true && /It is not known whether|no answer arrived/i.test(rawText)
}

/**
 * Derive app, operation, connection, input, output data, and lifecycle state from one `connector_call` block.
 * @param phase - slot phase (`preparing`, `start`, or `result`).
 * @param block - tool call or result node.
 * @returns parsed slice ready for presentation.
 */
export function parseConnectorSlice(phase: 'preparing' | 'start' | 'result', block: ConnectorToolBlockLike): ParsedConnectorSlice {
  const settled = phase === 'result' || 'kind' in block
  const argsRaw = settled ? block.call?.argsRaw : block.argsRaw
  const argsVal = parseJsonSafe(argsRaw)
  const argsObj = isJsonObject(argsVal) ? argsVal : undefined
  const metaObj = typeof block.meta === 'object' && block.meta !== null ? block.meta as Record<string, unknown> : undefined
  const flatText = settled ? flattenBlockText(block) : ''
  const parsedResult = settled && block.isError !== true ? parseJsonSafe(flatText) : undefined
  const resultObj = isJsonObject(parsedResult) ? parsedResult : undefined

  const appId = (typeof metaObj?.['app'] === 'string' && metaObj['app'] !== '' ? metaObj['app'] : undefined)
    ?? (typeof resultObj?.['app'] === 'string' && resultObj['app'] !== '' ? resultObj['app'] : '')
  const operationId = (typeof metaObj?.['operation'] === 'string' && metaObj['operation'] !== '' ? metaObj['operation'] : undefined)
    ?? (typeof argsObj?.['operation'] === 'string' ? argsObj['operation'] : undefined)
    ?? (typeof resultObj?.['operation'] === 'string' ? resultObj['operation'] : '')
  const connectionId = (typeof metaObj?.['connection'] === 'string' && metaObj['connection'] !== '' ? metaObj['connection'] : undefined)
    ?? (typeof argsObj?.['connection'] === 'string' ? argsObj['connection'] : undefined)
    ?? (typeof resultObj?.['connection'] === 'string' ? resultObj['connection'] : '')

  const hasInput = argsObj !== undefined && Object.hasOwn(argsObj, 'input') && argsObj['input'] !== undefined
  const input: JsonValue = hasInput ? (argsObj['input'] ?? {}) : {}
  const hasResultData = resultObj !== undefined && Object.hasOwn(resultObj, 'data')
  const resultData: JsonValue | undefined = hasResultData
    ? resultObj['data']
    : (parsedResult !== undefined && resultObj === undefined ? parsedResult : undefined)

  let state: CardState
  if (phase === 'preparing') state = 'preparing'
  else if (!settled) state = block.awaitingApproval === true ? 'waiting' : 'running'
  else if (block.heldForApproval === true) state = 'waiting'
  else if (block.error?.code === 'interrupted') state = 'stopped'
  else if (isUnknownOutcome(block, resultObj, flatText)) state = 'unknown'
  else if (block.isError === true) state = 'error'
  else state = 'ok'

  return {
    appId,
    operationId,
    connectionId,
    input,
    hasInput,
    resultData,
    hasResultData: resultData !== undefined,
    errorText: block.isError === true ? flatText : '',
    state,
  }
}

/**
 * Turn an operation identifier like `pulls.list` into readable words when the app catalog is not loaded.
 * @param operationId - raw operation id.
 * @returns space-separated words.
 */
export function humanizeOperation(operationId: string): string {
  const trimmed = operationId.trim()
  return trimmed === '' ? '' : trimmed.replace(/[._-]+/g, ' ')
}

/**
 * Resolve the localized label and dot tone for a {@link CardState}.
 * @param state - lifecycle state of the call.
 * @param t - translator.
 * @returns localized status words and dot tone.
 */
export function stateCopy(state: CardState, t: AppViewsT): {
  readonly text: string
  readonly tone: 'good' | 'warning' | 'bad' | 'active' | 'neutral'
} {
  switch (state) {
    case 'preparing':
    case 'running':
      return { text: t('tool.running'), tone: 'active' }
    case 'waiting':
      return { text: t('tool.waiting'), tone: 'warning' }
    case 'ok':
      return { text: t('tool.done'), tone: 'good' }
    case 'unknown':
      return { text: t('tool.unknownState'), tone: 'warning' }
    case 'error':
      return { text: t('tool.failed'), tone: 'bad' }
    case 'stopped':
      return { text: t('tool.stopped'), tone: 'neutral' }
  }
}
