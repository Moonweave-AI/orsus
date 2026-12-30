import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { ChatKey } from '../locale.ts'

/** Failure codes a reader gets one localized sentence for. */
const SENTENCES: Readonly<Record<string, ChatKey>> = {
  ACCOUNT_SIGNED_OUT: 'message.failure.accountSignedOut',
  INTERRUPTED: 'message.failure.interrupted',
  ACCOUNT_SIGN_IN_REQUIRED: 'message.failure.accountSignInRequired',
  QUOTA: 'message.failure.quota',
  ACCOUNT_QUOTA: 'message.failure.quota',
  AUTH: 'message.failure.auth',
  MISSING_CREDENTIAL: 'message.failure.credential',
  INVALID_CREDENTIAL: 'message.failure.credential',
  UNKNOWN_MODEL: 'message.failure.model',
  NO_ADAPTER: 'message.failure.model',
  CONTEXT_WINDOW_EXCEEDED: 'message.failure.tooLong',
  TRANSPORT: 'message.failure.network',
  TIMEOUT: 'message.failure.network',
  STREAM_CLOSED: 'message.failure.network',
  LLM_STREAM_IDLE_TIMEOUT: 'message.failure.network',
  RATE_LIMIT: 'message.failure.busy',
  SERVER: 'message.failure.server',
  EMPTY_RESPONSE: 'message.failure.server',
  MALFORMED_RESPONSE: 'message.failure.server',
}

/** Codes whose failure a person settles on the model settings page. */
const SETTINGS_CODES: ReadonlySet<string> = new Set([
  'AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'QUOTA', 'UNKNOWN_MODEL', 'NO_ADAPTER',
])

/**
 * Tell whether the model settings page is where a failure is settled.
 * @param code - stable failure code, when recorded.
 * @returns true for key, balance, and model-route failures.
 */
export function needsModelSettings(code: unknown): boolean {
  return typeof code === 'string' && SETTINGS_CODES.has(code)
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Most failure messages are plain words; those stay as they are.
    return undefined
  }
}

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined

/**
 * Providers answer with JSON such as `400 {"error":{"message":"…"}}`; the reader gets its sentence and the status.
 * @param message - sanitized provider message.
 * @returns the provider's sentence, or the message itself when it is not such an answer.
 */
export function providerSentence(message: string): string {
  const start = message.indexOf('{')
  if (start === -1) return message
  const body = parsed(message.slice(start))
  const error = field(body, 'error')
  const said = [field(error, 'message'), field(body, 'message'), error].find(value => typeof value === 'string' && value.trim() !== '')
  if (typeof said !== 'string') return message
  const status = /^\s*(\d{3})\b/u.exec(message)?.[1]
  return status === undefined ? said : `${said} (${status})`
}

/** The first line of a message that starts with a whole sentence and continues with technical detail on further lines. */
function leadingSentence(message: string): string {
  const [first = '', ...detail] = message.split('\n')
  return detail.length > 0 && /[.!?。！？]$/u.test(first.trim()) ? first.trim() : message
}

/**
 * Describe a recorded model or Turn failure to the reader.
 * @param message - sanitized provider message.
 * @param code - stable failure code, when recorded.
 * @param t - Chat namespace translator.
 * @returns localized copy for a known code, otherwise the recorded sentence without its technical detail.
 */
export function failureMessage(message: string, code: unknown, t: ChatViewSlotProps['t']): string {
  const key = typeof code === 'string' && Object.hasOwn(SENTENCES, code) ? SENTENCES[code] : undefined
  return key === undefined ? leadingSentence(providerSentence(message)) : t(key)
}
