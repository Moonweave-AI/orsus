/**
 * Typed failures of the memory tools. Each leaves stored facts and requests unchanged except
 * `MEMORY_TOOL_CONFIRMATION_FAILED`, which leaves the newly stored unconfirmed fact in place.
 */

import { HarnessError } from '@moonweaveai/orsus-llm'

/**
 * Stable failure taxonomy of the memory tools.
 *
 * - `MEMORY_TOOL_NO_AGENT`: the call carries no calling Agent, so no Session can be named as the source.
 * - `MEMORY_TOOL_NOT_RESIDENT`: the calling Session belongs to no resident; memory belongs to residents.
 * - `MEMORY_TOOL_INVALID_ARGUMENT`: an argument is invalid or requests a scope outside the calling Session’s workspace.
 * - `MEMORY_TOOL_NO_SOURCE_EVENT`: no observed `tool/call` event in the calling Session can serve as the fact's source.
 * - `MEMORY_TOOL_TURN_UNAVAILABLE`: the turn could not be marked untrusted, so the tool withheld the recalled evidence.
 * - `MEMORY_TOOL_CONFIRMATION_UNAVAILABLE`: `requestVerified` was set and no confirmation inbox exists; nothing was stored.
 * - `MEMORY_TOOL_CONFIRMATION_FAILED`: the fact was stored but its confirmation request could not be posted.
 * - `MEMORY_TOOL_APPROVAL_UNAVAILABLE`: human approval is required before deleting memory with closure, and no approval service
 *   or approver is available; nothing was deleted.
 * - `MEMORY_TOOL_FORGET_DENIED`: the human reviewer rejected or cancelled the memory forget request; nothing was deleted.
 * - `MEMORY_TOOL_INVALID_CONFIG`: the plugin configuration is inconsistent; raised at load, before any tool exists.
 * - `MEMORY_TOOL_RETENTION_UNAVAILABLE`: the mounted provider cannot publish completed turns; logged at load when retention is enabled.
 */
export type MemoryToolErrorCode =
  | 'MEMORY_TOOL_NO_AGENT'
  | 'MEMORY_TOOL_NOT_RESIDENT'
  | 'MEMORY_TOOL_INVALID_ARGUMENT'
  | 'MEMORY_TOOL_NO_SOURCE_EVENT'
  | 'MEMORY_TOOL_TURN_UNAVAILABLE'
  | 'MEMORY_TOOL_CONFIRMATION_UNAVAILABLE'
  | 'MEMORY_TOOL_CONFIRMATION_FAILED'
  | 'MEMORY_TOOL_APPROVAL_UNAVAILABLE'
  | 'MEMORY_TOOL_FORGET_DENIED'
  | 'MEMORY_TOOL_INVALID_CONFIG'
  | 'MEMORY_TOOL_RETENTION_UNAVAILABLE'

/** Typed memory-tool failure whose `code` is one closed taxonomy member. */
export class MemoryToolError extends HarnessError {
  declare readonly code: MemoryToolErrorCode
}
