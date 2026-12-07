/**
 * The `intervention_feedback` storage domain: per resident and class thresholds, and every decided notification.
 * @module @moonweaveai/orsus-experimental-intervention/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { FEEDBACK_VERDICTS, INTERVENTION_CLASSES, NotificationId } from './ids.ts'
import type { NotificationRecord, ThresholdRecord } from './types.ts'

const count = z.number().int().nonnegative()
const epochMs = z.number().int().nonnegative()
const unit = z.number().min(0).max(1)
const resident = z.string().min(1).transform(value => value as ResidentId)
const agendaClass = z.enum(INTERVENTION_CLASSES)

const thresholdSchema: z.ZodType<ThresholdRecord> = z.strictObject({
  resident,
  agendaClass,
  threshold: unit,
  accepts: count,
  dismisses: count,
  snoozes: count,
  notUseful: count,
  updatedAt: epochMs,
})

const notificationSchema: z.ZodType<NotificationRecord> = z.strictObject({
  id: z.string().min(1).transform(NotificationId),
  resident,
  agendaClass,
  human: z.string().min(1),
  audience: z.enum(['owner', 'member']),
  title: z.string(),
  body: z.string(),
  evidence: z.array(z.string()),
  signal: z.strictObject({ value: unit, urgency: unit, confidence: unit }),
  score: z.number(),
  threshold: unit,
  outcome: z.enum(['delivered', 'digest', 'dropped']),
  reason: z.enum([
    'positive-score',
    'below-threshold',
    'budget-exhausted',
    'low-signal',
    'deadline-before-digest',
    'environment-busy',
    'user-typing',
    'outside-active-hours',
    'idle-only',
    'do-not-disturb',
    'focus-window',
    'dismissed',
  ]),
  decidedAt: epochMs,
  deadline: epochMs.optional(),
  deliveredDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
  digestedAt: epochMs.optional(),
  routes: z.array(z.string()),
  feedback: z.strictObject({ verdict: z.enum(FEEDBACK_VERDICTS), at: epochMs }).optional(),
})

/**
 * Key of a threshold row.
 * @param residentId - resident the threshold belongs to.
 * @param klass - learning class of the threshold.
 * @returns `<resident>:<class>`.
 */
export function thresholdKey(residentId: ResidentId, klass: ThresholdRecord['agendaClass']): string {
  return `${residentId}:${klass}`
}

/** Storage domain `intervention_feedback`. */
export const interventionDomainSpec = defineDomain({
  name: 'intervention_feedback',
  version: 1,
  tables: {
    thresholds: domainTable<string, ThresholdRecord>(thresholdSchema),
    notifications: domainTable<NotificationId, NotificationRecord>(notificationSchema),
  },
})
