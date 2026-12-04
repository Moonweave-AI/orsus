/** Failures of {@link McpEnvironmentPlacement}. @module */

/** Stable failure classes of a placement request. */
export type McpPlacementErrorCode =
  | 'MCP_PLACEMENT_OWNER'
  | 'MCP_PLACEMENT_NOT_BOUND'
  | 'MCP_PLACEMENT_UNSUPPORTED'

/** A placement request that cannot be served; messages carry no Host paths or credentials. */
export class McpPlacementError extends Error {
  /**
   * @param message - actionable description without Host paths.
   * @param code - stable failure class.
   * @param options - underlying cause.
   */
  constructor(message: string, readonly code: McpPlacementErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'McpPlacementError'
  }
}
