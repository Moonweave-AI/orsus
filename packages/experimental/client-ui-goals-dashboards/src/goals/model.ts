/** Pure target formatting and timestamp-aware value history geometry. */
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { ObjectiveOwner } from '@moonweaveai/dsh-experimental-objectives'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import { assertNever } from '@moonweaveai/dsh-util-values'
import type { GoalsKey, NS } from './locales.ts'
import type { GoalsKeyResult } from './types.ts'

/** Translator supplied by the Goals registration. */
export type GoalsTranslate = TranslateNS<typeof NS>

/**
 * Map a remote failure without displaying internal error text.
 * @param error - failed Remote query.
 * @returns localized notice key.
 */
export function failureKey(error: RemoteFailure): GoalsKey {
  if (error.code === 'goals/unauthenticated') return 'error.unauthenticated'
  if (error.code === 'goals/forbidden') return 'error.forbidden'
  if (error.code === 'goals/invalid') return 'error.invalid'
  if (error.code === 'goals/limit') return 'error.limit'
  return 'error.generic'
}

/**
 * Format a target in its native units; progress itself comes from the Host.
 * @param result - key result measurement.
 * @param t - Goals translator.
 * @returns localized current and target values, or an explicit no-data notice.
 */
export function targetValue(result: GoalsKeyResult, t: GoalsTranslate): string {
  if (result.state === 'no-data') return t('measurement.no-data')
  const { target, current } = result
  switch (target.kind) {
    case 'number': return t('value.number', { current, goal: target.goal, unit: target.unit ?? '' }).trim()
    case 'currency': return t('value.currency', { current, goal: target.goal, currency: target.currency })
    case 'boolean': return t(current === 1 ? 'value.true' : 'value.false')
    case 'task-rate': return t('value.rate', { percent: Math.round(current * 100) })
    /* v8 ignore next -- The discriminant is a closed union at a typed same-process call. */
    default: return assertNever(target)
  }
}

/**
 * Read the owner's stable identity, used for an initials avatar and its full label.
 * @param owner - objective owner.
 * @returns human principal, resident id, or circle id.
 */
export function ownerId(owner: ObjectiveOwner): string {
  switch (owner.kind) {
    case 'human': return owner.principal
    case 'agent': return owner.resident
    case 'circle': return owner.circle
    /* v8 ignore next -- The discriminant is a closed union at a typed same-process call. */
    default: return assertNever(owner)
  }
}
