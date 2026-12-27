/** Wording of failed actions on the Messages page. */

import type { ActOutcome, MessagesT } from './types.ts'

/**
 * Localized text of a failed action.
 * @param t - page translate.
 * @param outcome - the failed outcome.
 * @returns the message to show.
 */
export function failureText(t: MessagesT, outcome: Extract<ActOutcome, { ok: false }>): string {
  const reason = outcome.reason
  const detail = typeof reason.params?.['detail'] === 'string' && reason.params['detail'].trim() !== ''
    ? reason.params['detail'].trim()
    : typeof reason.params?.['message'] === 'string' && reason.params['message'].trim() !== ''
      ? reason.params['message'].trim()
      : undefined
  // The Host was reached and failed: say what failed, not that the connection is gone.
  const hostError = outcome.status === 'unavailable' ? reason.params?.['hostError'] : undefined
  if (typeof hostError === 'string') return t('err.hostFailed', { detail: hostError })
  if (outcome.status === 'unavailable' && reason.params?.['resultUnknown'] !== undefined) return t('err.resultUnknown')
  switch (reason.key) {
    case 'chat.refs-invalid':
    case 'session.not-found': return t('referenceUnavailable')
    case 'collab.too-many-agents': {
      const max = reason.params?.['max']
      return t('err.tooManyAgents', { max: typeof max === 'number' || typeof max === 'string' ? String(max) : '' })
    }
    case 'round.superseded': return t('err.roundSuperseded')
    case 'round.nothing-to-continue': return t('err.nothingToContinue')
    case 'group.dm-self': return t('err.dmSelf')
    case 'group.not-a-group': return t('err.notAGroup')
    case 'group.inactive-person': return t('err.inactivePerson')
    case 'group.already-member': return t('err.alreadyMember')
    case 'chat.members-invalid': return detail ?? t('err.membersInvalid')
    case 'chat.delivery-failed': return detail === undefined ? t('err.deliveryFailed') : t('err.deliveryFailedDetail', { detail })
    case 'act.invalid-input': return detail === undefined ? t('theInputIsNotValid') : t('err.invalidInputDetail', { detail })
    default:
      if (detail !== undefined) return detail
  }
  switch (outcome.status) {
    case 'pending': return t('sentToTheInboxFor')
    case 'in-use': return t('itIsStillInUse')
    case 'refused': return t('thisActionWasRefused')
    case 'invalid': return t('theInputIsNotValid')
    case 'forbidden': return t('youDoNotHavePermission')
    case 'unavailable': return t('cannotReachTheWorkspaceTry')
  }
}
