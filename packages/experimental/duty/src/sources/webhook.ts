/** Route an authenticated provider delivery through duty admission. */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { WebhookEventOf, WebhookRule, WebhookRuleId, WebhookSourceId } from '@moonweaveai/orsus-webhook'
import { CloudEventError, createCloudEventParser, type NormalizedTrigger } from '../cloud-event.ts'
import type { DutyService, TriggerEvent, TriggerSource } from '../types.ts'

/** Incoming webhook delivery accepted by {@link DutyWebhookSource.ingest}. */
export interface DutyWebhookDelivery<E extends JsonValue = JsonValue> {
  /** Adapter instance name matching the source configuration. */
  readonly source: string
  /** Provider-assigned delivery identifier used for deduplication. */
  readonly deliveryId: string
  /** Verified provider event payload. */
  readonly event: E
  /** Epoch milliseconds when the host received the delivery. */
  readonly receivedAt: number
}

/** Configuration for {@link createDutyWebhookSource}. */
export interface DutyWebhookSourceOptions<K extends string = string> {
  /** Provider kind label (for example `'github'`, `'linear'`, or `'generic'`). */
  readonly kind: K
  /** Configured adapter instance accepted by this trigger source. */
  readonly source: string
  /** Largest accepted size in UTF-8 bytes of the serialized event; defaults to 65_536. */
  readonly maxEventBytes?: number | undefined
  /** Optional subject extractor grouping related deliveries. */
  readonly subject?: ((event: unknown) => string) | undefined
}

/** Trigger source of kind `webhook` exposing a typed `ingest()` handle for HTTP routes or runtime bindings. */
export interface DutyWebhookSource extends TriggerSource {
  /**
   * Normalize one authenticated webhook delivery and emit it into the active duty sink.
   * @param delivery - verified provider delivery.
   * @returns the emitted {@link TriggerEvent}, or `undefined` when the delivery targets another source or the source is stopped.
   * @throws DutyWebhookEventTooLargeError when the serialized payload exceeds `maxEventBytes`.
   */
  ingest(delivery: DutyWebhookDelivery): TriggerEvent | undefined
}

/**
 * Create a `webhook` {@link TriggerSource} for registration with `ctx.duties.registerSource`.
 * Deliveries are normalized by the shared CloudEvents parser with `untrusted` trust before admission.
 * @param options - provider kind, source instance, size cap, and optional subject extractor.
 * @returns a trigger source whose `ingest()` method forwards deliveries to duty admission.
 * @throws TypeError when `kind` or `source` is blank, or `maxEventBytes` is not a positive safe integer.
 */
export function createDutyWebhookSource<K extends string = string>(
  options: DutyWebhookSourceOptions<K>,
): DutyWebhookSource {
  const kind = options.kind.trim()
  const source = options.source.trim()
  const maxEventBytes = options.maxEventBytes ?? 65_536
  if (kind === '' || source === '') {
    throw new TypeError('duty webhook source requires non-empty kind and source')
  }
  if (!Number.isSafeInteger(maxEventBytes) || maxEventBytes < 1) {
    throw new TypeError('duty webhook source maxEventBytes must be a positive integer')
  }
  const parser = createCloudEventParser({ maxDataBytes: maxEventBytes })
  let sink: ((event: TriggerEvent) => void) | undefined

  return {
    kind: 'webhook',
    describe: () => `Webhook ${JSON.stringify(kind)}:${JSON.stringify(source)}`,
    start(emit) {
      sink = emit
      return () => {
        if (sink === emit) sink = undefined
      }
    },
    ingest(delivery) {
      if (delivery.source !== source || sink === undefined) return undefined
      let normalized: NormalizedTrigger
      try {
        normalized = parser.webhook({
          kind,
          source,
          deliveryId: delivery.deliveryId,
          subject: options.subject?.(delivery.event),
          event: delivery.event,
          receivedAt: delivery.receivedAt,
        })
      } catch (error) {
        if (error instanceof CloudEventError && error.code === 'CLOUDEVENT_TOO_LARGE' && error.bytes !== undefined) {
          throw new DutyWebhookEventTooLargeError(source, delivery.deliveryId, error.bytes, maxEventBytes)
        }
        throw error
      }
      sink(normalized.trigger)
      return normalized.trigger
    },
  }
}

/** Trusted Host configuration for one exact provider adapter instance. */
export interface DutyWebhookRuleOptions<K extends string> {
  /** Unique webhook rule id. */
  readonly id: WebhookRuleId
  /** Provider kind accepted by the rule. */
  readonly kind: K
  /** Configured adapter instance accepted by the rule. */
  readonly source: WebhookSourceId
  /** Largest accepted size in UTF-8 bytes of the JSON-serialized provider event; larger deliveries are refused. */
  readonly maxEventBytes: number
  /** What a delivery is about, which groups it with events from any source that name the same thing. Defaults to the delivery id. */
  readonly subject?: ((event: WebhookEventOf<K>) => string) | undefined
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
 * Each delivery is normalized by the shared CloudEvents parser before admission, and provider data is `untrusted`
 * for duty admission, authenticated or not.
 * @param duties - admission service that records the decision.
 * @param options - exact adapter binding.
 * @returns a webhook rule whose matching invocations wait for admission and request no Session.
 * The event payload is the CloudEvents envelope. The webhook runtime starts each invocation independently with no
 * shared slot or queue, so waiting for triage delays only that delivery and the runtime's teardown drain.
 * A delivery over `maxEventBytes` throws
 * {@link DutyWebhookEventTooLargeError}; any other envelope refusal throws {@link CloudEventError}. The runtime logs
 * either as a failed invocation.
 * @throws TypeError when `source` is blank or `maxEventBytes` is not a positive safe integer.
 */
export function createDutyWebhookRule<K extends string>(
  duties: Pick<DutyService, 'deliver'>,
  options: DutyWebhookRuleOptions<K>,
): WebhookRule<K> {
  const { id, kind, source, maxEventBytes, subject } = options
  if (source.trim() === '') throw new TypeError('duty webhook rule requires a non-empty adapter source')
  if (!Number.isSafeInteger(maxEventBytes) || maxEventBytes < 1) {
    throw new TypeError('duty webhook rule maxEventBytes must be a positive integer')
  }
  const parser = createCloudEventParser({ maxDataBytes: maxEventBytes })
  return {
    id,
    kind,
    async run(delivery, signal) {
      if (delivery.source !== source) return null
      signal.throwIfAborted()
      let normalized: NormalizedTrigger
      try {
        normalized = parser.webhook({
          kind,
          source,
          deliveryId: delivery.deliveryId,
          subject: subject?.(delivery.event),
          event: delivery.event,
          receivedAt: delivery.receivedAt,
        })
      } catch (error) {
        if (error instanceof CloudEventError && error.code === 'CLOUDEVENT_TOO_LARGE' && error.bytes !== undefined) {
          throw new DutyWebhookEventTooLargeError(source, delivery.deliveryId, error.bytes, maxEventBytes)
        }
        throw error
      }
      await duties.deliver(normalized.trigger)
      return null
    },
  }
}
