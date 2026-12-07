/**
 * Failures of the build domain pack, each carrying a stable machine-readable error code.
 * @module @moonweaveai/cantilune-experimental-pack-build/errors
 */

/** Stable machine-readable codes of {@link PackBuildError}. */
export type PackBuildErrorCode =
  | 'PACK_BUILD_CONFIG'
  | 'PACK_BUILD_INVALID_TEMPLATE'
  | 'BUILD_IFC_PARSE'
  | 'BUILD_IFC_INVALID_EDIT'
  | 'BUILD_COMPLIANCE_INVALID'
  | 'BUILD_CAD_INVALID'
  | 'BUILD_PROFESSIONAL_SEAL_REFUSED'

/** Typed failure raised by the build domain pack's IFC, compliance, CAD, safety guard, template, or configuration layers. */
export class PackBuildError extends Error {
  /**
   * @param message - actionable failure text without credentials or Host paths.
   * @param code - stable machine-readable error code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, readonly code: PackBuildErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackBuildError'
  }
}
