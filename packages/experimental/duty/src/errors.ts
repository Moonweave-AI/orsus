/**
 * Typed failures raised by the duty service and admission pipeline.
 * @module @moonweaveai/cantilune-experimental-duty/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { DutyId, ResidentId, TriggerEventId } from './types.ts'

/**
 * Stable machine-routable failure taxonomy for the duty subsystem.
 *
 * - `DUTY_INVALID_EVENT`: incoming trigger event failed validation.
 * - `DUTY_NOT_FOUND`: referenced duty id does not exist on the resident's charter.
 * - `DUTY_RESIDENT_NOT_FOUND`: targeted resident does not exist or is archived.
 * - `DUTY_STORE_INVALID`: stored duty ledger records violated durable schema invariants.
 * - `DUTY_SOURCE_EXISTS`: duplicate trigger source registration.
 * - `DUTY_CLOSED`: admission registration was requested after the service disposed.
 */
export type DutyErrorCode =
  | 'DUTY_INVALID_EVENT'
  | 'DUTY_NOT_FOUND'
  | 'DUTY_RESIDENT_NOT_FOUND'
  | 'DUTY_STORE_INVALID'
  | 'DUTY_SOURCE_EXISTS'
  | 'DUTY_CLOSED'

/** Additional context passed to a {@link DutyError}. */
export interface DutyErrorOptions extends ErrorOptions {
  /** Target resident if the failure concerns one. */
  readonly resident?: ResidentId | undefined
  /** Target duty if the failure concerns one. */
  readonly duty?: DutyId | undefined
  /** Trigger event id if the failure concerns one. */
  readonly event?: TriggerEventId | undefined
}

/** Typed failure raised across duty operations. */
export class DutyError extends HarnessError {
  declare readonly code: DutyErrorCode
  /** Resident the failure concerns; `undefined` when the failure names none. */
  readonly resident: ResidentId | undefined
  /** Duty the failure concerns; `undefined` when the failure names none. */
  readonly duty: DutyId | undefined
  /** Trigger event the failure concerns; `undefined` when the failure names none. */
  readonly event: TriggerEventId | undefined

  /**
   * @param message - human-readable description of what failed.
   * @param code - stable taxonomy code.
   * @param options - optional error options including causal error and target ids.
   */
  constructor(message: string, code: DutyErrorCode, options?: DutyErrorOptions) {
    super(message, code, options)
    this.resident = options?.resident
    this.duty = options?.duty
    this.event = options?.event
  }
}
