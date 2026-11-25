/**
 * Stored-record schemas and the objective storage domain.
 * One domain holds every table, so deleting or moving records commits together.
 * @module @moonweaveai/dsh-experimental-objectives/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { CircleId } from '@moonweaveai/dsh-experimental-org/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  AGGREGATE_OPS, BindingSourceId, KEY_RESULT_STATES, KeyResultId, MAX_BINDING_TEXT_CHARS, MAX_FILTER_ENTRIES, MAX_MAGNITUDE,
  MAX_CHECK_IN_NOTE_CHARS, MAX_STATEMENT_CHARS, MAX_TITLE_CHARS, MAX_WEIGHT,
  MAX_UNIT_CHARS, OBJECTIVE_CONFIDENCES, OBJECTIVE_STATES, ObjectiveId,
} from './types.ts'
import type { KeyResult, KeyResultBinding, KeyResultTarget, NorthStar, Objective } from './types.ts'

const epochMs = z.number().int().nonnegative()
const magnitude = z.number().min(-MAX_MAGNITUDE).max(MAX_MAGNITUDE)
const bindingText = z.string().min(1).max(MAX_BINDING_TEXT_CHARS)
const title = z.string().min(1).max(MAX_TITLE_CHARS)

const memberRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: z.string().min(1).transform(value => ResidentId(value)) }),
])

const owner = z.union([
  memberRef,
  z.object({ kind: z.literal('circle'), circle: z.string().min(1).transform(value => CircleId(value)) }),
])

/** Schema of a key result target. It rejects non-finite numbers and malformed currency codes. */
export const targetSchema: z.ZodType<KeyResultTarget> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('number'),
    start: magnitude,
    goal: magnitude,
    unit: z.string().min(1).max(MAX_UNIT_CHARS).optional(),
  }).strict(),
  z.object({ kind: z.literal('currency'), start: magnitude, goal: magnitude, currency: z.string().regex(/^[A-Z]{3}$/) }).strict(),
  z.object({ kind: z.literal('boolean') }).strict(),
  z.object({ kind: z.literal('task-rate') }).strict(),
])

const filterValue = z.union([z.string().max(MAX_BINDING_TEXT_CHARS), z.number(), z.boolean()])

/** Schema of a key result binding. `property` is required for every op except `count` and rejected for `count`. */
export const bindingSchema: z.ZodType<KeyResultBinding> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }).strict(),
  z.object({
    kind: z.literal('task-rate'),
    scope: z.object({ kind: bindingText, id: bindingText }).strict(),
  }).strict(),
  z.object({
    kind: z.literal('record-aggregate'),
    source: bindingText.transform(value => BindingSourceId(value)),
    op: z.enum(AGGREGATE_OPS),
    property: bindingText.optional(),
    filter: z.record(bindingText, filterValue).refine(
      filter => Object.keys(filter).length <= MAX_FILTER_ENTRIES,
      `a filter holds at most ${String(MAX_FILTER_ENTRIES)} entries`,
    ).optional(),
  }).strict().superRefine((binding, context) => {
    if (binding.op === 'count' && binding.property !== undefined) {
      context.addIssue({ code: 'custom', message: 'count takes no property' })
    }
    if (binding.op !== 'count' && binding.property === undefined) {
      context.addIssue({ code: 'custom', message: `${binding.op} needs a property` })
    }
  }),
])

const historyPoint = z.object({
  at: epochMs,
  value: z.number(),
  state: z.enum(KEY_RESULT_STATES),
  by: z.union([z.literal('binding'), memberRef]),
  note: z.string().min(1).max(MAX_CHECK_IN_NOTE_CHARS).optional(),
})

/** Schema of a stored {@link NorthStar}. */
export const northStarSchema: z.ZodType<NorthStar> = z.object({
  title,
  statement: z.string().min(1).max(MAX_STATEMENT_CHARS),
  metric: z.string().min(1).max(MAX_TITLE_CHARS).optional(),
  setBy: memberRef,
  updatedAt: epochMs,
})

/** Schema of a stored {@link Objective}. */
export const objectiveSchema: z.ZodType<Objective> = z.object({
  id: z.string().min(1).transform(value => ObjectiveId(value)),
  parent: z.string().min(1).transform(value => ObjectiveId(value)).optional(),
  title,
  owner,
  period: z.object({ startsAt: epochMs, endsAt: epochMs }),
  state: z.enum(OBJECTIVE_STATES),
  confidence: z.enum(OBJECTIVE_CONFIDENCES).optional(),
  archived: z.literal(true).optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Schema of a stored {@link KeyResult}. */
export const keyResultSchema: z.ZodType<KeyResult> = z.object({
  id: z.string().min(1).transform(value => KeyResultId(value)),
  objectiveId: z.string().min(1).transform(value => ObjectiveId(value)),
  title,
  target: targetSchema,
  weight: z.number().positive().max(MAX_WEIGHT),
  binding: bindingSchema,
  current: z.number(),
  state: z.enum(KEY_RESULT_STATES),
  setBy: memberRef,
  lastSampledAt: epochMs.optional(),
  lastRefreshStartedAt: epochMs.optional(),
  lastRefreshSeq: epochMs.optional(),
  history: z.array(historyPoint),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Key of the single north star row. */
export type NorthStarKey = 'current'

/** The key of the north star row. */
export const NORTH_STAR_KEY: NorthStarKey = 'current'

/** Objective domain. Tables: `north_stars` (one row), `objectives` keyed by objective id, `key_results` keyed by key result id. */
export const objectiveDomainSpec = defineDomain({
  name: 'objective',
  version: 1,
  tables: {
    north_stars: domainTable<NorthStarKey, NorthStar>(northStarSchema),
    objectives: domainTable<ObjectiveId, Objective>(objectiveSchema),
    key_results: domainTable<KeyResultId, KeyResult>(keyResultSchema),
  },
})
