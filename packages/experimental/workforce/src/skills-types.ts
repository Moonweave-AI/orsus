/**
 * Skill promotion vocabulary and the `ctx.skillPromotions` Service Definition.
 * A resident's authored or acquired skill stays withheld until a live probation run passes and the owner approves.
 * @module @moonweaveai/dsh-experimental-workforce/skills-types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { MemberRef, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { RoleTemplateId } from './assembly-types.ts'

/** Identifies one skill line: one name inside one role template. */
export type SkillLineId = Branded<'SkillLineId'>

/**
 * Brand a skill line id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function SkillLineId(value: string): SkillLineId {
  return brandString<SkillLineId>(value)
}

/** Identifies one logged decision. */
export type SkillDecisionId = Branded<'SkillDecisionId'>

/**
 * Brand a skill decision id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function SkillDecisionId(value: string): SkillDecisionId {
  return brandString<SkillDecisionId>(value)
}

/** Identifies one revocation or demotion request. */
export type SkillChangeId = Branded<'SkillChangeId'>

/**
 * Brand a skill change id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function SkillChangeId(value: string): SkillChangeId {
  return brandString<SkillChangeId>(value)
}

/** Whether the resident wrote the skill or acquired it. */
export const SKILL_ORIGINS = ['authored', 'acquired'] as const

/** Origin of a submitted skill. */
export type SkillOrigin = (typeof SKILL_ORIGINS)[number]

/** Stored lifecycle of one skill line. */
export const SKILL_STATUSES = [
  'candidate', 'pending-promotion', 'applying', 'shared', 'rejected', 'demoted', 'revoked',
] as const

/** Lifecycle of one skill line. */
export type SkillStatus = (typeof SKILL_STATUSES)[number]

/** How an owner decision changes a shared skill. */
export const SKILL_CHANGE_KINDS = ['revoke', 'demote'] as const

/** Revocation removes shared use. Demotion returns the skill to the candidate area. */
export type SkillChangeKind = (typeof SKILL_CHANGE_KINDS)[number]

/** Stored state of an owner change request. */
export const SKILL_CHANGE_STATUSES = ['requesting', 'pending', 'applying', 'applied', 'rejected'] as const

/**
 * State of one revocation or demotion request. `requesting` is stored before the owner approval is posted,
 * so a retry finds the approval it already posted instead of posting another.
 */
export type SkillChangeStatus = (typeof SKILL_CHANGE_STATUSES)[number]

/** Model mode of a stored evaluation. */
export const SKILL_EVAL_MODES = ['replay', 'live', 'record'] as const

/** Mode recorded on an evaluation. */
export type SkillEvalMode = (typeof SKILL_EVAL_MODES)[number]

/** Kinds of changelog rows. */
export const SKILL_CHANGELOG_KINDS = ['promoted', 'revoked', 'demoted'] as const

/** What a changelog row records. */
export type SkillChangelogKind = (typeof SKILL_CHANGELOG_KINDS)[number]

/** Kinds of append-only decisions. */
export const SKILL_DECISION_KINDS = [
  'submitted', 'evaluated', 'promotion-requested', 'promoted', 'promotion-rejected', 'promotion-expired',
  'revocation-requested', 'revoked', 'revocation-rejected', 'revocation-expired',
  'demotion-requested', 'demoted', 'demotion-rejected', 'demotion-expired',
] as const

/** One logged decision kind. */
export type SkillDecisionKind = (typeof SKILL_DECISION_KINDS)[number]

/** Who recorded a decision. */
export type SkillActor = MemberRef | { readonly kind: 'system' }

/** One failed attempt inside an inconclusive evaluation. */
export interface SkillAttempt {
  readonly taskId: string
  readonly code: string
  readonly message: string
}

/**
 * Immutable candidate handed to probation execution. The execution provider must make exactly these
 * bytes available to the resident for the run; the digest ties the evaluation to the later approval.
 */
export interface SkillCandidateArtifact {
  readonly name: string
  readonly revision: number
  /** Canonical SKILL.md text. */
  readonly markdown: string
  /** Lowercase SHA-256 hexadecimal digest of `markdown`. */
  readonly sha256: string
}

/** Digest and revision of the candidate an evaluation ran, plus the evidence contract version. */
export interface SkillEvidenceBinding {
  /** Draft revision that was evaluated. */
  readonly candidateRevision: number
  /** SHA-256 of the evaluated SKILL.md bytes. */
  readonly candidateSha256: string
  /** Version of the probation evidence mapping that produced the facts. A different version is not promotable. */
  readonly evidenceVersion: number
}

/** Concluded or inconclusive probation result for one skill. */
export type SkillEvaluation = SkillEvidenceBinding & ({
  readonly status: 'concluded'
  readonly mode: SkillEvalMode
  readonly at: number
  readonly taskIds: readonly string[]
  readonly score: number
  readonly mustFailed: boolean
  readonly incomplete: boolean
} | {
  readonly status: 'inconclusive'
  readonly mode: SkillEvalMode
  readonly at: number
  readonly taskIds: readonly string[]
  readonly taskId: string
  readonly attempts: readonly SkillAttempt[]
})

