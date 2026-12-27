import type { ChatViewSlotProps } from '../contract/slots.ts'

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

/** Providers answer with JSON such as `400 {"error":{"message":"…"}}`; the reader gets its sentence and the status. */
function providerSentence(message: string): string {
  const start = message.indexOf('{')
  if (start === -1) return message
  const body = parsed(message.slice(start))
  const error = field(body, 'error')
  const said = [field(error, 'message'), field(body, 'message'), error].find(value => typeof value === 'string' && value.trim() !== '')
  if (typeof said !== 'string') return message
  const status = /^\s*(\d{3})\b/u.exec(message)?.[1]
  return status === undefined ? said : `${said} (${status})`
}

/**
 * Describe a recorded model or Turn failure to the reader.
 * @param message - sanitized provider message.
 * @param code - stable failure code, when recorded.
 * @param t - Chat namespace translator.
 * @returns localized copy for a known code, otherwise the provider's own sentence.
 */
export function failureMessage(message: string, code: unknown, t: ChatViewSlotProps['t']): string {
  if (code === 'ACCOUNT_SIGNED_OUT') return t('message.failure.accountSignedOut')
  if (code === 'INTERRUPTED') return t('message.failure.interrupted')
  if (code === 'ACCOUNT_SIGN_IN_REQUIRED') return t('message.failure.accountSignInRequired')
  if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return t('message.failure.quota')
  return code === 'AUTH' ? t('message.failure.auth') : providerSentence(message)
}
