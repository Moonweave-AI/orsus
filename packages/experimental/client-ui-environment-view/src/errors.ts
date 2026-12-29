/** Failures of the environment view and takeover. @module */

/** Stable failure classes; messages carry no Host paths or credentials. */
export type EnvironmentViewErrorCode =
  | 'VIEW_NOT_BOUND'
  | 'VIEW_UNSUPPORTED'
  | 'VIEW_SURFACE_UNAVAILABLE'
  | 'VIEW_TAKEOVER_ACTIVE'
  | 'VIEW_NO_TAKEOVER'
  | 'VIEW_CONNECT'
  | 'VIEW_SCREEN_SILENT'
  | 'VIEW_CLOSED'
  | 'VIEW_INVALID_INPUT'
  | 'VIEW_INPUT_RELEASE_FAILED'
  | 'VIEW_LOG_FAILED'
  | 'HOST_SCREEN_UNAVAILABLE'
  | 'HOST_SCREEN_PERMISSION_REQUIRED'
  | 'ENVIRONMENT_PROVIDER_UNAVAILABLE'
  | 'AGENT_TAB_UNAVAILABLE'
  | 'ENVIRONMENT_NOT_IN_CHARTER'
  | 'ENVIRONMENT_STILL_IN_CHARTER'
  | 'ENVIRONMENT_IN_USE'

/** A view or takeover request that cannot be served. */
export class EnvironmentViewError extends Error {
  /**
   * @param message - actionable description without Host paths.
   * @param code - stable failure class.
   * @param options - underlying cause.
   */
  constructor(message: string, readonly code: EnvironmentViewErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'EnvironmentViewError'
  }
}
