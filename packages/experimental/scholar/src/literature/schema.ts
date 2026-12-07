/**
 * Durable Zod schemas and storage domain specification for `literature_watch`.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/schema
 */

import { ClaimId } from '@moonweaveai/cantilune-experimental-evidence'
import { NotificationId } from '@moonweaveai/cantilune-experimental-intervention'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { campaignRef, literatureWatchId, paperKey, type LiteratureRowKey } from './ids.ts'
import type { Candidate, IndexState, PaperRecord, WatchRecord } from './types.ts'

const epochMs = z.number().int().nonnegative()
const text = z.string().min(1)

const specSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('arxiv'), categories: z.array(text).min(1), query: z.string().optional() }),
  z.object({ kind: z.literal('openreview'), venueId: text }),
  z.object({ kind: z.literal('author'), authorId: text }),
  z.object({ kind: z.literal('citations'), paperId: text }),
  z.object({ kind: z.literal('daily-papers') }),
  z.object({ kind: z.literal('feed'), source: text, flow: text, resource: z.string().optional() }),
])

/** Durable schema of one `watches` row. */
export const watchRecordSchema: z.ZodType<WatchRecord> = z.object({
  id: text.transform(literatureWatchId),
  resident: text.transform(ResidentId),
  campaign: text.transform(campaignRef).optional(),
  spec: specSchema,
  createdAt: epochMs,
  lastPolledAt: epochMs.optional(),
  lastFailure: z.object({ code: text, at: epochMs }).optional(),
})

const candidateSchema: z.ZodType<Candidate> = z.object({
  key: text.transform(paperKey),
  origin: text,
  id: text,
  title: z.string(),
  authors: z.array(z.string()),
  abstract: z.string().optional(),
  url: z.string().optional(),
  doi: z.string().optional(),
  arxivId: z.string().optional(),
  pmid: z.string().optional(),
  pmcid: z.string().optional(),
  venue: z.string().optional(),
  publishedAt: z.string().optional(),
  openAccessUrl: z.string().optional(),
})

const indexSchema: z.ZodType<IndexState> = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('indexed'),
    rowId: text,
    route: z.enum(['arxiv-source', 'unpaywall', 'europe-pmc', 'zotero']),
    claims: z.array(text.transform(ClaimId)),
    at: epochMs,
  }),
  z.object({ state: z.literal('failed'), code: text, at: epochMs }),
])

/** Durable schema of one `papers` row. */
export const paperRecordSchema: z.ZodType<PaperRecord> = z.object({
  key: text.transform(paperKey),
  resident: text.transform(ResidentId),
  watch: text.transform(literatureWatchId),
  candidate: candidateSchema,
  score: z.number().min(0).max(1),
  matches: z.array(z.string()),
  takeaway: z.string(),
  triage: z.enum(['notified', 'digest', 'digested', 'ignored']),
  firstSeenAt: epochMs,
  notification: z.object({
    id: text.transform(NotificationId),
    outcome: z.enum(['delivered', 'digest', 'dropped']),
  }).optional(),
  digestedAt: epochMs.optional(),
  index: indexSchema.optional(),
})

/** Stored id of the Space database document, keyed by Space id. */
export interface DatabaseRecord {
  /** Space document id of the literature database. */
  readonly docId: string
}

/** Epoch milliseconds of a resident's latest digest. */
export interface DigestRecord {
  /** Time `takeDigest` last handed papers out. */
  readonly at: number
}

/** Storage domain specification for `literature_watch`. Version 1. */
export const literatureDomainSpec = defineDomain({
  name: 'literature_watch',
  version: 1,
  tables: {
    watches: domainTable<LiteratureRowKey, WatchRecord>(watchRecordSchema),
    papers: domainTable<LiteratureRowKey, PaperRecord>(paperRecordSchema),
    databases: domainTable<LiteratureRowKey, DatabaseRecord>(z.object({ docId: text })),
    digests: domainTable<LiteratureRowKey, DigestRecord>(z.object({ at: epochMs })),
  },
})

/** Opened handle of the `literature_watch` storage domain. */
export type LiteratureDomain = Domain<typeof literatureDomainSpec>

/**
 * Open the `literature_watch` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openLiteratureDomain(facility: DomainFacility): Promise<LiteratureDomain> {
  return facility.open(literatureDomainSpec)
}
