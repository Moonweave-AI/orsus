/** Localized failure rendering for portable template operations. */
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { NS } from './locales.ts'

type Translate = TranslateNS<typeof NS>

/**
 * Translate a failed template Remote operation.
 * @param failure - reported Host refusal.
 * @param t - template namespace translator.
 * @returns a short description with a corrective action where available.
 */
export function templateFailure(failure: RemoteFailure, t: Translate): string {
  if (failure.code !== 'org-team-templates/refused') return t('error.action')
  return failure.details.reason === 'unsupported'
    ? t('error.unsupported', { fields: failure.details.fields?.join(', ') ?? '' })
    : t(`error.${failure.details.reason}`)
}
