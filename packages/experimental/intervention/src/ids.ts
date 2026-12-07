/**
 * Identifiers and closed vocabularies of the intervention policy.
 * @module @moonweaveai/orsus-experimental-intervention/ids
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import { AGENDA_CLASSES, type AgendaClass } from '@moonweaveai/orsus-experimental-heartbeat'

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

/** Identifies one background observation held in the Inner Thoughts thought reservoir. */
export type ThoughtId = Branded<'ThoughtId'>

/**
 * Brand the id of a thought reservoir entry.
 * @param value - unique thought id string.
 * @returns the same string with its compile-time brand.
 */
export function ThoughtId(value: string): ThoughtId {
  return value as ThoughtId
}

/** Class that groups a resident's notifications for threshold learning: a heartbeat agenda class, or `other`. */
export type InterventionClass = AgendaClass | 'other'

/** Every {@link InterventionClass}. */
export const INTERVENTION_CLASSES = [...AGENDA_CLASSES, 'other'] as const

/** Ratings a human gives a delivered notification. */
export const FEEDBACK_VERDICTS = ['accept', 'dismiss', 'snooze', 'not-useful'] as const

/** One rating of a notification. */
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number]
