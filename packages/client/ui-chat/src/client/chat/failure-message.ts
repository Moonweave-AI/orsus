import type { ChatViewSlotProps } from '../contract/slots.ts'

/**
 * Describe a recorded model or Turn failure to the reader.
 * @param message - sanitized provider message.
 * @param code - stable failure code, when recorded.
 * @param t - Chat namespace translator.
 * @returns localized copy for a known code, otherwise the recorded message.
 */
export function failureMessage(message: string, code: unknown, t: ChatViewSlotProps['t']): string {
  if (code === 'ACCOUNT_SIGNED_OUT') return t('message.failure.accountSignedOut')
  if (code === 'INTERRUPTED') return t('message.failure.interrupted')
  if (code === 'ACCOUNT_SIGN_IN_REQUIRED') return t('message.failure.accountSignInRequired')
  if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return t('message.failure.quota')
  return code === 'AUTH' ? t('message.failure.auth') : message
}
