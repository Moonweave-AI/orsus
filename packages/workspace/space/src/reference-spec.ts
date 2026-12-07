/** Canonical page relations, independently owned claims, and retained legacy identities. */
import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { VerificationCaseId } from './verification-records.ts'

/** Stable identity of one scoped, version-selecting page relation. */
export type ReferenceRelationId = Branded<'ReferenceRelationId'>
/** Stable identity of one independently owned relationship assertion. */
export type ReferenceClaimId = Branded<'ReferenceClaimId'>
/** Brand a canonical relation identity.
 * @param value - Persisted identity.
 * @returns Nominal relation identity.
 */
export const ReferenceRelationId = brandString<ReferenceRelationId>
/** Brand a retained claim identity.
 * @param value - Persisted identity.
 * @returns Nominal claim identity.
 */
export const ReferenceClaimId = brandString<ReferenceClaimId>
const id = z.string().min(1)

/** Legacy records remain immutable migration input; their identities resolve through explicit aliases. */
export const referenceRecord = z.object({ fromPageId: id, fromSpaceId: id.default(''), toPageId: id, toSpaceId: id.default(''),
  kind: z.enum(['cite', 'embed', 'input', 'output', 'source']).default('cite'), pin: id.default('head'),
  anchor: z.string().nullable().default(null), createdAt: z.string().default(''), createdBy: id.nullable().default(null) })

/** Exact relation identity; a head selector, different revision, scope, role or anchor remains distinct. */
export const referenceRelationRecord = referenceRecord.omit({ createdAt: true, createdBy: true }).extend({
  fromSpaceId: z.string(), toSpaceId: z.string(),
  anchorKind: z.enum(['legacy', 'block', 'content']).nullable().default(null),
  unresolvedLegacyId: id.optional(),
})

/** Ownership determines mutation rights; declaring an owner never establishes its authority. */
export const referenceOwner = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('declaration'), group: z.enum(['manual', 'task-input', 'task-output']), scopeId: id, principalId: id }),
  z.object({ kind: z.literal('run'), runId: id, taskId: id, role: z.enum(['input', 'artifact']) }),
  z.object({ kind: z.literal('acceptance'), decisionId: id, runId: id, taskId: id }),
  z.object({ kind: z.literal('body'), sourcePageId: id, sourceRevisionId: id, occurrenceId: id }),
  z.object({ kind: z.literal('verification-case'), caseId: id.transform(VerificationCaseId), taskId: id }),
  z.object({ kind: z.literal('legacy'), legacyId: id }),
])

/** Exact occurrence in persisted revision text; offsets count UTF-16 code units. */
export const referenceOccurrence = z.object({ sourceRevisionId: id, offset: z.number().int().nonnegative(),
  length: z.number().int().positive(), ordinal: z.number().int().nonnegative() })

/** One retained assertion; retraction never erases its ownership, occurrence or original attribution. */
export const referenceClaimRecord = z.object({ relationId: id.transform(ReferenceRelationId), owner: referenceOwner,
  occurrence: referenceOccurrence.nullable().default(null), legacyIds: z.array(id).default([]),
  createdAt: z.string(), createdBy: id.nullable(), incarnation: z.number().int().nonnegative().default(0),
  retractedAt: z.string().nullable().default(null), retractedBy: id.nullable().default(null) })

/** Old IDs identify individual claims, never the whole shared canonical relation. */
export const referenceAliasRecord = z.object({ relationId: id.transform(ReferenceRelationId), claimId: id.transform(ReferenceClaimId),
  legacyDigest: id })
/** Completed migration counts bind the predecessor records to the atomically published relation generation. */
export const referenceMigrationRecord = z.object({ version: z.literal(2), legacyDigest: id, legacyCount: z.number().int().nonnegative(),
  relationCount: z.number().int().nonnegative(), claimCount: z.number().int().nonnegative() })

/** Validated canonical page relation. */
export type ReferenceRelationRecord = z.infer<typeof referenceRelationRecord>
/** Typed claim owner, independent of relation identity and evidence approval. */
export type ReferenceOwner = z.infer<typeof referenceOwner>
/** Retained assertion without its identity. */
export type ReferenceClaimRecord = z.infer<typeof referenceClaimRecord>
/** Durable old-ID association. */
export type ReferenceAliasRecord = z.infer<typeof referenceAliasRecord>
/** Visible assertion; current means its owner is selected, not that evidence is approved. */
export type ReferenceClaimView = ReferenceClaimRecord & {
  readonly id: ReferenceClaimId
  readonly current: boolean
  readonly canRetract: boolean
}
/** Canonical relationship with authorized assertions; id selects a representative claim for legacy operations. */
export type ReferenceView = z.infer<typeof referenceRecord> & {
  readonly id: ReferenceClaimId
  readonly relationId: ReferenceRelationId
  readonly anchorKind: ReferenceRelationRecord['anchorKind']
  readonly claims: readonly ReferenceClaimView[]
}
/** Page-level incoming relationship group; every count excludes inaccessible assertions and versions. */
export interface ReferenceSourceGroup {
  readonly fromPageId: string
  readonly fromSpaceId: string
  readonly toPageId: string
  readonly title: string
  readonly relations: readonly ReferenceView[]
  readonly claimCount: number
  readonly versionCount: number
}
