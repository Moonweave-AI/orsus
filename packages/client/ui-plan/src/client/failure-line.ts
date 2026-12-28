/** Localized plan-owned and transport failures without raw diagnostics. */
import type { RemoteFailure } from '@moonweaveai/orsus-typert-protocol'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'

/**
 * Explain a failed plan read in the current locale.
 * @param t - Plan namespace translator.
 * @param failure - Failure reported by the resource provider.
 * @returns localized actionable plan failure copy.
 */
export function planFailureLine(t: TranslateNS<'plan'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'plan/invalid-address': return t('preview.invalidAddress')
    case 'plan/unavailable': return t('preview.historyUnavailable')
    case 'plan/not-found': return t('preview.notFound')
    default: return t('preview.readFailed')
  }
}
