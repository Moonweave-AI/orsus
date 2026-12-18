/** Structured failures of the Electron agent browser tab runtime. @module */

/** Stable failure classes for Electron agent browser tab operations. */
export type AgentBrowserTabErrorCode =
  | 'AGENT_TAB_CONFIG'
  | 'AGENT_TAB_BRIDGE_UNAVAILABLE'
  | 'AGENT_TAB_OPEN_FAILED'
  | 'AGENT_TAB_CLOSED'
  | 'AGENT_TAB_PARTITION_CLEAR_FAILED'
  | 'AGENT_TAB_LISTEN'
  | 'AGENT_TAB_COMMAND_TIMEOUT'
  | 'AGENT_TAB_NAVIGATION_BLOCKED'
  | 'AGENT_TAB_CDP_REFUSED'
  | 'AGENT_TAB_TAKEOVER_ACTIVE'
  | 'AGENT_TAB_SIGNIN_REQUIRED'

/** Typed error raised when an agent browser tab or its scoped CDP relay cannot complete a request. */
export class AgentBrowserTabError extends Error {
  /**
   * @param message - Actionable error description without secrets.
   * @param code - Stable failure discriminant.
   * @param options - Optional underlying cause.
   */
  constructor(message: string, readonly code: AgentBrowserTabErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AgentBrowserTabError'
  }
}