/** Template version a settlement is writing. */
export interface SkillApplyIntent {
  readonly kind: 'promote' | SkillChangeKind
  readonly templateId: RoleTemplateId
  readonly templateVersion: number
  readonly skills: readonly string[]
}

/** One skill name inside one role template, from draft through shared use. */
export interface SkillLine {
  readonly id: SkillLineId
  readonly templateId: RoleTemplateId
  readonly residentId: ResidentId
  readonly circleId: CircleId
  readonly origin: SkillOrigin
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
  readonly body: string
  /** Canonical SKILL.md stored for this draft. */
  readonly markdown: string
  readonly draftRevision: number
  readonly status: SkillStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly evaluation?: SkillEvaluation | undefined
  /** Score of the latest promoted version. Later promotions must reach it. */
  readonly floorScore?: number | undefined
  /** Latest promoted skill version. Absent before the first promotion. */
  readonly sharedVersion?: number | undefined
  /** Digest the owner was asked to approve. Settlement refuses any other bytes. */
  readonly promotionSha256?: string | undefined
  /** Digest of the bytes that were approved and shared. The loader serves only bytes with this digest. */
  readonly sharedSha256?: string | undefined
  /** Identity stored before an approval is posted; the inbox item carries it in `basis.trigger`. */
  readonly requestId?: string | undefined
  readonly inboxItemId?: string | undefined
  readonly intent?: SkillApplyIntent | undefined
  readonly changeId?: SkillChangeId | undefined
}

/** Fields of a new or replacement draft. */
export interface SkillSubmission {
  readonly templateId: RoleTemplateId
  readonly residentId: ResidentId
  readonly circleId: CircleId
  readonly origin: SkillOrigin
  /** SKILL.md text: YAML frontmatter plus the instruction body. */
  readonly markdown: string
}

/** One owner request to revoke or demote a shared skill. */
export interface SkillChange {
  readonly id: SkillChangeId
  readonly lineId: SkillLineId
  readonly templateId: RoleTemplateId
  readonly name: string
  readonly kind: SkillChangeKind
  readonly reason: string
  readonly status: SkillChangeStatus
  /** Absent while `requesting`. */
  readonly inboxItemId?: string | undefined
  readonly requestedBy: MemberRef
  readonly at: number
  readonly intent?: SkillApplyIntent | undefined
}

/** Append-only decision. */
export interface SkillDecision {
  readonly id: SkillDecisionId
  readonly subjectId: string
  readonly kind: SkillDecisionKind
  readonly at: number
  readonly actor: SkillActor
  readonly note: string
  readonly score?: number | undefined
}

/** Version history of a shared skill. */
export interface SkillChangelogEntry {
  readonly id: string
  readonly templateId: RoleTemplateId
  readonly name: string
  readonly version: number
  readonly kind: SkillChangelogKind
  readonly at: number
  readonly templateVersion: number
  readonly note: string
  readonly score?: number | undefined
  readonly previousScore?: number | undefined
  /** Digest of the approved bytes, on `promoted` rows. */
  readonly sha256?: string | undefined
}

/** A shared skill whose stored bytes match the digest the owner approved. */
export interface ApprovedSkill {
  readonly templateId: RoleTemplateId
  readonly name: string
  readonly description: string
  /** Canonical SKILL.md text, byte-identical to the evaluated and approved draft. */
  readonly markdown: string
  /** Instruction body of `markdown`. */
  readonly body: string
  readonly sha256: string
  readonly version: number
  /** Epoch milliseconds of the promotion. */
  readonly promotedAt: number
}

/** What a skill loader must enforce for the skills this service governs. */
export interface SkillVisibility {
  /** Shared skills with verified bytes. A name may appear once; the latest promotion wins across templates. */
  readonly approved: readonly ApprovedSkill[]
  /** Names that have a line here and no approved copy. Every provider must stop resolving them. */
  readonly withheld: readonly string[]
}

/**
 * Skill promotion Service Definition.
 * Candidates are withheld. Shared names are the only names this service treats as workforce skills.
 */
