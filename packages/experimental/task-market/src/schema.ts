/**
 * Stored-record schema and the `task_call` domain.
 * @module @moonweaveai/dsh-experimental-task-market/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { TASK_CALL_STATES, TaskCallId } from './types.ts'
import type { TaskCall } from './types.ts'

const epochMs = z.number().int().nonnegative()
const unitInterval = z.number().min(0).max(1)
const callId = z.string().min(1).transform(value => TaskCallId(value))
const circleId = z.string().min(1).transform(value => CircleId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const bid = z.object({
  resident: residentId,
  estimateMicros: z.number().int().nonnegative(),
  load: unitInterval,
  acceptanceRate: unitInterval,
  skills: z.array(z.string().min(1)),
  history: z.string(),
  at: epochMs,
})

/** Schema of a stored {@link TaskCall}. */
export const taskCallSchema: z.ZodType<TaskCall> = z.object({
  id: callId,
  taskRef: z.string().min(1),
  circleId,
  skills: z.array(z.string().min(1)),
  deadline: epochMs,
  criteria: z.string().min(1),
  state: z.enum(TASK_CALL_STATES),
  bids: z.array(bid),
  awardee: residentId.optional(),
  capabilityGap: z.literal(true).optional(),
  threadId: z.string().min(1),
  spaceId: z.string().min(1),
  projectId: z.string().min(1),
  taskRevision: z.number().int().positive(),
  coordinator: memberRef,
  actorId: z.string().min(1),
})

/** JSON a `bid` envelope must carry. */
export const bidPayloadSchema = z.object({
  estimateMicros: z.number().int().nonnegative(),
  load: unitInterval,
  acceptanceRate: unitInterval,
  skills: z.array(z.string().min(1)).optional(),
  history: z.string().optional(),
})

/** Task-call domain. Its only table is `records`, keyed by call id. */
export const taskCallDomainSpec = defineDomain({
  name: 'task_call',
  version: 1,
  layout: 'single',
  tables: {
    records: domainTable<TaskCallId, TaskCall>(taskCallSchema),
  },
})
