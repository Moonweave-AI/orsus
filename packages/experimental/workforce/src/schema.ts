/**
 * Stored-record schemas and the `requisition` and `workforce_record` domains.
 * @module @moonweaveai/dsh-experimental-workforce/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { CircleId, RoleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { agentCapabilityConfigSchema } from '@moonweaveai/dsh-experimental-resident'
import {
  OFFBOARDING_REASON_KINDS, PROPOSAL_STATES, REQUISITION_KINDS, REVIEW_OUTCOMES, RequisitionId, SIGNAL_KINDS,
  WORKFORCE_STATES, WorkforceProposalId,
} from './types.ts'
import type { Requisition, WorkforceProposal, WorkforceRecord, WorkforceSignal } from './types.ts'

const epochMs = z.number().int().nonnegative()
const text = z.string().min(1)
const requisitionId = text.transform(value => RequisitionId(value))
const proposalId = text.transform(value => WorkforceProposalId(value))
const circleId = text.transform(value => CircleId(value))
const residentId = text.transform(value => ResidentId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: text }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const actor = z.union([memberRef, z.object({ kind: z.literal('system') })])

const scopeGrant = z.object({
  scope: z.object({ kind: z.enum(['space-page', 'project-object']), id: text }),
  access: z.enum(['read', 'write']),
})

const budget = z.object({
  dailyTokenLimit: z.number().int().positive().optional(),
  dailyCostLimitUsd: z.number().positive().optional(),
})

/** Draft fields shared by requisitions as stored; `signalId` is only an input and is not stored here. */
export const requisitionContent = {
  capabilities: agentCapabilityConfigSchema.optional(),
  portableImport: z.object({
    entryKey: z.string().regex(/^[a-f0-9]{64}:[0-9]+$/u),
    residentName: z.string().trim().min(1).max(200),
  }).optional(),
  role: text,
  circleId,
  purpose: text,
  accountabilities: z.array(text),
  skills: z.array(text),
  tools: z.array(text),
  credentials: z.array(text).optional(),
  scopes: z.array(scopeGrant),
  kpis: z.array(z.object({ metric: text, target: z.number().optional() })),
  budget,
  justification: text,
  kind: z.enum(REQUISITION_KINDS),
  probationDays: z.number().int().positive().optional(),
  expiresAt: epochMs.optional(),
  reviewer: residentId.optional(),
} as const

const requisitionFields = {
  ...requisitionContent,
  id: requisitionId,
  draftedBy: memberRef,
  revision: z.number().int().positive(),
  createdAt: epochMs,
  request: z.object({ revision: z.number().int().positive(), inboxItemId: text }),
} as const

const requisitionApproval = z.object({
  decision: z.enum(['approved', 'rejected']),
  by: memberRef,
  note: z.string().optional(),
  at: epochMs,
  inboxItemId: text.optional(),
  revision: z.number().int().positive(),
})

/** Schema of a stored {@link Requisition}. */
export const requisitionSchema: z.ZodType<Requisition> = z.union([
  z.object({ ...requisitionFields, state: z.literal('requisition'), approval: z.undefined().optional() }),
  z.object({
    ...requisitionFields, state: z.enum(['rejected', 'assembly']), approval: requisitionApproval,
    cancellation: z.object({ at: epochMs, reason: text }).optional(),
  }),
]).refine(row => (row.kind === 'temporary') === (row.expiresAt !== undefined), {
  message: 'expiresAt must be present exactly for temporary requisitions',
})

const transitionEntry = z.object({
  kind: z.literal('transition'),
  seq: z.number().int().positive(),
  from: z.enum(WORKFORCE_STATES),
  to: z.enum(WORKFORCE_STATES),
  at: epochMs,
  by: actor,
  note: z.string().optional(),
  approvalRequestId: text.optional(),
})

const probationExtendedEntry = z.object({
  kind: z.literal('probation-extended'),
  seq: z.number().int().positive(),
  at: epochMs,
  by: memberRef,
  before: epochMs,
  until: epochMs,
})

const probationImprovementEntry = z.object({
  kind: z.literal('probation-improvement'),
  seq: z.number().int().positive(),
  at: epochMs,
  by: memberRef,
  action: z.enum(['started', 'completed']),
})

const reviewEntry = z.object({
  kind: z.literal('review'),
  seq: z.number().int().positive(),
  period: text,
  outcome: z.enum(REVIEW_OUTCOMES),
  at: epochMs,
  note: z.string().optional(),
})

