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
  /** Largest accepted size in UTF-8 bytes of the JSON-serialized provider event; larger deliveries are refused. */
  readonly maxEventBytes: number
}

/** A delivery whose serialized event exceeds the rule's `maxEventBytes`; it never reaches admission. */
export class DutyWebhookEventTooLargeError extends Error {
  override readonly name = 'DutyWebhookEventTooLargeError'

  /**
   * @param source - adapter instance that delivered the event.
   * @param deliveryId - provider delivery identity.
   * @param bytes - serialized size in UTF-8 bytes.
   * @param limit - configured `maxEventBytes`.
   */
  constructor(
    readonly source: string,
    readonly deliveryId: string,
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(`webhook delivery ${JSON.stringify(deliveryId)} from ${JSON.stringify(source)} is ${bytes} bytes; the limit is ${limit}`)
  }
}

/**
 * Build a trusted Host rule for registration as a webhook runtime effect.
 * Authentication alone leaves provider data untrusted for duty admission.
 * @param duties - admission service that records the decision.
 * @param options - exact adapter binding and Host-owned trust setting.
 * @returns a webhook rule whose matching invocations wait for admission and request no Session.
 * The webhook runtime starts each invocation independently with no shared slot or queue, so waiting for triage
 * delays only that delivery and the runtime's teardown drain. A delivery over `maxEventBytes` throws
 * {@link DutyWebhookEventTooLargeError}, which the runtime logs as a failed invocation.
 * @throws TypeError when `source` is blank or `maxEventBytes` is not a positive safe integer.
 */
export function createDutyWebhookRule<K extends string>(
  duties: Pick<DutyService, 'deliver'>,
  options: DutyWebhookRuleOptions<K>,
): WebhookRule<K> {
  const { id, kind, source, verified, maxEventBytes } = options
  if (source.trim() === '') throw new TypeError('duty webhook rule requires a non-empty adapter source')
  if (!Number.isSafeInteger(maxEventBytes) || maxEventBytes < 1) {
    throw new TypeError('duty webhook rule maxEventBytes must be a positive integer')
  }
  return {
    id,
    kind,
    async run(delivery, signal) {
      if (delivery.source !== source) return null
      signal.throwIfAborted()
      const serialized = JSON.stringify(delivery.event)
      const bytes = Buffer.byteLength(serialized)
      if (bytes > maxEventBytes) throw new DutyWebhookEventTooLargeError(source, delivery.deliveryId, bytes, maxEventBytes)
      await duties.deliver({
        id: TriggerEventId(randomUUID()),
        kind: 'webhook',
        origin: { source, ref: delivery.deliveryId },
        trust: verified === true ? 'verified' : 'untrusted',
        dedupeKey: JSON.stringify([kind, source, delivery.deliveryId]),
        occurredAt: new Date(delivery.receivedAt),
        payload: [{ type: 'text', text: serialized }],
      })
      return null
    },
  }
}
