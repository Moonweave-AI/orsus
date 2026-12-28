/** Wording of failed actions on the Messages page. */

import type { ActOutcome, MessagesT } from './types.ts'

/** Normalized failure category derived from untrusted raw Host or provider error strings. */
export type ClassifiedErrorKind =
  | 'too-long'
  | 'credential'
  | 'quota'
  | 'model'
  | 'network'
  | 'busy'

const CONTEXT_LENGTH_RE =
  /maximum context length|context[ _-]?length|context[ _-]?window|too many [a-z]+|prompt is too long|request too large|input is too long/iu
const RAW_SYNTAX_RE = /[{}[\]]|\b\d{3}\s*:|(?:^|\s)(?:Error|TypeError|SyntaxError|Exception|fatal):|\bat\s+\S+\s*\(/u
const RAW_CODE_TOKEN_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[a-z]+_[a-z0-9_]+\b|\bE[A-Z]{3,}\b/u

/**
 * A raw error text with keys, tokens and URL sign-ins masked, for the details a person can open.
 * @param raw - error text as the Host or a provider reported it.
 * @returns the masked text, at most 600 characters.
 */
export function redactCause(raw: string): string {
  return raw
    .replace(/(\b(?:authorization|x-api-key|api[_-]?key|access[_-]?token|token|secret|password|passwd)\b["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic)\s+)?[^\s"',;&}]+/giu, '$1•••')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gu, '$1 •••')
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abps])[-_][A-Za-z0-9_-]{8,}/gu, '•••')
    .replace(/(\w:\/\/)[^/\s@]+@/gu, '$1•••@')
    .trim()
    .slice(0, 600)
}

/**
 * The Host's own words behind a failed action, masked, when {@link failureText} does not show them.
 * @param outcome - refused or unreachable outcome.
 * @returns the cause, or an empty string when the sentence already says all there is.
 */
export function failureCause(outcome: Extract<ActOutcome, { ok: false }>): string {
  const params = outcome.reason.params
  const raw = params?.['hostError'] ?? params?.['message']
  return typeof raw === 'string' ? redactCause(raw) : ''
}

/**
 * Classify a raw provider, runtime, or Host error string into a user-safe failure category.
 * @param raw - raw error text or JSON payload reported by the Host.
 * @returns the matched failure category, or `undefined` when unrecognized.
 */
export function classifyRawErrorKind(raw: string | undefined): ClassifiedErrorKind | undefined {
  if (raw === undefined) return undefined
  const text = raw.trim()
  if (text === '') return undefined
  if (CONTEXT_LENGTH_RE.test(text)) {
    return 'too-long'
  }
  if (/\b(?:401|403)\b|unauthori[sz]ed|invalid[ _-]?(?:api[ _-]?)?key|bad key|missing[ _-]?credential|api[ _-]?key/iu.test(text)) {
    return 'credential'
  }
  if (/insufficient[ _-]?quota|no balance|billing|credit balance|quota exceeded|payment required|\b402\b/iu.test(text)) {
    return 'quota'
  }
  if (/no model configured|unknown[ _-]?model|model[ _-]?not[ _-]?found|no[ _-]?adapter|model does not exist/iu.test(text)) {
    return 'model'
  }
  if (/etimedout|econnrefused|econnreset|enotfound|fetch failed|socket hang up|timed? out|cannot be reached|network error/iu.test(text)) {
    return 'network'
  }
  if (/\b(?:429|500|502|503|504|529)\b|rate[ _-]?limit|overloaded|temporarily unavailable|too many requests/iu.test(text)) {
    return 'busy'
  }
  return undefined
}

function classifiedActionError(t: MessagesT, kind: ClassifiedErrorKind | undefined): string | undefined {
  switch (kind) {
    case 'too-long': return t('err.contextTooLong')
    case 'credential': return t('err.credentialInvalid')
    case 'quota': return t('err.quotaExceeded')
    case 'model': return t('err.modelUnavailable')
    case 'network': return t('err.networkFailed')
    case 'busy': return t('err.serviceBusy')
    case undefined: return undefined
  }
}

function isPlainDomainDetail(detail: string | undefined): detail is string {
  if (detail === undefined || detail === '') return false
  if (detail.length > 140 || detail.includes('\n')) return false
  return !RAW_SYNTAX_RE.test(detail) && !RAW_CODE_TOKEN_RE.test(detail)
}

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
  // The Host was reached and failed: classify known model/runtime failures without dumping raw diagnostics.
  const hostError = outcome.status === 'unavailable' ? reason.params?.['hostError'] : undefined
  if (typeof hostError === 'string') {
    return classifiedActionError(t, classifyRawErrorKind(hostError)) ?? t('err.hostFailedGeneric')
  }
  if (outcome.status === 'unavailable' && reason.params?.['resultUnknown'] !== undefined) return t('err.resultUnknown')
  const classifiedDetail = classifiedActionError(t, classifyRawErrorKind(detail))
  const safeDetail = classifiedDetail === undefined && isPlainDomainDetail(detail) ? detail : undefined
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
    case 'chat.members-invalid': return classifiedDetail ?? safeDetail ?? t('err.membersInvalid')
    case 'chat.delivery-failed':
      return classifiedDetail ?? (safeDetail === undefined ? t('err.deliveryFailed') : t('err.deliveryFailedDetail', { detail: safeDetail }))
    case 'act.invalid-input':
      return classifiedDetail ?? (safeDetail === undefined ? t('theInputIsNotValid') : t('err.invalidInputDetail', { detail: safeDetail }))
    default:
      if (classifiedDetail !== undefined) return classifiedDetail
      if (safeDetail !== undefined) return safeDetail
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