/** Schema of a stored {@link WorkforceRecord}. */
export const workforceRecordSchema: z.ZodType<WorkforceRecord> = z.object({
  residentId,
  roleId: text.transform(value => RoleId(value)).optional(),
  state: z.enum(['assembly', 'probation', 'active', 'improvement', 'dormant', 'offboarding', 'archived']),
  role: text,
  circleId,
  kind: z.enum(REQUISITION_KINDS),
  requisitionId,
  reviewer: residentId.optional(),
  expiresAt: epochMs.optional(),
  hiredAt: epochMs,
  since: epochMs,
  probationDeadlineAt: epochMs.optional(),
  probation: z.object({
    passRate: z.number().min(0).max(1),
    evaluated: z.number().int().positive(),
    safetyPassed: z.boolean().optional(),
    note: z.string().optional(),
    passed: z.boolean(),
    threshold: z.number().min(0).max(1),
  }).optional(),
  improvement: z.object({ targets: z.array(text).min(1), startedAt: epochMs, dueAt: epochMs.optional() }).optional(),
  history: z.array(z.discriminatedUnion('kind', [transitionEntry, reviewEntry, probationExtendedEntry, probationImprovementEntry])).min(1),
})

/** Schema of a stored {@link WorkforceProposal}. */
export const workforceProposalSchema: z.ZodType<WorkforceProposal> = z.object({
  id: proposalId,
  type: z.enum(['offboarding', 'rehire']),
  residentId,
  reason: z.object({ kind: z.enum(OFFBOARDING_REASON_KINDS), detail: text }),
  proposedBy: memberRef,
  inboxItemId: text,
  recordSeq: z.number().int().positive(),
  state: z.enum(PROPOSAL_STATES),
  createdAt: epochMs,
})

/** Schema of a stored {@link WorkforceSignal}. */
export const workforceSignalSchema: z.ZodType<WorkforceSignal> = z.object({
  id: text,
  kind: z.enum(SIGNAL_KINDS),
  circleId,
  detail: text,
  at: epochMs,
  state: z.enum(['open', 'drafted']),
  requisitionId: requisitionId.optional(),
})

/** One UTC day of measured circle load. */
export interface LoadDay {
  readonly circleId: CircleId
  /** UTC day number: epoch milliseconds divided by 86,400,000, rounded down. */
  readonly day: number
  /** Highest threads-per-member sample of the day. */
  readonly peak: number
}

/** Schema of a stored {@link LoadDay}. */
export const loadDaySchema: z.ZodType<LoadDay> = z.object({
  circleId,
  day: z.number().int().nonnegative(),
  peak: z.number().nonnegative(),
})

/** Requisition domain: requisitions, drafting signals, and daily circle load, which change together. */
export const requisitionDomainSpec = defineDomain({
  name: 'requisition',
  version: 2,
  layout: 'single',
  tables: {
    requisitions: domainTable<RequisitionId, Requisition>(requisitionSchema),
    signals: domainTable<string, WorkforceSignal>(workforceSignalSchema),
    load_days: domainTable<string, LoadDay>(loadDaySchema),
  },
})

/** Workforce record domain: resident lifecycles and their approval proposals, which change together. */
export const workforceRecordDomainSpec = defineDomain({
  name: 'workforce_record',
  version: 2,
  layout: 'single',
  tables: {
    records: domainTable<ResidentId, WorkforceRecord>(workforceRecordSchema),
    proposal_sessions: domainTable(z.object({ proposalId: z.string(), recipient: z.string(), sessionId: z.string() })),
    proposals: domainTable<WorkforceProposalId, WorkforceProposal>(workforceProposalSchema),
    assemblies: domainTable<RequisitionId, Requisition>(requisitionSchema),
    rehires: domainTable<WorkforceProposalId, WorkforceProposal>(workforceProposalSchema),
  },
})

/** Version 2 adds optional probation schedules and new review history entries. Existing rows remain valid. */
export const workforceProbationMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

/** Durable indexes for each authorized member's native requisition review Session. */
export const workforceReviewSessionDomainSpec = defineDomain({
  name: 'workforce_review_sessions',
  version: 1,
  layout: 'single',
  tables: {
    reviews: domainTable(z.object({ requisitionId, reviewer: text, sessionId: text })),
    session_keys: domainTable(z.object({ key: text })),
  },
})

/**
 * Storage key of one load day.
 * @param circle - circle measured.
 * @param day - UTC day number.
 * @returns the key; days of one circle sort in order.
 */
export function loadDayKey(circle: CircleId, day: number): string {
  return `${circle}:${String(day).padStart(8, '0')}`
}
