/**
 * Admission trust: the level a trigger event carries into the resident's Session is assigned by its source kind
 * and admission-verified identity, never taken from the producer alone.
 * @module @moonweaveai/cantilune-experimental-duty/trust
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { ResidentId, TriggerEvent, TriggerPrincipalId, TriggerTrust } from './types.ts'

/**
 * Source kinds with an admission trust rule.
 * - `webhook`, `feed`, `channel`, `connector`, `page`: content written outside the harness.
 * - `heartbeat`, `schedule`, `space-event`: events the harness builds itself; capped at `internal`.
 * - `automation`: a rule fired by another event; it passes the originating event's trust at most up to `internal`.
 * - `owner`: items an owner authored; `verified` only when admission verifies `principal` has owner standing.
 * - `chat`: space-chat messages; `verified` only for a verified owner `principal`, at most `internal` for a
 *   verified peer `authorResident` without a human `principal`, and `untrusted` otherwise.
 */
export type TriggerSourceKind =
  | 'webhook' | 'feed' | 'channel' | 'connector' | 'page'
  | 'heartbeat' | 'schedule' | 'space-event'
  | 'automation'
  | 'chat' | 'owner'

/**
 * Verifies whether a trigger principal currently holds authenticated owner standing.
 * @param principal - branded principal id from the trigger event.
 * @returns true only when the principal is an active verified owner.
 */
export type OwnerPrincipalVerifier = (principal: TriggerPrincipalId) => boolean

/**
 * Verifies whether a trigger's agent author is a live non-archived resident.
 * @param resident - branded resident id from the trigger event.
 * @returns true only when the resident exists and is not archived.
 */
export type ResidentAuthorVerifier = (resident: ResidentId) => boolean

/** Identity verifiers consulted by admission trust assignment. Omitted verifiers fail closed. */
export interface AdmissionTrustVerifiers {
  /** Returns true only when `principal` currently holds active owner standing. */
  readonly isOwner?: OwnerPrincipalVerifier | undefined
  /** Returns true only when `resident` exists and is not archived. */
  readonly isResident?: ResidentAuthorVerifier | undefined
  /** Peer resident id that authored a `chat` trigger, when authored by an agent. */
  readonly authorResident?: ResidentId | undefined
}

const SOURCE_KINDS: ReadonlySet<string> = new Set<TriggerSourceKind>([
  'webhook', 'feed', 'channel', 'connector', 'page', 'heartbeat', 'schedule', 'space-event', 'automation', 'chat', 'owner',
])

function capAtInternal(supplied: TriggerTrust): TriggerTrust {
  return supplied === 'verified' ? 'internal' : supplied
}

/**
 * Narrow a free-form event kind to a kind with a trust rule.
 * @param kind - `TriggerEvent.kind`.
 * @returns the typed kind, or undefined when no rule names it.
 */
export function triggerSourceKindOf(kind: string): TriggerSourceKind | undefined {
  return SOURCE_KINDS.has(kind) ? kind as TriggerSourceKind : undefined
}

/**
 * Decide the trust of one trigger event from its source kind and verified author identity.
 * @param kind - the source kind; a kind without a rule is `untrusted`.
 * @param supplied - the trust the producer asked for; it can only lower the result, never raise it.
 * @param principal - branded human principal id when a human authored the item.
 * @param verifiers - admission-side owner and resident verifiers; omitted verifiers fail closed.
 * @returns `untrusted` for webhook, feed, channel, connector, page and unknown kinds; at most `internal` for harness-built
 * kinds and automations; for `owner`, `supplied` only when `isOwner(principal)` holds; for `chat`, `supplied`
 * when `isOwner(principal)` holds, at most `internal` for a verified `authorResident` without a human `principal`,
 * and `untrusted` otherwise.
 */
export function admissionTrustFor(
  kind: TriggerSourceKind | undefined,
  supplied: TriggerTrust,
  principal: TriggerPrincipalId | undefined,
  verifiers?: AdmissionTrustVerifiers,
): TriggerTrust {
  if (kind === undefined) return 'untrusted'
  switch (kind) {
    case 'webhook':
    case 'feed':
    case 'channel':
    case 'connector':
    case 'page':
      return 'untrusted'
    case 'heartbeat':
    case 'schedule':
    case 'space-event':
    case 'automation':
      return capAtInternal(supplied)
    case 'owner':
      return principal !== undefined && principal.trim() !== '' && verifiers?.isOwner?.(principal) === true
        ? supplied
        : 'untrusted'
    case 'chat':
      if (principal !== undefined) {
        return principal.trim() !== '' && verifiers?.isOwner?.(principal) === true ? supplied : 'untrusted'
      }
      if (verifiers?.authorResident !== undefined && verifiers.authorResident.trim() !== ''
        && verifiers.isResident?.(verifiers.authorResident) === true) {
        return capAtInternal(supplied)
      }
      return 'untrusted'
    /* v8 ignore next 2 -- exhaustive over TriggerSourceKind. */
    default:
      return assertNever(kind, 'trigger source kind')
  }
}

/**
 * Return an event carrying the admission trust earned by its source kind and verified author identity.
 * @param event - a validated event.
 * @param verifiers - admission-side owner and resident verifiers; omitted verifiers fail closed.
 * @returns the same event when its trust already matches, otherwise a copy with the assigned trust.
 */
export function withAdmissionTrust(
  event: TriggerEvent,
  verifiers?: Pick<AdmissionTrustVerifiers, 'isOwner' | 'isResident'>,
): TriggerEvent {
  const trust = admissionTrustFor(triggerSourceKindOf(event.kind), event.trust, event.principal, {
    ...verifiers,
    authorResident: event.authorResident,
  })
  return trust === event.trust ? event : { ...event, trust }
}
