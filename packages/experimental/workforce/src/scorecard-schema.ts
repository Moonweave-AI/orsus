/**
 * Stored-record schema and the `scorecard` domain.
 * @module @moonweaveai/dsh-experimental-workforce/scorecard-schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { IMPROVEMENT_EFFECTS, METRIC_STATUSES, SCORECARD_METRICS, ScorecardId } from './scorecard-types.ts'
import type { Scorecard } from './scorecard-types.ts'
import { REVIEW_OUTCOMES } from './types.ts'

const epochMs = z.number().int().nonnegative()
const text = z.string().min(1)

/** Schema of a stored {@link Scorecard}. */
export const scorecardSchema: z.ZodType<Scorecard> = z.object({
  id: text.transform(value => ScorecardId(value)),
  residentId: text.transform(value => ResidentId(value)),
  periodIndex: z.number().int().nonnegative(),
  label: text,
  window: z.object({ from: epochMs, to: epochMs }),
  metrics: z.array(z.object({
    metric: z.enum(SCORECARD_METRICS),
    status: z.enum(METRIC_STATUSES),
    value: z.number().nonnegative().optional(),
    sample: z.number().int().nonnegative(),
    limit: z.number().nonnegative(),
  })),
  outcome: z.enum(REVIEW_OUTCOMES),
  computedAt: epochMs,
  applied: z.boolean(),
  improvement: z.enum(IMPROVEMENT_EFFECTS),
})

/** Scorecard domain: one card per resident and review period. */
export const scorecardDomainSpec = defineDomain({
  name: 'scorecard',
  version: 1,
  layout: 'single',
  tables: {
    cards: domainTable<ScorecardId, Scorecard>(scorecardSchema),
  },
})
