/**
 * Stored-record schemas and the `signal` and `signal_story` domains.
 * A transaction stays inside one domain. Signal and story writes commit separately.
 * @module @moonweaveai/dsh-experimental-signals/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { SignalId, StoryId } from './types.ts'
import type { DedupeRow, SignalRecord, SignalStory, StoredScore } from './types.ts'

const epochMs = z.number().int().nonnegative()
const unit = z.number().min(0).max(1)
const signalId = z.string().min(1).transform(value => SignalId(value))
const storyId = z.string().min(1).transform(value => StoryId(value))
const trust = z.enum(['verified', 'internal', 'untrusted'])
const embedding = z.array(z.number()).min(1).max(512)
const entities = z.array(z.string().min(1).max(128)).max(128)

/** Schema of a stored {@link StoredScore}. */
export const storedScoreSchema: z.ZodType<StoredScore> = z.object({
  relevance: unit,
  cosine: unit,
  credibility: unit,
  novelty: unit,
  credibilitySource: z.string(),
  matchedDescriptionIds: z.array(z.string().min(1)).max(128),
  scoredAt: epochMs,
})

/** Schema of a stored {@link SignalRecord}. An undefined URL is omitted from the parsed record. */
export const signalSchema: z.ZodType<SignalRecord> = z.object({
  id: signalId,
  source: z.string().min(1).max(500),
  messageScope: z.object({ accountId: z.string().max(500), conversationId: z.string().max(500) }).optional(),
  url: z.string().min(1).max(8000).optional(),
  title: z.string().max(1000),
  body: z.string().max(100_000),
  publishedAt: epochMs,
  trust,
  dedupeKey: z.string().min(1).max(1024),
  entities,
  embedding,
  receivedAt: epochMs,
}).transform(({ url, messageScope, ...record }) => ({
  ...(messageScope === undefined ? {} : { messageScope }),
  ...record,
  ...(url === undefined ? {} : { url }),
}))

/** Schema of a stored {@link DedupeRow}. */
export const dedupeSchema: z.ZodType<DedupeRow> = z.object({
  signalId,
})

/** Schema of a stored {@link SignalStory}. `firstSeen` must not exceed `lastSeen`. */
export const storySchema: z.ZodType<SignalStory> = z.object({
  id: storyId,
  title: z.string().max(1000),
  signals: z.array(signalId).min(1).max(100_000),
  firstSeen: epochMs,
  lastSeen: epochMs,
  anchorEntities: entities,
  entities,
  embedding,
  embeddingCount: z.number().int().positive(),
  overflow: z.number().int().nonnegative(),
  trust,
  sources: z.array(z.string().min(1).max(500)).min(1).max(100_000),
  score: storedScoreSchema,
  routedDuties: z.array(z.string().min(1)).max(100_000),
}).refine(story => story.firstSeen <= story.lastSeen, {
  message: 'firstSeen must not exceed lastSeen',
})

/** Signal domain. Tables: `records` keyed by signal id, `dedupe` keyed by dedupe key. */
export const signalDomainSpec = defineDomain({
  name: 'signal',
  version: 1,
  tables: {
    records: domainTable<SignalId, SignalRecord>(signalSchema),
    dedupe: domainTable<string, DedupeRow>(dedupeSchema),
  },
})

/** Story domain. Its only table is `records`, keyed by story id. */
export const storyDomainSpec = defineDomain({
  name: 'signal_story',
  version: 1,
  tables: {
    records: domainTable<StoryId, SignalStory>(storySchema),
  },
})
