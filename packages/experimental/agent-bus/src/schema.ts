/**
 * Durable schemas for the `bus_thread` and `bus_envelope` domains.
 * @module @moonweaveai/cantilune-experimental-agent-bus/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  BUS_ACTS, BUS_PRIORITIES, BUS_REF_KINDS, BUS_THREAD_STATES, CircleId, DELIVERY_STATES, EnvelopeId, ThreadId,
} from './types.ts'
import type {
  BusEnvelope, BusRef, BusTarget, BusThread, DeliveryReceipt, EnvelopeDelivery, TokenCharge,
} from './types.ts'

const epochMs = z.number().int().nonnegative()
const threadId = z.string().min(1).transform(value => ThreadId(value))
const envelopeId = z.string().min(1).transform(value => EnvelopeId(value))
const circleId = z.string().min(1).transform(value => CircleId(value))

const residentId = z.string().min(1).transform(value => ResidentId(value))

/** Durable form of a resident or human member reference. */
export const memberRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const busTargetSchema: z.ZodType<BusTarget> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
  z.object({ kind: z.literal('circle'), id: circleId }),
])

const busRefSchema: z.ZodType<BusRef> = z.object({
  kind: z.enum(BUS_REF_KINDS),
  id: z.string().min(1),
})

const deliveryReceiptSchema: z.ZodType<DeliveryReceipt> = z.object({
  recipient: memberRefSchema,
  state: z.enum(DELIVERY_STATES),
  mode: z.enum(['steer', 'followup']).optional(),
  sessionId: z.string().min(1).optional(),
  inboxItemId: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
})

const tokenChargeSchema: z.ZodType<TokenCharge> = z.object({
  sessionId: z.string().min(1),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
})

const envelopeDeliverySchema: z.ZodType<EnvelopeDelivery> = z.object({
  receipts: z.array(deliveryReceiptSchema),
  charges: z.array(tokenChargeSchema),
})

/** Durable-row schema of one `bus_thread` record. Timestamps are epoch milliseconds. */
export const busThreadSchema: z.ZodType<BusThread> = z.object({
  id: threadId,
  topic: z.string().min(1),
  participants: z.array(memberRefSchema),
  starter: memberRefSchema,
  budgetRef: z.string().min(1),
  state: z.enum(BUS_THREAD_STATES),
  tokensUsed: z.number().int().nonnegative(),
  createdAt: epochMs,
  frozenReason: z.string().min(1).optional(),
  frozenBy: memberRefSchema.optional(),
})

/** Durable-row schema of one `bus_envelope` record, including delivery. */
export const busEnvelopeSchema: z.ZodType<BusEnvelope> = z.object({
  id: envelopeId,
  threadId,
  from: memberRefSchema,
  to: busTargetSchema,
  act: z.enum(BUS_ACTS),
  content: z.string().min(1),
  refs: z.array(busRefSchema),
  deadline: z.string().min(1).optional(),
  priority: z.enum(BUS_PRIORITIES).optional(),
  hop: z.number().int().nonnegative(),
  causedBy: envelopeId.optional(),
  budgetRef: z.string().min(1),
  trust: z.enum(['internal', 'untrusted']).optional(),
  createdAt: epochMs,
  delivery: envelopeDeliverySchema,
})

/** Storage domain for bus threads. Transactions on this domain do not include envelopes. */
export const busThreadDomainSpec = defineDomain({
  name: 'bus_thread',
  version: 1,
  tables: {
    revoked_residents: domainTable<import('@moonweaveai/cantilune-experimental-resident/types').ResidentId, boolean>(z.boolean()),
    thread: domainTable<ThreadId, BusThread>(busThreadSchema),
  },
})

/** Storage domain for bus envelopes. Transactions on this domain do not include threads. */
export const busEnvelopeDomainSpec = defineDomain({
  name: 'bus_envelope',
  version: 1,
  tables: {
    envelope: domainTable<EnvelopeId, BusEnvelope>(busEnvelopeSchema),
  },
})
