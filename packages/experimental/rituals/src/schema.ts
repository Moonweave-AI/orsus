/**
 * Stored-record schemas and the ritual storage domain.
 * A transaction stays inside this domain, so a run and its phase progress commit together.
 * @module @moonweaveai/dsh-experimental-rituals/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { CircleId, DecisionRecordId } from '@moonweaveai/dsh-experimental-org/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { MAST_CATEGORIES, RITUAL_KINDS, RitualId, RitualRunId } from './types.ts'
import type { ParkedDecision, Ritual, RitualRun } from './types.ts'

const epochMs = z.number().int().nonnegative()
const ritualId = z.string().min(1).transform(value => RitualId(value))
const runId = z.string().min(1).transform(value => RitualRunId(value))
const circleId = z.string().min(1).transform(value => CircleId(value))
const decisionId = z.string().min(1).transform(value => DecisionRecordId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const weekday = z.number().int().min(1).max(7)

const schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('weekly'), time, timeZone: z.string().min(1), weekdays: z.array(weekday).min(1) }),
  z.object({
    kind: z.literal('every-weeks'),
    time,
    timeZone: z.string().min(1),
    weekday,
    intervalWeeks: z.number().int().min(1).max(52),
    anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
  z.object({ kind: z.literal('monthly'), time, timeZone: z.string().min(1), dayOfMonth: z.number().int().min(1).max(28) }),
  z.object({ kind: z.literal('manual') }),
])

const delivery = z.union([
  z.object({ member: memberRef, outcome: z.literal('delivered') }),
  z.object({ member: memberRef, outcome: z.enum(['deferred', 'dropped', 'failed']), detail: z.string() }),
])

const phase = z.object({
  name: z.string().min(1),
  audience: z.enum(['participants', 'facilitator']),
  dueAt: epochMs,
  deliveredAt: epochMs.optional(),
  deliveries: z.array(delivery),
})

const item = z.object({
  text: z.string().min(1),
  disposition: z.enum(['task', 'charter-proposal']),
  category: z.enum(MAST_CATEGORIES).optional(),
  owner: memberRef.optional(),
  ref: z.string().min(1),
  at: epochMs,
})

/** Schema of a stored {@link Ritual}. */
export const ritualSchema: z.ZodType<Ritual> = z.object({
  id: ritualId,
  kind: z.enum(RITUAL_KINDS),
  circleId: circleId.optional(),
  schedule,
  participants: z.array(memberRef),
  facilitator: memberRef,
  pageTemplate: z.string().min(1),
  facilitatorDelayMinutes: z.number().int().min(0),
  enabled: z.boolean(),
  createdAt: epochMs,
})

/** Schema of a stored {@link RitualRun}. */
export const runSchema: z.ZodType<RitualRun> = z.object({
  id: runId,
  ritualId,
  scheduledFor: epochMs,
  startedAt: epochMs,
  reason: z.string().min(1).optional(),
  page: z.string(),
  state: z.enum(['open', 'delivered', 'closed']),
  phases: z.array(phase),
  decisionLog: z.array(z.object({ decision: decisionId, summary: z.string().min(1), at: epochMs })),
  items: z.array(item),
})

/** Schema of a stored {@link ParkedDecision}. */
export const parkedSchema: z.ZodType<ParkedDecision> = z.object({
  ritualId,
  decision: decisionId,
  note: z.string().min(1),
  at: epochMs,
})

/**
 * Storage key of one parked decision.
 * @param ritual - ritual that holds it.
 * @param decision - parked decision.
 * @returns the key.
 */
export function parkedKey(ritual: RitualId, decision: DecisionRecordId): string {
  return `${ritual}:${decision}`
}

/** Ritual domain. Tables: `rituals` keyed by ritual id, `runs` keyed by run id, and `parked` keyed by {@link parkedKey}. */
export const ritualDomainSpec = defineDomain({
  name: 'ritual',
  version: 1,
  tables: {
    rituals: domainTable<RitualId, Ritual>(ritualSchema),
    runs: domainTable<RitualRunId, RitualRun>(runSchema),
    parked: domainTable<string, ParkedDecision>(parkedSchema),
  },
})
