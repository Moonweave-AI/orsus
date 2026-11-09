/**
 * Durable form of residents: record schemas and the `resident` storage domain.
 * The domain holds its tables in one unit because the charter amendment writes
 * a charter revision and the resident record in one transaction, and a
 * transaction cannot span domains.
 * @module @moonweaveai/dsh-experimental-resident/src/schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/dsh-session'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { ForgetRequestId, type ForgetRequest } from './memory-link.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import { residentThreadRecordSchema } from './threads-schema.ts'
import { ACTION_CLASSES, DUTY_KINDS, DUTY_OUTPUTS, DutyId, ResidentId } from './types.ts'
import type {
  ActionClass, ApprovalRecord, AutonomyLevel, BudgetPolicy, Charter, CronWindow, DutySpec, KpiBinding, MemberRef, PageRef,
  RoleRef, ScopeGrant, ScopeRef, SkillRef, TopicKeyRule, TriggerSpec,
} from './types.ts'

const residentId = z.string().min(1).transform(value => ResidentId(value))
const epochMs = z.number().int().nonnegative()
const count = z.number().int().nonnegative()

const autonomyLevel: z.ZodType<AutonomyLevel> = z.union([
  z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4),
])

const memberRef: z.ZodType<MemberRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const scopeRef: z.ZodType<ScopeRef> = z.object({
  kind: z.enum(['space-page', 'project-object']),
  id: z.string().min(1),
})

const scopeGrant: z.ZodType<ScopeGrant> = z.object({ scope: scopeRef, access: z.enum(['read', 'write']) })

const roleRef: z.ZodType<RoleRef> = z.object({ title: z.string().min(1), roleId: z.string().min(1).optional() })

const budgetPolicy: z.ZodType<BudgetPolicy> = z.object({
  dailyTokenLimit: count.optional(),
  dailyCostLimitUsd: z.number().nonnegative().optional(),
})

const cronWindow: z.ZodType<CronWindow> = z.object({
  cron: z.string().min(1),
  durationMinutes: z.number().int().min(1),
  timeZone: z.string().min(1).optional(),
})

const pageRef: z.ZodType<PageRef> = z.object({ spaceId: z.string().min(1), pageId: z.string().min(1) })

const kpiBinding: z.ZodType<KpiBinding> = z.object({
  metric: z.string().min(1),
  target: z.number().optional(),
})

const skillRef: z.ZodType<SkillRef> = z.object({ skill: z.string().min(1) })

const triggerSpec: z.ZodType<TriggerSpec> = z.object({
  kind: z.string().min(1),
  config: z.record(z.string(), z.json()),
})

const topicKeyRule: z.ZodType<TopicKeyRule> = z.object({ template: z.string().min(1) })

const dutySpec: z.ZodType<DutySpec> = z.object({
  id: z.string().min(1).transform(value => DutyId(value)),
  kind: z.enum(DUTY_KINDS),
  triggers: z.array(triggerSpec),
  procedure: z.union([skillRef, z.string().min(1)]),
  output: z.enum(DUTY_OUTPUTS),
  autonomy: autonomyLevel,
  topicKey: topicKeyRule,
  cooldownMs: count,
  maxActivationsPerDay: count,
  responseDeadlineMs: count.optional(),
})

const autonomyMatrix = z.object(
  Object.fromEntries(ACTION_CLASSES.map(action => [action, autonomyLevel])) as Record<ActionClass, typeof autonomyLevel>,
)

/** Stored charter, one per revision. */
export const charterSchema: z.ZodType<Charter> = z.object({
  residentId,
  revision: z.number().int().min(1),
  role: roleRef,
  purpose: z.string(),
  domains: z.array(scopeRef),
  accountabilities: z.array(z.string()),
  duties: z.array(dutySpec),
  autonomy: autonomyMatrix,
  budget: budgetPolicy,
  scopes: z.array(scopeGrant),
  escalation: z.array(memberRef),
  quietHours: z.array(cronWindow),
  presetId: z.string().min(1),
  personaPage: pageRef,
  kpis: z.array(kpiBinding),
})

/** Stored human approval. */
export const approvalRecordSchema: z.ZodType<ApprovalRecord> = z.object({
  kind: z.literal('human'),
  principal: z.string().min(1),
  at: epochMs,
  requestId: z.string().min(1),
})

/** Stored resident record; its current charter is the revision record named by `charterRevision`. */
export const residentRecordSchema = z.object({
  id: residentId,
  name: z.string().min(1),
  state: z.enum(['probation', 'active', 'dormant', 'archived']),
  charterRevision: z.number().int().min(1),
  createdAt: epochMs,
  archivedAt: epochMs.optional(),
  archivedBy: approvalRecordSchema.optional(),
}).refine(
  record => (record.archivedAt !== undefined) === (record.state === 'archived'),
  { message: 'archivedAt must be present exactly when state is archived', path: ['archivedAt'] },
).refine(
  record => (record.archivedBy !== undefined) === (record.state === 'archived'),
  { message: 'archivedBy must be present exactly when state is archived', path: ['archivedBy'] },
)

/** One stored resident. */
export type ResidentRecord = z.infer<typeof residentRecordSchema>

/** Stored charter revision. Records are appended and never rewritten. */
export const charterRevisionRecordSchema = z.object({
  residentId,
  revision: z.number().int().min(1),
  charter: charterSchema,
  approvedBy: approvalRecordSchema.optional(),
  createdAt: epochMs,
}).refine(
  record => record.charter.residentId === record.residentId && record.charter.revision === record.revision,
  { message: 'charter must carry the record\'s resident id and revision', path: ['charter'] },
)

/** One stored charter revision. */
export type CharterRevisionRecord = z.infer<typeof charterRevisionRecordSchema>

/**
 * Storage key of a charter revision.
 * @param id - owning resident.
 * @param revision - revision number, starting at 1.
 * @returns the key of that revision in the `charter_revisions` table.
 */
export function charterRevisionKey(id: ResidentId, revision: number): string {
  return `${id}:${revision}`
}

const pendingForgetRequest: z.ZodType<ForgetRequest & { readonly id: ForgetRequestId }> = z.object({
  id: z.string().min(1).transform(ForgetRequestId),
  resident: residentId,
  fact: z.string().min(1).transform(FactId),
  reason: z.string().min(1),
  source: z.object({ session: z.string().min(1).transform(SessionId), seq: count }),
})

/**
 * The `resident` domain: `residents` keyed by resident id, append-only
 * `charter_revisions` keyed by {@link charterRevisionKey}, and
 * `resident_thread` keyed by the thread's Session id, and pending forget requests keyed by resident and fact.
 */
export const residentDomainSpec = defineDomain({
  name: 'resident',
  version: 1,
  tables: {
    residents: domainTable<ResidentId, ResidentRecord>(residentRecordSchema),
    charter_revisions: domainTable<string, CharterRevisionRecord>(charterRevisionRecordSchema),
    resident_thread: domainTable<SessionId, ResidentThreadRecord>(residentThreadRecordSchema),
    pending_forget_requests: domainTable<string, z.infer<typeof pendingForgetRequest>>(pendingForgetRequest),
  },
})
