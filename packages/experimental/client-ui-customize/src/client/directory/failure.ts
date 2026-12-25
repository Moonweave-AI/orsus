/** Words for a refused or failed command of the Apps pages, and the field of the connect dialog it concerns. */

import type { CustomizeT } from '../locales.ts'
import type { AppsFailure } from './source.ts'
import type { DirectoryKey } from './locales.ts'

const REASONS: Readonly<Record<string, DirectoryKey>> = {
  'signed-out': 'fail.signed-out',
  'forbidden': 'fail.forbidden',
  'not-found': 'fail.not-found',
  'rate-limited': 'fail.rate-limited',
  'unreachable': 'fail.unreachable',
  'server-error': 'fail.server-error',
  'rejected': 'fail.rejected',
  'bad-answer': 'fail.bad-answer',
  'paid-refused': 'fail.paid-refused',
  'not-allowed': 'fail.not-allowed',
  'unknown': 'fail.unknown',
  'invalid-input': 'fail.invalid-input',
  'cancelled': 'fail.cancelled',
  'expired': 'fail.expired',
  'transport': 'fail.transport',
}

/** A reason as `integrations/<reason>` spells it, without the code prefix some Hosts keep. */
function normalize(reason: string): string {
  return reason.toLowerCase().replace(/^integration_/, '').replace(/_/g, '-')
}

/**
 * Say what happened and what to do.
 * @param t - translator.
 * @param failure - reason and Host message.
 * @returns the sentence; the Host's safe message when the reason is not known here.
 */
export function failureText(t: CustomizeT, failure: Pick<AppsFailure, 'reason' | 'message'>): string {
  const key = REASONS[normalize(failure.reason)]
  if (key === 'fail.invalid-input' && failure.message !== '') return failure.message
  if (key !== undefined) return t(key)
  return failure.message === '' ? t('fail.generic') : failure.message
}

/**
 * The field a failed sign-in concerns.
 * @param failure - reason and Host message.
 * @returns the server address, the sign-in value, or neither.
 */
export function failureField(failure: Pick<AppsFailure, 'reason' | 'message'>): 'address' | 'secret' | 'general' {
  const reason = normalize(failure.reason)
  if (reason === 'signed-out' || reason === 'forbidden') return 'secret'
  if (reason === 'unreachable' || reason === 'not-found' || reason === 'bad-answer') return 'address'
  return reason === 'invalid-input' && /address|url/i.test(failure.message) ? 'address' : 'general'
}
