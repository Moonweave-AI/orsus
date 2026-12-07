/**
 * Durable schemas and storage domain specification for interruption state.
 * @module @moonweaveai/cantilune-experimental-duty/interruption-schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { FEEDBACK_VERDICTS, FeedbackItemId, INTERRUPTION_ITEM_KINDS } from './interruption-types.ts'
import type { DigestEntry, HumanInterruptionState, StoredFeedback } from './interruption-types.ts'

const epochMs = z.number().int().nonnegative()
const human = z.string().min(1)

/** Schema of one `human_state` row. */
export const humanInterruptionStateSchema: z.ZodType<HumanInterruptionState> = z.object({
  human,
  threshold: z.number().min(0).max(1),
  adjustedAt: epochMs,
  sentDay: z.string(),
  sentCount: z.number().int().nonnegative(),
  lastBriefDay: z.string().optional(),
})

/** Schema of one `digest_buffer` row. */
export const digestEntrySchema: z.ZodType<DigestEntry> = z.object({
  id: z.string().min(1),
  human,
  resident: z.string().min(1).transform(value => ResidentId(value)),
  kind: z.enum(INTERRUPTION_ITEM_KINDS),
  title: z.string(),
  body: z.string(),
  score: z.number(),
  bufferedAt: epochMs,
})

/** Schema of one `feedback` row. */
export const storedFeedbackSchema: z.ZodType<StoredFeedback> = z.object({
  item: z.string().min(1).transform(value => FeedbackItemId(value)),
  human,
  verdict: z.enum(FEEDBACK_VERDICTS),
  at: epochMs,
})

/** Storage domain for per-human thresholds, the digest buffer, and feedback awaiting the next learning step. */
export const interruptionDomainSpec = defineDomain({
  name: 'duty_interruption',
  version: 1,
  tables: {
    human_state: domainTable<string, HumanInterruptionState>(humanInterruptionStateSchema),
    digest_buffer: domainTable<string, DigestEntry>(digestEntrySchema),
    feedback: domainTable<string, StoredFeedback>(storedFeedbackSchema),
  },
})

/**
 * Key of a feedback row: one verdict per human and item, the latest replacing earlier ones.
 * @param feedbackHuman - human who gave the verdict.
 * @param item - item judged.
 * @returns the table key.
 */
export function feedbackKey(feedbackHuman: string, item: FeedbackItemId): string {
  return JSON.stringify([feedbackHuman, item])
}
