/**
 * Typed failure vocabulary for MCP Tasks protocol, lifetime, polling, input, and remote errors.
 *
 * @module @moonweaveai/orsus-mcp-client/task-error
 */

import { HarnessError } from '@moonweaveai/orsus-llm'

/** Stable machine codes for {@link McpTaskError}. */
export type McpTaskErrorCode =
  | 'MCP_TASK_UNDECLARED'
  | 'MCP_TASK_PROTOCOL_ERROR'
  | 'MCP_TASK_FAILED'
  | 'MCP_TASK_CANCELLED'
  | 'MCP_TASK_EXPIRED'
  | 'MCP_TASK_POLL_LIMIT'
  | 'MCP_TASK_TIMEOUT'
  | 'MCP_TASK_UNSUPPORTED_INPUT'
  | 'MCP_TASK_INPUT_DECLINED'
  | 'MCP_TASK_SERVER_ERROR'
  | 'MCP_TASK_OUTCOME_UNKNOWN'

/** Additional structured fields carried by {@link McpTaskError}. */
export interface McpTaskErrorOptions extends ErrorOptions {
  readonly taskId?: string
  readonly rpcCode?: number
}

/** Typed failure for MCP Tasks protocol, lifetime, polling, and remote errors. */
export class McpTaskError extends HarnessError {
  /** Remote MCP task identifier associated with this failure, when known. */
  readonly taskId: string | undefined
  /** JSON-RPC error code returned by the remote server, when applicable. */
  readonly rpcCode: number | undefined

  constructor(code: McpTaskErrorCode, message: string, options?: McpTaskErrorOptions) {
    super(message, code, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'McpTaskError'
    this.taskId = options?.taskId
    this.rpcCode = options?.rpcCode
  }
}
