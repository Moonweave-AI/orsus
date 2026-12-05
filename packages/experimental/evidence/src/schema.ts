/**
 * Durable Zod schemas and storage domain specification for the `evidence` domain
 * (tables `claims`, `sources`, `claim_sources`, `claim_status_changes`, and `runs`).
 * @module @moonweaveai/dsh-experimental-evidence/schema
 */

import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import { SessionId } from '@moonweaveai/dsh-session'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { z } from 'zod'
import {
  CLAIM_KINDS,
  CLAIM_STATUSES,
  ClaimId,
  ContentHash,
  EvidenceActorId,
  LINK_RELATIONS,
  RunId,
  SOURCE_KINDS,
  SourceId,
  isContentHash,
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

const epochMs = z.number().int().nonnegative()
const nonEmptyString = z.string().min(1)
const contentHashSchema = z.string().refine(isContentHash, 'must be a lowercase SHA-256 digest').transform(value => ContentHash(value))

const actorSchema: z.ZodType<EvidenceActor> = z.object({
  kind: z.enum(['human', 'resident', 'session', 'system']),
  id: nonEmptyString.transform(value => EvidenceActorId(value)),
})

/** Durable schema for one row in `claims`. */
export const claimRecordSchema: z.ZodType<ClaimRecord> = z.object({
  id: nonEmptyString.transform(value => ClaimId(value)),
  text: nonEmptyString,
  kind: z.enum(CLAIM_KINDS),
  status: z.enum(CLAIM_STATUSES),
  verifier: nonEmptyString.optional(),
  confidence: z.number().min(0).max(1),
  createdBy: actorSchema,
  session: nonEmptyString.transform(value => SessionId(value)),
  seq: z.number().int().nonnegative(),
  createdAt: epochMs,
})

/** Durable schema for one row in `sources`. */
export const sourceRecordSchema: z.ZodType<SourceRecord> = z.object({
  id: nonEmptyString.transform(value => SourceId(value)),
  kind: z.enum(SOURCE_KINDS),
  locator: nonEmptyString,
  contentHash: contentHashSchema,
  retrievedAt: epochMs,
  excerpt: nonEmptyString.optional(),
  page: z.number().int().positive().optional(),
  section: nonEmptyString.optional(),
  figure: nonEmptyString.optional(),
})

/** Durable schema for one row in `claim_sources`. */
export const claimSourceRecordSchema: z.ZodType<ClaimSourceRecord> = z.object({
  claimId: nonEmptyString.transform(value => ClaimId(value)),
  sourceId: nonEmptyString.transform(value => SourceId(value)),
  relation: z.enum(LINK_RELATIONS),
  linkedAt: epochMs,
  linkedBy: actorSchema,
})

/** Durable schema for one row in `claim_status_changes`. */
export const statusChangeRecordSchema: z.ZodType<StatusChangeRecord> = z.object({
  claimId: nonEmptyString.transform(value => ClaimId(value)),
  index: z.number().int().nonnegative(),
  status: z.enum(CLAIM_STATUSES),
  previousStatus: z.enum(CLAIM_STATUSES).optional(),
  verifier: nonEmptyString.optional(),
  confidence: z.number().min(0).max(1),
  changedBy: actorSchema,
  changedAt: epochMs,
  note: nonEmptyString.optional(),
})

/** Durable schema for one row in `runs`. */
export const runRecordSchema: z.ZodType<EvidenceRunRecord> = z.object({
  id: nonEmptyString.transform(value => RunId(value)),
  commit: nonEmptyString.optional(),
  patchHash: contentHashSchema.optional(),
  imageDigest: nonEmptyString.optional(),
  lockfileHash: contentHashSchema.optional(),
  seed: nonEmptyString.optional(),
  command: nonEmptyString.optional(),
  datasetHash: contentHashSchema.optional(),
  metricsHash: contentHashSchema.optional(),
  startedAt: epochMs.optional(),
  endedAt: epochMs.optional(),
})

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
