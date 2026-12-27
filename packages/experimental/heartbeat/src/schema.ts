/**
 * The `heartbeat_state` storage domain: stored ticks and per-resident memory between ticks.
 * @module @moonweaveai/orsus-experimental-heartbeat/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session'
import { HeartbeatTickId } from './ids.ts'
import type { AgendaCounts, HeartbeatResidentState, HeartbeatTickRecord } from './types.ts'

const count = z.number().int().nonnegative()
const epochMs = z.number().int().nonnegative()

/** Agenda counts of one tick (requires the five defaults and allows nonnegative counts for registered custom classes). */
export const agendaCountsSchema: z.ZodType<AgendaCounts> = z.object({
  check: count, prepare: count, maintain: count, learn: count, reflect: count,
}).catchall(count)

/** Outcomes a finished tick may have. */
export const tickOutcomeSchema = z.enum(['nothing-to-report', 'reported', 'deferred', 'dropped', 'misconfigured'])

const tickRecordSchema: z.ZodType<HeartbeatTickRecord> = z.strictObject({
  id: z.string().min(1).transform(HeartbeatTickId),
  residentId: z.string().min(1).transform(value => value as ResidentId),
  at: epochMs,
  state: z.union([tickOutcomeSchema, z.literal('dispatched')]),
  reason: z.string(),
  agenda: agendaCountsSchema,
  sessionId: z.string().min(1).transform(value => value as SessionId).optional(),
  resolvedAt: epochMs.optional(),
  summary: z.string().optional(),
  needsPerson: z.boolean().optional(),
})

const residentStateSchema: z.ZodType<HeartbeatResidentState> = z.strictObject({
  lastReflectDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
})

/** The `heartbeat_state` domain: `ticks` keyed by tick id and `residents` keyed by resident id. */
export const heartbeatDomainSpec = defineDomain({
  name: 'heartbeat_state',
  version: 1,
  tables: {
    ticks: domainTable<HeartbeatTickId, HeartbeatTickRecord>(tickRecordSchema),
    residents: domainTable<ResidentId, HeartbeatResidentState>(residentStateSchema),
  },
})
