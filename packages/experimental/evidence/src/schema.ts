/**
 * Durable Zod schemas and storage domain specification for the `evidence` domain
 * (tables `claims`, `sources`, `claim_sources`, `claim_status_changes`, and `runs`).
 * @module @moonweaveai/cantilune-experimental-evidence/schema
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { SessionId } from '@moonweaveai/cantilune-session'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import {
  CLAIM_KINDS,
  CLAIM_STATUSES,
  ClaimId,
  ContentHash,
  EvidenceActorId,
  LINK_RELATIONS,
  MAX_EPOCH_MS,
  RunId,
  SOURCE_KINDS,
  SourceId,
  isContentHash,
  isValidCommit,
  isValidImageDigest,
} from './ids.ts'
import type { ClaimRecord, ClaimSourceRecord, EvidenceActor, EvidenceRunRecord, SourceRecord, StatusChangeRecord } from './types.ts'

/** Key of one row in `claim_sources`: `<claim id>|<source id>|<relation>`. */
export type ClaimSourceKey = Branded<'ClaimSourceKey'>

/** Key of one row in `claim_status_changes`: `<claim id>|<zero-padded index>`. */
export type StatusChangeKey = Branded<'StatusChangeKey'>

/**
 * Build the `claim_status_changes` key of one history entry.
 * @param claimId - claim whose status changed.
 * @param index - zero-based position in the claim's history.
 * @returns the branded row key; keys of one claim sort in history order.
 */
export function statusChangeKey(claimId: ClaimId, index: number): StatusChangeKey {
  return brandString<StatusChangeKey>(`${claimId}|${String(index).padStart(8, '0')}`)
}

/**
 * Build the `claim_sources` key of one link.
 * @param link - claim, source, and relation of the link.
 * @returns the branded row key.
 */
export function claimSourceKey(link: Pick<ClaimSourceRecord, 'claimId' | 'sourceId' | 'relation'>): ClaimSourceKey {
  return brandString<ClaimSourceKey>(`${link.claimId}|${link.sourceId}|${link.relation}`)
}

const epochMs = z.number().int().min(0).max(MAX_EPOCH_MS)
const nonEmptyString = z.string().min(1)
const nonBlankString = z.string().refine(value => value.trim().length > 0, 'must not be blank')
const contentHashSchema = z.string().refine(isContentHash, 'must be a lowercase SHA-256 digest').transform(value => ContentHash(value))
const commitSchema = z.string().refine(isValidCommit, 'must be a 40 or 64 digit lowercase hexadecimal object id')
const imageDigestSchema = z.string().refine(isValidImageDigest, 'must be sha256:<64 lowercase hexadecimal digits>')

const actorSchema: z.ZodType<EvidenceActor> = z.object({
  kind: z.enum(['human', 'resident', 'session', 'system']),
  id: nonBlankString.transform(value => EvidenceActorId(value)),
})

/** Durable schema for one row in `claims`. */
export const claimRecordSchema: z.ZodType<ClaimRecord> = z.object({
  id: nonBlankString.transform(value => ClaimId(value)),
  text: nonBlankString,
  kind: z.enum(CLAIM_KINDS),
  status: z.enum(CLAIM_STATUSES),
  verifier: nonBlankString.optional(),
  confidence: z.number().min(0).max(1),
  createdBy: actorSchema,
  session: nonBlankString.transform(value => SessionId(value)),
  seq: z.number().int().nonnegative(),
  createdAt: epochMs,
})

/** Durable schema for one row in `sources`. */
export const sourceRecordSchema: z.ZodType<SourceRecord> = z.object({
  id: nonBlankString.transform(value => SourceId(value)),
  kind: z.enum(SOURCE_KINDS),
  locator: nonBlankString,
  contentHash: contentHashSchema,
  retrievedAt: epochMs,
  excerpt: nonEmptyString.optional(),
  page: z.number().int().positive().optional(),
  section: nonBlankString.optional(),
  figure: nonBlankString.optional(),
})

/** Durable schema for one row in `claim_sources`. */
export const claimSourceRecordSchema: z.ZodType<ClaimSourceRecord> = z.object({
  claimId: nonBlankString.transform(value => ClaimId(value)),
  sourceId: nonBlankString.transform(value => SourceId(value)),
  relation: z.enum(LINK_RELATIONS),
  linkedAt: epochMs,
  linkedBy: actorSchema,
})

/** Durable schema for one row in `claim_status_changes`. */
export const statusChangeRecordSchema: z.ZodType<StatusChangeRecord> = z.object({
  claimId: nonBlankString.transform(value => ClaimId(value)),
  index: z.number().int().nonnegative(),
  status: z.enum(CLAIM_STATUSES),
  previousStatus: z.enum(CLAIM_STATUSES).optional(),
  verifier: nonBlankString.optional(),
  confidence: z.number().min(0).max(1),
  changedBy: actorSchema,
  changedAt: epochMs,
  note: nonBlankString.optional(),
})

/** Durable schema for one row in `runs`. */
export const runRecordSchema: z.ZodType<EvidenceRunRecord> = z.object({
  id: nonBlankString.transform(value => RunId(value)),
  commit: commitSchema.optional(),
  patchHash: contentHashSchema.optional(),
  imageDigest: imageDigestSchema.optional(),
  lockfileHash: contentHashSchema.optional(),
  seed: nonBlankString.optional(),
  command: nonBlankString.optional(),
  datasetHash: contentHashSchema.optional(),
  metricsHash: contentHashSchema.optional(),
  startedAt: epochMs.optional(),
  endedAt: epochMs.optional(),
}).refine(
  run => run.startedAt === undefined || run.endedAt === undefined || run.endedAt >= run.startedAt,
  { message: 'endedAt must not precede startedAt', path: ['endedAt'] },
)

/** Storage domain specification for `evidence`. Version 1. */
export const evidenceDomainSpec = defineDomain({
  name: 'evidence',
  version: 1,
  tables: {
    claims: domainTable<ClaimId, ClaimRecord>(claimRecordSchema),
    sources: domainTable<SourceId, SourceRecord>(sourceRecordSchema),
    claim_sources: domainTable<ClaimSourceKey, ClaimSourceRecord>(claimSourceRecordSchema),
    claim_status_changes: domainTable<StatusChangeKey, StatusChangeRecord>(statusChangeRecordSchema),
    runs: domainTable<RunId, EvidenceRunRecord>(runRecordSchema),
  },
})

/** Opened handle of the `evidence` storage domain. */
export type EvidenceDomain = Domain<typeof evidenceDomainSpec>

/**
 * Open the `evidence` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openEvidenceDomain(facility: DomainFacility): Promise<EvidenceDomain> {
  return facility.open(evidenceDomainSpec)
}
