/**
 * Typed failures raised by the interruption gate and brief routine.
 * @module @moonweaveai/cantilune-experimental-duty/interruption-errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'

/**
 * Stable failure codes of the interruption subsystem.
 *
 * - `INTERRUPTION_CONFIG_INVALID`: configuration or per-human settings violate their constraints.
 * - `INTERRUPTION_SIGNAL_INVALID`: an item's value, urgency, or confidence is not a number in `[0, 1]`.
 * - `INTERRUPTION_ITEM_INVALID`: the item has no recipients.
 * - `INTERRUPTION_RESIDENT_UNKNOWN`: the sending resident has no creation time.
 * - `INTERRUPTION_NO_AUTHOR`: no resident is configured to author a human's brief.
 */
export type InterruptionErrorCode =
  | 'INTERRUPTION_CONFIG_INVALID'
  | 'INTERRUPTION_SIGNAL_INVALID'
  | 'INTERRUPTION_ITEM_INVALID'
  | 'INTERRUPTION_RESIDENT_UNKNOWN'
  | 'INTERRUPTION_NO_AUTHOR'

/** Typed failure of the interruption gate and brief routine. */
export class InterruptionError extends HarnessError {
  declare readonly code: InterruptionErrorCode
  /** Resident the failure concerns; `undefined` when it names none. */
  readonly resident: ResidentId | undefined

  /**
   * @param message - description of what failed.
   * @param code - stable failure code.
   * @param options - causal error and the resident concerned.
   */
  constructor(message: string, code: InterruptionErrorCode, options?: ErrorOptions & { readonly resident?: ResidentId | undefined }) {
    super(message, code, options)
    this.resident = options?.resident
  }
}