export interface SkillPromotionService {
  /**
   * Store a SKILL.md draft in the template's candidate area. A shared line must be demoted before replacement.
   * Revoked, demoted, rejected, and candidate lines accept a new draft. The new draft is withheld.
   * @param input - template, resident, origin, and SKILL.md text.
   * @returns the stored line.
   * @throws SkillPromotionError `invalid-draft` when the markdown violates the skill file rules.
   * @throws SkillPromotionError `template` when the template is missing.
   * @throws SkillPromotionError `limit` when the stored line limit is reached.
   * @throws SkillPromotionError `state` when the line is shared, pending, or applying.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  submit(input: SkillSubmission): Promise<SkillLine>

  /**
   * Read one line.
   * @param id - line to read.
   * @returns the line, or `undefined` when none has that id.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  line(id: SkillLineId): SkillLine | undefined

  /**
   * Read the lines of one template, ordered by skill name.
   * @param templateId - template whose lines to read.
   * @returns the lines.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  lines(templateId: RoleTemplateId): readonly SkillLine[]

  /**
   * Run the probation runner on the tasks whose tags intersect this skill.
   * Stores the evaluation and does not promote. An empty corpus is stored as inconclusive and then rejected.
   * The execution provider receives the immutable candidate (name, revision, markdown, SHA-256) and must run
   * the resident with exactly those bytes. The stored evaluation records the digest and the evidence version.
   * @param id - candidate, rejected, or demoted line.
   * @returns the line with the stored evaluation when the run finishes.
   * @throws SkillPromotionError `corpus` when no task exercises the skill. The inconclusive evaluation is stored.
   * @throws SkillPromotionError `not-found` when the id is unknown.
   * @throws SkillPromotionError `state` when the line cannot be evaluated.
   * @throws SkillPromotionError `template` when the template is missing.
   * @throws SkillPromotionError `evaluation` when execution fails outside a graded attempt.
   * @throws SkillPromotionError `closed` when the service is closed or the run is cancelled.
   */
  evaluate(id: SkillLineId): Promise<SkillLine>

  /**
   * Post an owner approval to share a line whose latest evaluation passes the promotion rule.
   * An open approval for this draft is returned again.
   * @param id - line to promote.
   * @param by - member who asks.
   * @returns the line in `pending-promotion`.
   * A retry after a failed write reuses the stored request identity and adopts the inbox item already posted.
   * @throws SkillPromotionError `not-promotable` when the evaluation does not pass or ran other bytes than the draft.
   * @throws SkillPromotionError `state` when the line is not ready or a change is open.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  requestPromotion(id: SkillLineId, by: MemberRef): Promise<SkillLine>

  /**
   * Adopt the owner's inbox decision. Approval registers the next template version and a skill version.
   * An already shared line is returned unchanged. Repeat after `commit-unknown`.
   * @param id - line whose approval to settle.
   * @returns the line after the decision.
   * @throws SkillPromotionError `approval` when the owner has not approved. Expiry returns the line to `candidate`.
   * @throws SkillPromotionError `state` when no approval is in flight and the line is not shared.
   * @throws SkillPromotionError `commit-unknown` when the template write must be reconciled by repeating this call.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  settlePromotion(id: SkillLineId): Promise<SkillLine>

  /**
   * Post an owner approval to revoke or demote a shared skill.
   * @param id - shared line.
   * @param kind - `revoke` or `demote`.
   * @param reason - why the skill should leave shared use. Pressure wording is rejected by the inbox.
   * @param by - member who asks.
   * A retry of an identical request that failed after the identity was stored completes it without a second approval.
   * @returns the stored request.
   * @throws SkillPromotionError `invalid-draft` when the reason is empty or too long.
   * @throws SkillPromotionError `state` when the line is not shared or a request is already open.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  requestChange(id: SkillLineId, kind: SkillChangeKind, reason: string, by: MemberRef): Promise<SkillChange>

  /**
   * Adopt the owner's decision on a revocation or demotion. Repeat after `commit-unknown`.
   * @param id - change to settle.
   * @returns the change after the decision.
   * @throws SkillPromotionError `approval` when the owner has not decided. Expiry rejects the change and leaves the skill shared.
   * @throws SkillPromotionError `not-found` when the id is unknown.
   * @throws SkillPromotionError `commit-unknown` when the template write must be reconciled by repeating this call.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  settleChange(id: SkillChangeId): Promise<SkillChange>

  /**
   * Names currently shared for one template.
   * @param templateId - template to read.
   * @returns shared skill names, ordered by name.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  shared(templateId: RoleTemplateId): readonly string[]

  /**
   * Names submitted here that must not be loaded. Every line that is not `shared` is included.
   * @param templateId - template to read.
   * @returns withheld skill names, ordered by name.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  withheld(templateId: RoleTemplateId): readonly string[]

  /**
   * Everything a loader needs to enforce withholding, revocation, and approved bytes across all templates.
   * @returns approved skills with verified digests and the names that must not resolve.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  visibility(): SkillVisibility

  /**
   * Observe every committed change to a line or change request, for a loader that caches {@link visibility}.
   * @param listener - called after each committed write; must not throw.
   * @returns disposer that removes the listener.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  onChange(listener: () => void): () => void

  /**
   * Read the changelog of one skill, oldest version first.
   * @param templateId - template that holds the skill.
   * @param name - skill name.
   * @returns the entries.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  changelog(templateId: RoleTemplateId, name: string): readonly SkillChangelogEntry[]

  /**
   * Read the decisions of one line or change, oldest first.
   * @param subjectId - line id or change id.
   * @returns the decisions.
   * @throws SkillPromotionError `closed` when the service is closed.
   */
  decisions(subjectId: string): readonly SkillDecision[]
}
