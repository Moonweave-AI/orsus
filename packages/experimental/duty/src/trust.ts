/**
 * Admission trust: the level a trigger event carries into the resident's Session is assigned by its source kind,
 * never taken from the producer.
 * @module @moonweaveai/dsh-experimental-duty/trust
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
import type { TriggerEvent, TriggerTrust } from './types.ts'

/**
 * Source kinds with an admission trust rule.
 * - `webhook`, `feed`, `channel`, `page`: content written outside the harness.
 * - `heartbeat`, `schedule`, `space-event`: events the harness builds itself.
 * - `automation`: a rule fired by another event; it passes the originating event's trust at most up to `internal`.
 * - `chat`, `owner`: items an owner authored; `verified` only with an authenticated principal.
 */
export type TriggerSourceKind =
  | 'webhook' | 'feed' | 'channel' | 'page'
  | 'heartbeat' | 'schedule' | 'space-event'
  | 'automation'
  | 'chat' | 'owner'

const SOURCE_KINDS: ReadonlySet<string> = new Set<TriggerSourceKind>([
  'webhook', 'feed', 'channel', 'page', 'heartbeat', 'schedule', 'space-event', 'automation', 'chat', 'owner',
])

/**
 * Narrow a free-form event kind to a kind with a trust rule.
 * @param kind - `TriggerEvent.kind`.
 * @returns the typed kind, or undefined when no rule names it.
 */
export function triggerSourceKindOf(kind: string): TriggerSourceKind | undefined {
  return SOURCE_KINDS.has(kind) ? kind as TriggerSourceKind : undefined
}

/**
 * Decide the trust of one trigger event from its source kind.
 * @param kind - the source kind; a kind without a rule is `untrusted`.
 * @param supplied - the trust the producer asked for; it can only lower the result.
 * @param principal - authenticated owner principal, when the producer verified one.
 * @returns `untrusted` for webhook, feed, channel, page and unknown kinds; `internal` for harness-built kinds and, at most,
 * for automations; for owner-authored kinds the supplied level with a principal and `untrusted` without one.
 */
export function admissionTrustFor(
  kind: TriggerSourceKind | undefined,
  supplied: TriggerTrust,
  principal: string | undefined,
): TriggerTrust {
  if (kind === undefined) return 'untrusted'
  switch (kind) {
    case 'webhook':
    case 'feed':
    case 'channel':
    case 'page':
      return 'untrusted'
    case 'heartbeat':
    case 'schedule':
    case 'space-event':
      return 'internal'
    case 'automation':
      return supplied === 'verified' ? 'internal' : supplied
    case 'chat':
    case 'owner':
      return principal === undefined || principal.trim() === '' ? 'untrusted' : supplied
    default:
      return assertNever(kind, 'trigger source kind')
  }
}

/**
 * Return an event carrying the admission trust of its source kind.
 * @param event - a validated event.
 * @returns the same event when its trust already matches, otherwise a copy with the assigned trust.
 */
export function withAdmissionTrust(event: TriggerEvent): TriggerEvent {
  const trust = admissionTrustFor(triggerSourceKindOf(event.kind), event.trust, event.principal)
  return trust === event.trust ? event : { ...event, trust }
}
