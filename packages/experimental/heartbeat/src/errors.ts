/**
 * Typed failures raised by the heartbeat plugin.
 * @module @moonweaveai/orsus-experimental-heartbeat/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'

/**
 * Stable failure taxonomy of the heartbeat plugin.
 *
 * - `HEARTBEAT_INVALID_SPEC`: a charter `heartbeat` section cannot run with the plugin defaults, or a plugin setting is invalid.
 * - `HEARTBEAT_INVALID_EVENT`: a proactive event submitted to the event bus is missing required fields or malformed.
 * - `HEARTBEAT_CIRCUIT_OPEN`: a resident or agenda circuit breaker is open under failure or burst backoff.
 * - `HEARTBEAT_REVISION_CONFLICT`: an async background task checkpoint expected a stale revision.
 * - `HEARTBEAT_TASK_NOT_FOUND`: an async background task id is not registered.
 * - `HEARTBEAT_TASK_INVALID_STATE`: an async background task transition is not permitted in its current state.
 * - `HEARTBEAT_DREAMER_FAILED`: the read-only cold-start dreamer could not persist or read checkpoint notes.
 */
export type HeartbeatErrorCode =
  | 'HEARTBEAT_INVALID_SPEC'
  | 'HEARTBEAT_INVALID_EVENT'
  | 'HEARTBEAT_CIRCUIT_OPEN'
  | 'HEARTBEAT_REVISION_CONFLICT'
  | 'HEARTBEAT_TASK_NOT_FOUND'
  | 'HEARTBEAT_TASK_INVALID_STATE'
  | 'HEARTBEAT_DREAMER_FAILED'

/** Typed heartbeat failure; `code` is one closed taxonomy member. */
export class HeartbeatError extends HarnessError {
  declare readonly code: HeartbeatErrorCode
}
