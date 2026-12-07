/**
 * Typed failures raised by the agent bus.
 * @module @moonweaveai/cantilune-experimental-agent-bus/errors
 */

/** Every bus failure code. Switch on `code`. */
export const BUS_ERROR_CODES = [
  'config-invalid',
  'sender-spoofed',
  'model-hop',
  'model-caused-by',
  'cause-mismatch',
  'thread-required',
  'thread-not-found',
  'thread-frozen',
  'thread-closed',
  'not-participant',
  'reply-forbidden',
  'pair-rate',
  'loop-frozen',
  'budget-frozen',
  'directory-required',
  'circle-empty',
  'escalation-unavailable',
  'content-invalid',
  'refs-invalid',
  'deadline-invalid',
  'recipient-empty',
  'delivery-failed',
  'freeze-forbidden',
  'not-frozen',
  'stopped',
  'topic-invalid',
  'budget-invalid',
  'participants-invalid',
] as const

/** Stable discriminant of {@link BusError}. */
export type BusErrorCode = (typeof BUS_ERROR_CODES)[number]

/** Failure raised by the agent bus. The message is safe to show to the model. */
export class BusError extends Error {
  /** Stable code the caller can branch on. */
  readonly code: BusErrorCode

  /**
   * @param code - stable discriminant.
   * @param message - what the caller can change.
   */
  constructor(code: BusErrorCode, message: string) {
    super(message)
    this.name = 'BusError'
    this.code = code
  }
}
