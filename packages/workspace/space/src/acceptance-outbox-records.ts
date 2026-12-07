/** Durable acceptance notifications and per-consumer acknowledgments. @module dsh-space/acceptance-outbox-records */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identity shared by one committed acceptance decision and its notification. */
export type AcceptanceEventId = Branded<'AcceptanceEventId'>
/** Stable identity of one independently acknowledged notification consumer. */
export type AcceptanceConsumerId = Branded<'AcceptanceConsumerId'>
/** Identity of one consumer's acknowledgment of one acceptance event. */
export type AcceptanceEventAckId = Branded<'AcceptanceEventAckId'>

/**
 * Admit a decision identity as its notification identity.
 * @param value - Committed acceptance decision identity.
 * @returns the same identity with its notification type.
 */
export const AcceptanceEventId = brandString<AcceptanceEventId>
/**
 * Admit a stable consumer registration identity.
 * @param value - Durable identity owned by the consumer plugin.
 * @returns the typed consumer identity.
 */
export const AcceptanceConsumerId = brandString<AcceptanceConsumerId>
/**
 * Admit an encoded consumer/event pair as its acknowledgment identity.
 * @param value - Canonical JSON encoding of the consumer and event identities.
 * @returns the typed acknowledgment identity.
 */
export const AcceptanceEventAckId = brandString<AcceptanceEventAckId>

const id = z.string().min(1)
/** Notification committed atomically with its acceptance; the table key equals decisionId. */
export const acceptanceEventRecord = z.object({ decisionId: id, spaceId: id, taskId: id, runId: id, createdAt: id })
/** Acknowledgment written only after one named handler settles successfully. */
export const acceptanceEventAckRecord = z.object({ consumerId: id.transform(AcceptanceConsumerId),
  eventId: id.transform(AcceptanceEventId), acknowledgedAt: id })
/** Validated durable acceptance notification. */
export type AcceptanceEventRecord = z.infer<typeof acceptanceEventRecord>
/** Validated per-consumer notification acknowledgment. */
export type AcceptanceEventAckRecord = z.infer<typeof acceptanceEventAckRecord>
