/**
 * Integrative decision rounds. Objection rounds stand until a consent round resets the count.
 * @module @moonweaveai/cantilune-experimental-org/decisions
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { OrgInvalid } from './errors.ts'
import type { DecisionEntry, DecisionRound, DecisionRoundKind, MemberRef } from './types.ts'

/** How many unresolved objection rounds escalate a decision to the owner. */
const UNRESOLVED_ESCALATION_ROUNDS = 2

interface ObjectionStatus {
  readonly unresolved: number
  readonly sender?: MemberRef | undefined
}

/**
 * Copy a member into a stored entry.
 * @param value - member supplied by the caller.
 * @returns a member the registry can store.
 * @throws OrgInvalid when the human principal or resident id is blank.
 */
export function checkedMember(value: MemberRef): MemberRef {
  switch (value.kind) {
    case 'human':
      if (value.principal.trim().length === 0) throw new OrgInvalid('a human member needs a principal')
      return { kind: 'human', principal: value.principal }
    case 'agent':
      if (value.resident.length === 0) throw new OrgInvalid('an agent member needs a resident')
      return { kind: 'agent', resident: value.resident }
    /* v8 ignore next -- MemberRef.kind is the closed union human | agent. */
    default: return assertNever(value, 'member')
  }
}

/**
 * Check a round and copy its entries.
 * @param kind - clarifying questions, reactions, amendment, or objections.
 * @param entries - statements in the round.
 * @param at - epoch milliseconds when the round is recorded.
 * @returns the round to store.
 * @throws OrgInvalid when a non-objection round is empty or marks an entry resolved, or an entry has no text.
 */
export function checkedRound(
  kind: DecisionRoundKind,
  entries: readonly DecisionEntry[],
  at: number,
): DecisionRound {
  switch (kind) {
    case 'clarify':
    case 'react':
    case 'amend':
      if (entries.length === 0) throw new OrgInvalid(`${kind} round needs an entry`)
      for (const entry of entries) {
        if (entry.resolved !== undefined) throw new OrgInvalid('only an objection round can mark an entry resolved')
      }
      break
    case 'object':
      break
    default:
      assertNever(kind, 'decision round')
  }
  const stored = entries.map((entry) => {
    const member = checkedMember(entry.member)
    if (entry.text.trim().length === 0) throw new OrgInvalid('a round entry needs text')
    if (entry.resolved === undefined) return { member, text: entry.text }
    return { member, text: entry.text, resolved: entry.resolved }
  })
  return { kind, entries: stored, at }
}

/**
 * Count unresolved objection rounds.
 * An objection round is unresolved when one of its entries is not marked `resolved`.
 * An objection round with no standing entry is consent and the count returns to zero.
 * Clarify, react, and amend rounds leave the count unchanged.
 * @param rounds - rounds in stored order.
 * @returns the current unresolved count and the member who speaks for the latest standing round.
 */
export function objectionStatus(rounds: readonly DecisionRound[]): ObjectionStatus {
  let unresolved = 0
  let sender: MemberRef | undefined
  for (const round of rounds) {
    switch (round.kind) {
      case 'clarify':
      case 'react':
      case 'amend':
        break
      case 'object': {
        const standing = round.entries.find(entry => entry.resolved !== true)
        if (standing === undefined) {
          unresolved = 0
          sender = undefined
        } else {
          unresolved += 1
          sender = standing.member
        }
        break
      }
      default:
        assertNever(round.kind, 'decision round')
    }
  }
  return sender === undefined ? { unresolved } : { unresolved, sender }
}

/**
 * Whether the decision must be escalated to the owner.
 * @param rounds - rounds in stored order.
 * @returns `true` when two objection rounds still stand.
 */
export function needsEscalation(rounds: readonly DecisionRound[]): boolean {
  return objectionStatus(rounds).unresolved >= UNRESOLVED_ESCALATION_ROUNDS
}

/**
 * Member who speaks for the escalation, taken from the latest standing objection.
 * @param rounds - rounds in stored order.
 * @returns that member.
 * @throws OrgInvalid when fewer than two objection rounds stand.
 */
export function escalationSender(rounds: readonly DecisionRound[]): MemberRef {
  const status = objectionStatus(rounds)
  if (status.sender === undefined || status.unresolved < UNRESOLVED_ESCALATION_ROUNDS) {
    throw new OrgInvalid('escalation requires two unresolved objection rounds')
  }
  return status.sender
}
