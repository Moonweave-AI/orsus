/** Stable verification targets, frozen source cases, and retained execution admissions. */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identity of a project milestone or final delivery verification target. */
export type VerificationTargetId = Branded<'VerificationTargetId'>
/**
 * Brand a domain-admitted target identity.
 * @param value - Stored identity.
 * @returns nominal identity.
 */
export const VerificationTargetId = brandString<VerificationTargetId>
/** Identity of one frozen verification source and policy version. */
export type VerificationCaseId = Branded<'VerificationCaseId'>
/**
 * Brand a domain-admitted case identity.
 * @param value - Stored identity.
 * @returns nominal identity.
 */
export const VerificationCaseId = brandString<VerificationCaseId>
/** Identity of an idempotent project execution attachment. */
export type VerificationAttachmentId = Branded<'VerificationAttachmentId'>
/**
 * Brand a stored attachment identity.
 * @param value - Stored identity.
 * @returns nominal identity.
 */
export const VerificationAttachmentId = brandString<VerificationAttachmentId>
/** Identity of one bounded verification execution admission. */
export type VerificationAttemptId = Branded<'VerificationAttemptId'>
/**
 * Brand a stored attempt identity.
 * @param value - Stored identity.
 * @returns nominal identity.
 */
export const VerificationAttemptId = brandString<VerificationAttemptId>

const id = z.string().min(1)
/** Exact source revision retained by a verification case. */
export const verificationPin = z.object({ pageId: id, revisionId: id })
/** Source specification; report corrections do not change this case identity. */
export const verificationCaseSpec = z.object({
  planVersion: z.number().int().positive(),
  agreement: z.object({ objective: z.string(), acceptanceCriteria: z.array(z.string()), expectedOutputs: z.array(z.string()) }),
  assigneeAgentId: id,
  policyScope: id,
  inputs: z.array(verificationPin),
  dependencies: z.array(z.object({ taskId: id, requires: z.enum(['accepted', 'submitted']) })),
  sourceEvidence: z.array(z.object({ taskId: id, runId: id, candidateId: id.nullable(), requirementDigest: id,
    artifacts: z.array(z.object({ pageId: id, revisionId: id, digest: z.string().nullable(), mediaType: z.string() })),
    reviewedInputs: z.array(verificationPin) })),
  sourceDigest: id,
  deliveryBaselineId: id.nullable(),
  instruction: z.string().default(''),
})
/** Validated immutable verification specification. */
export type VerificationCaseSpec = z.infer<typeof verificationCaseSpec>
/** One stable report/task page; old task pages remain readable historical aliases. */
export const verificationTargetRecord = z.object({ projectId: id, spaceId: id,
  kind: z.enum(['milestone', 'delivery']), milestoneId: id.nullable(), pageId: id,
  currentCaseId: id.transform(VerificationCaseId).nullable(), createdAt: z.string() })
/** Frozen case requirements, authority scope and cumulative producer budget. */
export const verificationCaseRecord = z.object({ targetId: id.transform(VerificationTargetId), taskId: id,
  spec: verificationCaseSpec.nullable(), legacyPlanVersion: z.number().int().positive().nullable(),
  legacyDecisionId: id.nullable(), maxAttempts: z.number().int().positive(),
  createdAt: z.string() })
/** Exact allocation result and cancellation state, committed with the target and case. */
export const verificationAttachmentRecord = z.object({ projectRunId: id, projectId: id, actorId: id, requestId: id,
  targetId: id.transform(VerificationTargetId), caseId: id.transform(VerificationCaseId), taskId: id,
  state: z.enum(['active', 'superseded', 'cancelled', 'completed']), createdAt: z.string() })
/** A reservation consumes one slot even when its outcome needs inspection. */
export const verificationAttemptRecord = z.object({ caseId: id.transform(VerificationCaseId), projectRunId: id,
  actorId: id, requestId: id, runId: id.nullable(), createdAt: z.string() })
/** Historical task membership; classification never depends on a title. */
export const verificationAliasRecord = z.object({ targetId: id.transform(VerificationTargetId),
  caseId: id.transform(VerificationCaseId), projectRunId: id, planVersion: z.number().int().positive() })
/** Immutable case-owned result; working task selections never retarget historical report references. */
export const verificationResultRecord = z.object({ caseId: id.transform(VerificationCaseId), decisionId: id,
  runId: id, candidateId: id.nullable(), reportRefs: z.array(verificationPin), acceptedAt: z.string() })

/** Stored target fields. */
export type VerificationTargetRecord = z.infer<typeof verificationTargetRecord>
/** Stored case fields. */
export type VerificationCaseRecord = z.infer<typeof verificationCaseRecord>
/** Stored project attachment fields. */
export type VerificationAttachmentRecord = z.infer<typeof verificationAttachmentRecord>
/** Stored producer admission fields. */
export type VerificationAttemptRecord = z.infer<typeof verificationAttemptRecord>
