/** Route an authenticated provider delivery through duty admission. */

import { randomUUID } from 'node:crypto'
import type { WebhookRule, WebhookRuleId, WebhookSourceId } from '@moonweaveai/dsh-webhook'
import { TriggerEventId, type DutyService } from '../types.ts'

/** Trusted Host configuration for one exact provider adapter instance. */
export interface DutyWebhookRuleOptions<K extends string> {
  /** Unique webhook rule id. */
  readonly id: WebhookRuleId
  /** Provider kind accepted by the rule. */
  readonly kind: K
  /** Configured adapter instance accepted by the rule. */
  readonly source: WebhookSourceId
  /** Whether this rule explicitly grants verified duty trust to the adapter's event data. */
  readonly verified?: boolean
}

/**
 * Build a trusted Host rule for registration as a webhook runtime effect.
 * Authentication alone leaves provider data untrusted for duty admission.
 * @param duties - admission service that records the decision.
 * @param options - exact adapter binding and Host-owned trust setting.
 * @returns a webhook rule whose matching invocations wait for admission and request no Session.
 */
export function createDutyWebhookRule<K extends string>(
  duties: Pick<DutyService, 'deliver'>,
  options: DutyWebhookRuleOptions<K>,
): WebhookRule<K> {
  const { id, kind, source, verified } = options
  if (source.trim() === '') throw new TypeError('duty webhook rule requires a non-empty adapter source')
  return {
    id,
    kind,
    async run(delivery, signal) {
      if (delivery.source !== source) return null
      signal.throwIfAborted()
      await duties.deliver({
        id: TriggerEventId(randomUUID()),
        kind: 'webhook',
        origin: { source, ref: delivery.deliveryId },
        trust: verified === true ? 'verified' : 'untrusted',
        dedupeKey: JSON.stringify([kind, source, delivery.deliveryId]),
        occurredAt: new Date(delivery.receivedAt),
        payload: [{ type: 'text', text: JSON.stringify(delivery.event) }],
      })
      return null
    },
  }
}
