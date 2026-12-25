/** DevTools Protocol messages as the browser gateways exchange them with an Agent's client and with the browser. */

/** Client request ids stay below this value; gateways number their own requests from it. */
export const CDP_INTERNAL_ID_BASE = 0x4000_0000

/** One DevTools Protocol JSON message. */
export interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
  readonly sessionId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCdpError(value: unknown): value is NonNullable<CdpMessage['error']> {
  return isRecord(value) && typeof value.code === 'number' && typeof value.message === 'string'
}

/**
 * Read `params.targetInfo` of a CDP `Target` event.
 * @param params - event parameters.
 * @returns the target info, or an empty object when absent or not an object.
 */
export function targetInfoOf(params: Record<string, unknown> | undefined): Record<string, unknown> {
  const info = params?.targetInfo
  return isRecord(info) ? info : {}
}

/**
 * Parse and validate one JSON-encoded CDP frame.
 * @param text - Incoming UTF-8 WebSocket text payload.
 * @param client - When `true`, require a client request envelope with an id below the reserved internal range.
 * @returns Validated CDP message, or `undefined` when malformed.
 */
export function parseCdpMessage(text: string, client = false): CdpMessage | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (_malformedJson) {
    return undefined
  }
  if (!isRecord(value)) return undefined
  const { id, method, params, result, error, sessionId } = value
  if (id !== undefined && (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0)) return undefined
  if (method !== undefined && (typeof method !== 'string' || method.length === 0)) return undefined
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0)) return undefined
  if (params !== undefined && !isRecord(params)) return undefined
  if (result !== undefined && !isRecord(result)) return undefined
  if (error !== undefined && !isCdpError(error)) return undefined
  if (client) {
    if (id === undefined || id >= CDP_INTERNAL_ID_BASE || method === undefined || result !== undefined || error !== undefined) {
      return undefined
    }
  } else if ((id === undefined) === (method === undefined)) {
    return undefined
  }
  return {
    ...(id === undefined ? {} : { id }),
    ...(method === undefined ? {} : { method }),
    ...(params === undefined ? {} : { params }),
    ...(result === undefined ? {} : { result }),
    ...(error === undefined ? {} : { error }),
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}
