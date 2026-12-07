/**
 * Typed error definitions for the hardware domain pack.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/errors
 */

/** Error codes thrown by the hardware domain pack. */
export type PackHardwareErrorCode =
  | 'PACK_HARDWARE_CONFIG'
  | 'WAVEFORM_INVALID_FORMAT'
  | 'WAVEFORM_SIGNAL_NOT_FOUND'
  | 'WAVEFORM_UNSUPPORTED_FORMAT'
  | 'WAVEFORM_LIMIT_EXCEEDED'
  | 'KICAD_REPORT_INVALID'
  | 'DATASHEET_INVALID'

/** Structured failure carrying a stable {@link PackHardwareErrorCode}. */
export class PackHardwareError extends Error {
  /** Machine-readable error code. */
  readonly code: PackHardwareErrorCode

  /**
   * Create a hardware pack error.
   * @param message - actionable failure summary.
   * @param code - machine-readable error code.
   * @param options - optional cause chain.
   */
  constructor(message: string, code: PackHardwareErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackHardwareError'
    this.code = code
  }
}
