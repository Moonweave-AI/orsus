/**
 * Stored-record schema and the `experiment` domain: one trial per row, judged and kept without sharing a transaction
 * with the charter or the decision log.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-schema
 */

import { z } from 'zod'
import { charterPatchSchema } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentIdentityFields } from '@moonweaveai/dsh-experimental-resident'
import type { CharterPatch, SkillRef } from '@moonweaveai/dsh-experimental-resident/types'
import { CircleId, DecisionRecordId } from '@moonweaveai/dsh-experimental-org'
import { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { SCORECARD_METRICS } from './scorecard-types.ts'
import { ExperimentId } from './experiments-types.ts'
import type { Experiment } from './experiments-types.ts'

const epochMs = z.number().int().nonnegative()
const nameText = z.string().min(1).max(200).refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'control character')

function storedPatch(): z.ZodType<CharterPatch> {
  return z.unknown().transform((value, ctx) => {
    const parsed = charterPatchSchema.safeParse(value)
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', message: 'invalid charter patch' })
      return z.NEVER
    }
    return parsed.data
  })
}

const procedureSchema: z.ZodType<SkillRef | string> = z.union([
  z.object({ skill: z.string().min(1) }).strict(),
  z.string().min(1),
])

const subjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('charter'), a: storedPatch(), b: storedPatch(), baseline: storedPatch() }).strict(),
  z.object({ kind: z.literal('skill'), a: nameText, b: nameText, baseline: procedureSchema }).strict(),
])

const outcomeSchema = z.object({
  comparison: z.enum(['winner', 'tie', 'inconclusive']),
  kept: z.enum(['a', 'b', 'baseline']),
  reason: z.string().min(1),
  decisionId: z.string().min(1).transform(value => DecisionRecordId(value)).optional(),
  metrics: z.array(z.object({
    metric: z.enum(SCORECARD_METRICS),
    a: z.number().nonnegative().optional(),
    b: z.number().nonnegative().optional(),
    aSample: z.number().int().nonnegative().optional(),
    bSample: z.number().int().nonnegative().optional(),
  }).strict()),
}).strict()

const identitySchema: z.ZodType<ResidentIdentityFields> = z.object({
  name: z.string(),
  roleTitle: z.string().optional(),
  roleTitles: z.array(z.string()).optional(),
  purpose: z.string(),
  accountabilities: z.array(z.string()),
  duties: z.array(z.object({ kind: z.string(), summary: z.string() }).strict()),
  autonomy: z.string(),
  escalation: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('human'), principal: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('agent'), resident: z.string().min(1).transform(value => ResidentId(value)) }).strict(),
  ])),
  personaPage: z.object({ spaceId: z.string().min(1), pageId: z.string().min(1) }).strict(),
}).strict()

const assignmentSchema = z.object({
  triggerId: nameText,
  variant: z.enum(['a', 'b']),
  at: epochMs,
  appliedAt: epochMs.optional(),
  identity: identitySchema.optional(),
}).strict().transform(assignment => ({
  triggerId: assignment.triggerId,
  variant: assignment.variant,
  at: assignment.at,
  appliedAt: assignment.appliedAt ?? assignment.at,
  ...(assignment.identity === undefined ? {} : { identity: assignment.identity }),
}))

const approvalSchema = z.object({
  kind: z.literal('human'),
  principal: z.string().min(1),
  at: epochMs,
  requestId: z.string().min(1),
}).strict()

/** Schema of a stored {@link Experiment}. */
export const experimentTrialSchema: z.ZodType<Experiment> = z.object({
  id: z.string().min(1).transform(value => ExperimentId(value)),
  residentId: z.string().min(1).transform(value => ResidentId(value)),
  dutyId: z.string().min(1).transform(value => DutyId(value)),
  circleId: z.string().min(1).transform(value => CircleId(value)),
  subject: subjectSchema,
  approval: approvalSchema.optional(),
  startedAt: epochMs,
  endsAt: epochMs,
  state: z.enum(['running', 'settling', 'awaiting-approval', 'kept']),
  assignments: z.array(assignmentSchema),
  truncated: z.boolean(),
  outcome: outcomeSchema.optional(),
}).strict().superRefine((trial, ctx) => {
  if (trial.endsAt <= trial.startedAt) ctx.addIssue({ code: 'custom', message: 'endsAt must be after startedAt' })
  if (trial.state === 'running' && trial.outcome !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'a running trial has no outcome' })
  }
  if (trial.state !== 'running' && trial.outcome === undefined) {
    ctx.addIssue({ code: 'custom', message: 'a settled trial needs an outcome' })
  }
  if (trial.state === 'kept' && trial.outcome?.decisionId === undefined) {
    ctx.addIssue({ code: 'custom', message: 'a kept trial needs a decision id' })
  }
  const outcome = trial.outcome
  if (outcome !== undefined && outcome.comparison === 'winner' && outcome.kept === 'baseline') {
    ctx.addIssue({ code: 'custom', message: 'a winner names version a or b' })
  }
  if (outcome !== undefined && outcome.comparison !== 'winner' && outcome.kept !== 'baseline') {
    ctx.addIssue({ code: 'custom', message: 'a tie or an inconclusive trial keeps the starting charter' })
  }
})

/** Trial domain. One row changes at a time; charter amendments and decision records are other domains. */
export const experimentDomainSpec = defineDomain({
  name: 'experiment',
  version: 1,
  layout: 'single',
  tables: {
    trials: domainTable<ExperimentId, Experiment>(experimentTrialSchema),
  },
})
