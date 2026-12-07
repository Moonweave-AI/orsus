/**
 * Stored-record schemas and the four organization domains.
 * A transaction stays inside the domain it is opened on.
 * @module @moonweaveai/cantilune-experimental-org/schema
 */

import { z } from 'zod'
import type { KvMigration } from '@moonweaveai/cantilune-storage'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { CircleId, DecisionRecordId, DECISION_OUTCOMES, RoleId } from './types.ts'
import type { Assignment, Circle, CircleHistoryEntry, DecisionRecord, Role } from './types.ts'

const epochMs = z.number().int().nonnegative()
const circleId = z.string().min(1).transform(value => CircleId(value))
const roleId = z.string().min(1).transform(value => RoleId(value))
const decisionId = z.string().min(1).transform(value => DecisionRecordId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const statement = z.object({
  member: memberRef,
  text: z.string().min(1),
})

const objection = statement.extend({
  resolved: z.boolean().optional(),
})

const round = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('clarify'), entries: z.array(statement).min(1), at: epochMs }),
  z.object({ kind: z.literal('react'), entries: z.array(statement).min(1), at: epochMs }),
  z.object({ kind: z.literal('amend'), entries: z.array(statement).min(1), at: epochMs }),
  z.object({ kind: z.literal('object'), entries: z.array(objection), at: epochMs }),
])

/** Schema of a stored {@link Circle}. */
export const circleSchema: z.ZodType<Circle> = z.object({
  id: circleId,
  spaceId: z.string().min(1).optional(),
  name: z.string().min(1),
  purpose: z.string().min(1),
  domains: z.array(z.string().min(1)),
  parent: circleId.optional(),
  coordinatorRole: roleId,
  revision: z.number().int().positive().optional(),
  archivedAt: epochMs.optional(),
})

const circleHistorySchema: z.ZodType<CircleHistoryEntry> = z.object({
  revision: z.number().int().positive(),
  action: z.enum(['created', 'updated', 'archived', 'restored', 'restored-revision']),
  at: epochMs,
  actorId: z.string().min(1).optional(),
  before: circleSchema.optional(),
  after: circleSchema,
})

/** Schema of a stored {@link Role}. */
export const roleSchema: z.ZodType<Role> = z.object({
  id: roleId,
  circleId,
  spaceId: z.string().min(1).optional(),
  name: z.string().min(1),
  purpose: z.string().min(1),
  accountabilities: z.array(z.string().min(1)),
  templateRef: z.string().min(1).optional(),
  deletedAt: epochMs.optional(),
})

/** Schema of a stored {@link Assignment}. */
export const assignmentSchema: z.ZodType<Assignment> = z.object({
  roleId,
  member: memberRef,
  since: epochMs,
  until: epochMs.optional(),
})

/** Schema of a stored {@link DecisionRecord}. */
export const decisionRecordSchema: z.ZodType<DecisionRecord> = z.object({
  id: decisionId,
  circleIds: z.array(circleId).min(1),
  proposal: z.string().min(1),
  rounds: z.array(round),
  outcome: z.enum(DECISION_OUTCOMES),
  escalatedTo: memberRef.optional(),
})

/** Circle records and their append-only revision history. */
export const circleDomainSpec = defineDomain({
  name: 'circle',
  version: 1,
  layout: 'single',
  tables: {
    records: domainTable<CircleId, Circle>(circleSchema),
    history: domainTable(circleHistorySchema),
  },
})

/** Role domain. Its only table is `records`, keyed by role id. Version 2 adds the optional `deletedAt` tombstone. */
export const roleDomainSpec = defineDomain({
  name: 'role',
  version: 2,
  layout: 'single',
  tables: {
    records: domainTable<RoleId, Role>(roleSchema),
  },
})

/** Version 1 to 2 of the role domain: every version 1 record is valid in version 2, so only the version stamp changes. */
export const roleDomainMigration: KvMigration = { fromVersion: 1, prepare: () => [] }

const handoffReceipt = z.strictObject({ expected: assignmentSchema, successor: memberRef, result: assignmentSchema })

/** Assignment history and atomic handoff receipts; records are keyed by {@link assignmentKey}. */
export const assignmentDomainSpec = defineDomain({
  name: 'assignment',
  version: 1,
  layout: 'single',
  tables: {
    records: domainTable<string, Assignment>(assignmentSchema),
    handoff_receipts: domainTable(handoffReceipt),
  },
})

/** Decision domain. Its only table is `records`, keyed by decision id. */
export const decisionRecordDomainSpec = defineDomain({
  name: 'decision_record',
  version: 1,
  layout: 'single',
  tables: {
    records: domainTable<DecisionRecordId, DecisionRecord>(decisionRecordSchema),
  },
})

/**
 * Storage key of one assignment. The key distinguishes successive assignments of one role.
 * @param roleId - role that was filled.
 * @param since - epoch milliseconds when the assignment started.
 * @returns the key, unique for that role and start time.
 */
export function assignmentKey(roleId: RoleId, since: number): string {
  return `${roleId}:${String(since)}`
}
