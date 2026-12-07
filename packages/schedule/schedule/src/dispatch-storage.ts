/** Schedule-owned durable timing for plugin dispatch without a Session target. */

import type { Branded } from '@moonweaveai/cantilune-brand'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { MIN_EVERY_INTERVAL_SECONDS, parseCronInput, ScheduleId as brandScheduleId } from './domain.ts'
import type { ScheduleId } from './types.ts'

/** Stable Host plugin identity for the owner of a recurring dispatch registration. */
export type ScheduleDispatchOwnerId = Branded<'ScheduleDispatchOwnerId'>

/**
 * Brand an owner id supplied by the dispatch consumer.
 * @param value - Stable nonempty deployment-wide owner id.
 * @returns The branded owner id.
 */
export function ScheduleDispatchOwnerId(value: string): ScheduleDispatchOwnerId {
  return value as ScheduleDispatchOwnerId
}

/** Storage key for an exact dispatch owner and schedule. */
export type ScheduleDispatchKey = Branded<'ScheduleDispatchKey'>

const identitySchema = z.string().min(1).refine(value => value.trim() === value)
const ownerSchema = identitySchema.transform(ScheduleDispatchOwnerId)
const scheduleIdSchema = identitySchema.transform(brandScheduleId)
const jitterSchema = z.number().int().nonnegative().refine(minutes => Number.isSafeInteger(minutes * 60_000))

const timingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('every'),
    everySeconds: z.number().int().min(MIN_EVERY_INTERVAL_SECONDS),
  }).strict(),
  z.object({
    kind: z.literal('cron'),
    expression: z.string(),
    timeZone: z.string(),
  }).strict().superRefine(({ expression, timeZone }, context) => {
    try {
      const parsed = parseCronInput({ expression, time_zone: timeZone })
      if (parsed.expression === expression && parsed.timeZone === timeZone) return
      context.addIssue({ code: 'custom', message: 'Dispatch cron timing must be canonical.' })
    } catch (error) {
      context.addIssue({ code: 'custom', message: String(error) })
    }
  }),
])

const dispatchScheduleSchema = z.object({
  owner: ownerSchema,
  id: scheduleIdSchema,
  timing: timingSchema,
  jitterMinutes: jitterSchema,
  scheduledAt: z.iso.datetime({ precision: 3 }).refine(value => !value.startsWith('0000-')),
  status: z.enum(['active', 'inactive']),
  retryAt: z.iso.datetime({ precision: 3 }).optional(),
  lastFailure: z.object({
    scheduledAt: z.iso.datetime({ precision: 3 }),
    failedAt: z.iso.datetime({ precision: 3 }),
    code: z.literal('dispatch_failed'),
  }).strict().optional(),
}).strict()

/** Persisted dispatch timing with the earliest unacknowledged target, or final target if exhausted. */
export type DispatchSchedule = z.infer<typeof dispatchScheduleSchema>

/** Host domain for recurring plugin dispatches, isolated from Session reminders. */
export const scheduleDispatchDomain = defineDomain({
  name: 'schedule_dispatch',
  version: 1,
  tables: { rules: domainTable<ScheduleDispatchKey, DispatchSchedule>(dispatchScheduleSchema) },
})

/**
 * Compute a noncolliding storage identity without assigning an owner-specific encoding to the rule id.
 * @param owner - Registered dispatch owner.
 * @param id - Rule identity in that owner.
 * @returns The canonical storage key.
 */
export function scheduleDispatchKey(owner: ScheduleDispatchOwnerId, id: ScheduleId): ScheduleDispatchKey {
  return JSON.stringify([owner, id]) as ScheduleDispatchKey
}
