/**
 * Typed failures raised by the user model.
 * @module @moonweaveai/cantilune-experimental-user-model/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable failure taxonomy of the user model. Every code leaves stored items unchanged.
 *
 * - `USER_MODEL_INVALID_REQUEST`: an input is malformed, for example a key, a time window, a time zone, or a text over the limit.
 * - `USER_MODEL_HUMAN_ONLY`: the action needs a human principal and the caller is an agent, a tool, or runs inside an agent turn.
 * - `USER_MODEL_SENSITIVE`: an inferred routine falls in a category or names a term the user model never infers.
 * - `USER_MODEL_NOT_FOUND`: the item is missing, belongs to another resident, or is no longer current.
 * - `USER_MODEL_CORRUPT`: a current fact in the `user-model` scope does not parse; answers are refused until it is corrected.
 */
export type UserModelErrorCode =
  | 'USER_MODEL_INVALID_REQUEST'
  | 'USER_MODEL_HUMAN_ONLY'
  | 'USER_MODEL_SENSITIVE'
  | 'USER_MODEL_NOT_FOUND'
  | 'USER_MODEL_CORRUPT'

/** Typed user model failure; `code` is one closed taxonomy member. */
export class UserModelError extends HarnessError {
  declare readonly code: UserModelErrorCode
}
