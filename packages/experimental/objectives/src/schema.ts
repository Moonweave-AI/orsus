/**
 * Stored-record schemas and the objective storage domain.
 * One domain holds every table, so deleting or moving records commits together.
 * @module @moonweaveai/orsus-experimental-objectives/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import { CircleId } from '@moonweaveai/orsus-experimental-org/types'
import { memberRefSchema } from '@moonweaveai/orsus-experimental-resident'
import {
  AGGREGATE_OPS, BindingSourceId, KEY_RESULT_STATES, KeyResultId, MAX_BINDING_TEXT_CHARS, MAX_FILTER_ENTRIES, MAX_MAGNITUDE,
  MAX_CHECK_IN_NOTE_CHARS, MAX_DESCRIPTION_CHARS, MAX_TITLE_CHARS, MAX_WEIGHT, CheckInId,
  LinkedProjectId, MAX_UNIT_CHARS, OBJECTIVE_CONFIDENCES, OBJECTIVE_STATES, ObjectiveId,
} from './types.ts'
import type { KeyResult, KeyResultBinding, KeyResultTarget, MemberRef, Objective, ObjectiveCheckIn } from './types.ts'

/** Longest statement a retained row may hold, as the releases that wrote it allowed. */
const RETAINED_STATEMENT_CHARS = 2000

const epochMs = z.number().int().nonnegative()
const magnitude = z.number().min(-MAX_MAGNITUDE).max(MAX_MAGNITUDE)
const bindingText = z.string().min(1).max(MAX_BINDING_TEXT_CHARS)
const title = z.string().min(1).max(MAX_TITLE_CHARS)

/** Schema of an objective owner (person, resident, or circle). */
export const objectiveOwnerSchema = z.union([
  memberRefSchema,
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
  agentAuthored: z.literal(true).optional(),
  forMember: z.string().min(1).optional(),
  at: epochMs,
  value: z.number(),
  state: z.enum(KEY_RESULT_STATES),
  by: z.union([z.literal('binding'), memberRefSchema]),
  note: z.string().min(1).max(MAX_CHECK_IN_NOTE_CHARS).optional(),
})

/** Schema of a stored {@link Objective}. */
export const objectiveSchema: z.ZodType<Objective> = z.object({
  id: z.string().min(1).transform(value => ObjectiveId(value)),
  spaceId: z.string().optional(),
  parent: z.string().min(1).transform(value => ObjectiveId(value)).optional(),
  title,
  description: z.string().min(1).max(MAX_DESCRIPTION_CHARS).optional(),
  owner: objectiveOwnerSchema.nullable(),
  participants: z.array(memberRefSchema).optional(),
  projects: z.array(z.string().min(1).transform(value => LinkedProjectId(value))).optional(),
  period: z.object({ startsAt: epochMs, endsAt: epochMs }),
  state: z.enum(OBJECTIVE_STATES),
  confidence: z.enum(OBJECTIVE_CONFIDENCES).optional(),
  archived: z.literal(true).optional(),
  createdBy: memberRefSchema.optional(),
  agentAuthored: z.literal(true).optional(),
  forMember: z.string().min(1).optional(),
  trashedAt: epochMs.optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Schema of a stored {@link ObjectiveCheckIn}. */
export const checkInSchema: z.ZodType<ObjectiveCheckIn> = z.object({
  id: z.string().min(1).transform(value => CheckInId(value)),
  objectiveId: z.string().min(1).transform(value => ObjectiveId(value)),
  author: memberRefSchema,
  agentAuthored: z.literal(true).optional(),
  forMember: z.string().min(1).optional(),
  text: z.string().min(1).max(MAX_CHECK_IN_NOTE_CHARS),
  confidence: z.enum(OBJECTIVE_CONFIDENCES),
  at: epochMs,
  draft: z.literal(true).optional(),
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
  setBy: memberRefSchema,
  lastSampledAt: epochMs.optional(),
  lastRefreshStartedAt: epochMs.optional(),
  lastRefreshSeq: epochMs.optional(),
  history: z.array(historyPoint),
  createdAt: epochMs,
  updatedAt: epochMs,
  position: epochMs.optional(),
})

/** A purpose statement row that earlier releases wrote. No service operation reads or writes it. */
export interface RetainedNorthStar {
  readonly title: string
  readonly statement: string
  readonly metric?: string | undefined
  readonly setBy: MemberRef
  readonly updatedAt: number
}

/** Schema of a {@link RetainedNorthStar} row. */
export const retainedNorthStarSchema: z.ZodType<RetainedNorthStar> = z.object({
  title,
  statement: z.string().min(1).max(RETAINED_STATEMENT_CHARS),
  metric: title.optional(),
  setBy: memberRefSchema,
  updatedAt: epochMs,
})

/**
 * Objective domain. Tables: `objectives` keyed by objective id, `key_results` keyed by key result id, `check_ins` keyed by
 * check-in id, and `north_stars`. A store written before `check_ins`, `description`, `createdBy`, `trashedAt` and key
 * result `position` existed opens
 * unchanged: the table starts empty and the fields are optional, so the version stays 1.
 * `north_stars` stays declared although nothing writes it: a backend that rewrites a whole unit keeps only declared tables,
 * so removing the declaration would erase rows that earlier releases stored.
 */
export const objectiveDomainSpec = defineDomain({
  name: 'objective',
  version: 1,
  tables: {
    north_stars: domainTable<'current', RetainedNorthStar>(retainedNorthStarSchema),
    objectives: domainTable<ObjectiveId, Objective>(objectiveSchema),
    key_results: domainTable<KeyResultId, KeyResult>(keyResultSchema),
    check_ins: domainTable<CheckInId, ObjectiveCheckIn>(checkInSchema),
  },
})
