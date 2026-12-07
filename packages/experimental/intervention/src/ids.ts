/**
 * Identifiers and closed vocabularies of the intervention policy.
 * @module @moonweaveai/cantilune-experimental-intervention/ids
 */

import type { Branded } from '@moonweaveai/cantilune-brand'
import { AGENDA_CLASSES, type AgendaClass } from '@moonweaveai/cantilune-experimental-heartbeat'

/** Identifies one notification the policy decided on. */
export type NotificationId = Branded<'NotificationId'>

/**
 * Brand the id of a notification.
 * @param value - id issued by the policy.
 * @returns the same string with its compile-time brand.
 */
export function NotificationId(value: string): NotificationId {
  return value as NotificationId
}

/** Class that groups a resident's notifications for threshold learning: a heartbeat agenda class, or `other`. */
export type InterventionClass = AgendaClass | 'other'

/** Every {@link InterventionClass}. */
export const INTERVENTION_CLASSES = [...AGENDA_CLASSES, 'other'] as const

/** Ratings a human gives a delivered notification. */
export const FEEDBACK_VERDICTS = ['accept', 'dismiss', 'snooze', 'not-useful'] as const

/** One rating of a notification. */
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number]
