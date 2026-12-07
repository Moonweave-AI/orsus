/**
 * Typed failures raised by the heartbeat plugin.
 * @module @moonweaveai/cantilune-experimental-heartbeat/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable failure taxonomy of the heartbeat plugin.
 *
 * - `HEARTBEAT_INVALID_SPEC`: a charter `heartbeat` section cannot run with the plugin defaults, or a plugin setting is invalid.
 */
export type HeartbeatErrorCode = 'HEARTBEAT_INVALID_SPEC'

/** Typed heartbeat failure; `code` is one closed taxonomy member. */
export class HeartbeatError extends HarnessError {
  declare readonly code: HeartbeatErrorCode
}
