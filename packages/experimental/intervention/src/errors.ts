/**
 * Typed failures raised by the intervention plugin.
 * @module @moonweaveai/orsus-experimental-intervention/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'

/**
 * Stable failure taxonomy of the intervention plugin.
 *
 * - `INTERVENTION_INVALID_CONFIG`: a plugin setting is out of range, inconsistent, or names a service that is not mounted.
 * - `INTERVENTION_INVALID_SIGNAL`: a notification's text, signal, evidence, or deadline is out of range.
 * - `INTERVENTION_NO_OWNER`: the calling resident's charter names no human to reach.
 * - `INTERVENTION_UNKNOWN_NOTIFICATION`: feedback or digest management names a notification that is not stored.
 * - `INTERVENTION_FEEDBACK_RECORDED`: the notification already has feedback.
 * - `INTERVENTION_NOT_SHOWN`: feedback names a notification the human never saw: it was dropped, or it still waits for a digest.
 * - `INTERVENTION_CONTEXT_FAILED`: a registered context source threw while the policy read the human's situation.
 * - `INTERVENTION_DELIVERY_FAILED`: the inbox refused an immediate notification or a digest.
 * - `INTERVENTION_UNKNOWN_THOUGHT`: an operation named a thought id not present in the reservoir.
 * - `INTERVENTION_INVALID_THOUGHT`: a thought entry had blank text or out-of-range salience, urgency, confidence, or half-life.
 * - `INTERVENTION_INVALID_PRESENCE`: presence telemetry or an active-hours policy failed validation.
 */
export type InterventionErrorCode =
  | 'INTERVENTION_INVALID_CONFIG'
  | 'INTERVENTION_INVALID_SIGNAL'
  | 'INTERVENTION_NO_OWNER'
  | 'INTERVENTION_UNKNOWN_NOTIFICATION'
  | 'INTERVENTION_FEEDBACK_RECORDED'
  | 'INTERVENTION_NOT_SHOWN'
  | 'INTERVENTION_CONTEXT_FAILED'
  | 'INTERVENTION_DELIVERY_FAILED'
  | 'INTERVENTION_UNKNOWN_THOUGHT'
  | 'INTERVENTION_INVALID_THOUGHT'
  | 'INTERVENTION_INVALID_PRESENCE'

/** Typed intervention failure; `code` is one closed taxonomy member. */
export class InterventionError extends HarnessError {
  declare readonly code: InterventionErrorCode
}
