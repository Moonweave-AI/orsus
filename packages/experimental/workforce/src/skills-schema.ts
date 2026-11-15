/**
 * Stored-record schemas and the `skill_promotion` domain.
 * @module @moonweaveai/dsh-experimental-workforce/skills-schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { RoleTemplateId } from './assembly-types.ts'
import {
  SKILL_CHANGELOG_KINDS, SKILL_CHANGE_KINDS, SKILL_CHANGE_STATUSES, SKILL_DECISION_KINDS, SKILL_EVAL_MODES,
  SKILL_ORIGINS, SKILL_STATUSES, SkillChangeId, SkillDecisionId, SkillLineId,
} from './skills-types.ts'
import type {
  SkillApplyIntent, SkillChange, SkillChangelogEntry, SkillDecision, SkillEvaluation, SkillLine,
} from './skills-types.ts'

const epochMs = z.number().int().nonnegative()
const text = z.string().min(1)
const lineId = text.transform(value => SkillLineId(value))
const decisionId = text.transform(value => SkillDecisionId(value))
const changeId = text.transform(value => SkillChangeId(value))
const templateId = text.transform(value => RoleTemplateId(value))
const residentId = text.transform(value => ResidentId(value))
const circleId = text.transform(value => CircleId(value))

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: text }).strict(),
  z.object({ kind: z.literal('agent'), resident: residentId }).strict(),
])

const actor = z.union([memberRef, z.object({ kind: z.literal('system') }).strict()])

const attempt = z.object({ taskId: text, code: text, message: text }).strict()

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u)
const binding = {
  candidateRevision: z.number().int().positive(),
  candidateSha256: sha256,
  evidenceVersion: z.number().int().positive(),
}

const evaluation: z.ZodType<SkillEvaluation> = z.discriminatedUnion('status', [
  z.object({
    ...binding,
    status: z.literal('concluded'),
    mode: z.enum(SKILL_EVAL_MODES),
    at: epochMs,
    taskIds: z.array(text),
    score: z.number().min(0).max(1),
    mustFailed: z.boolean(),
    incomplete: z.boolean(),
  }).strict(),
  z.object({
    ...binding,
    status: z.literal('inconclusive'),
    mode: z.enum(SKILL_EVAL_MODES),
    at: epochMs,
    taskIds: z.array(text),
    taskId: text,
    attempts: z.array(attempt).min(1),
  }).strict(),
])

const intent: z.ZodType<SkillApplyIntent> = z.object({
  kind: z.enum(['promote', 'revoke', 'demote']),
  templateId,
  templateVersion: z.number().int().positive(),
  skills: z.array(text),
}).strict()

/** Schema of a stored {@link SkillLine}. */
export const skillLineSchema: z.ZodType<SkillLine> = z.object({
  id: lineId,
  templateId,
  residentId,
  circleId,
  origin: z.enum(SKILL_ORIGINS),
  name: text,
  description: text,
  tags: z.array(text),
  body: text,
  markdown: text,
  draftRevision: z.number().int().positive(),
  status: z.enum(SKILL_STATUSES),
  createdAt: epochMs,
  updatedAt: epochMs,
  evaluation: evaluation.optional(),
  floorScore: z.number().min(0).max(1).optional(),
  sharedVersion: z.number().int().positive().optional(),
  promotionSha256: sha256.optional(),
  sharedSha256: sha256.optional(),
  requestId: text.optional(),
  inboxItemId: text.optional(),
  intent: intent.optional(),
  changeId: changeId.optional(),
}).strict()

/** Schema of a stored {@link SkillChange}. */
export const skillChangeSchema: z.ZodType<SkillChange> = z.object({
  id: changeId,
  lineId,
  templateId,
  name: text,
  kind: z.enum(SKILL_CHANGE_KINDS),
  reason: text,
  status: z.enum(SKILL_CHANGE_STATUSES),
  inboxItemId: text.optional(),
  requestedBy: memberRef,
  at: epochMs,
  intent: intent.optional(),
}).strict()

/** Schema of a stored {@link SkillDecision}. */
export const skillDecisionSchema: z.ZodType<SkillDecision> = z.object({
  id: decisionId,
  subjectId: text,
  kind: z.enum(SKILL_DECISION_KINDS),
  at: epochMs,
  actor,
  note: text,
  score: z.number().min(0).max(1).optional(),
}).strict()

/** Schema of a stored {@link SkillChangelogEntry}. */
export const skillChangelogSchema: z.ZodType<SkillChangelogEntry> = z.object({
  id: text,
  templateId,
  name: text,
  version: z.number().int().positive(),
  kind: z.enum(SKILL_CHANGELOG_KINDS),
  at: epochMs,
  templateVersion: z.number().int().positive(),
  note: text,
  score: z.number().min(0).max(1).optional(),
  previousScore: z.number().min(0).max(1).optional(),
  sha256: sha256.optional(),
}).strict()

/** Skill promotion domain: lines, decisions, change requests, and changelog entries. */
export const skillPromotionDomainSpec = defineDomain({
  name: 'skill_promotion',
  version: 1,
  layout: 'single',
  tables: {
    lines: domainTable<SkillLineId, SkillLine>(skillLineSchema),
    decisions: domainTable<SkillDecisionId, SkillDecision>(skillDecisionSchema),
    changes: domainTable<SkillChangeId, SkillChange>(skillChangeSchema),
    changelog: domainTable<string, SkillChangelogEntry>(skillChangelogSchema),
  },
})

/**
 * Storage key of one changelog row.
 * @param templateId - template that holds the skill.
 * @param name - skill name.
 * @param version - skill version the row describes.
 * @param kind - promoted, revoked, or demoted.
 * @returns the key. Versions of one skill sort by the padded version.
 */
export function changelogKey(templateId: RoleTemplateId, name: string, version: number, kind: string): string {
  return `${templateId}\u0000${name}\u0000${String(version).padStart(6, '0')}\u0000${kind}`
}
