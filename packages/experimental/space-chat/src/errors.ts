/**
 * Typed failures raised by space-chat.
 * @module @moonweaveai/cantilune-experimental-space-chat/errors
 */

/** Every space-chat failure code. Switch on `code`. */
export const SPACE_CHAT_ERROR_CODES = [
  'stopped',
  'channel-not-found',
  'message-not-found',
  'members-invalid',
  'scope-invalid',
  'content-invalid',
  'refs-invalid',
  'not-member',
  'actor-not-human',
  'not-projection',
  'task-store-required',
  'task-owner-seam',
  'space-invalid',
  'space-mismatch',
  'delivery-failed',
  'task-write-failed',
  'group-invalid',
  'session-invalid',
  'not-group',
  'not-creator',
  'group-deleted',
  'message-forbidden',
  'message-deleted',
  'reaction-invalid',
] as const

/** Stable discriminant of {@link SpaceChatError}. */
export type SpaceChatErrorCode = (typeof SPACE_CHAT_ERROR_CODES)[number]

/** Failure raised by space-chat. The message is safe to show to a caller. */
export class SpaceChatError extends Error {
  /** Stable code the caller can branch on. */
  readonly code: SpaceChatErrorCode

  /**
   * @param code - stable discriminant.
   * @param message - what the caller can change.
   * @param options - underlying failure, when another operation failed.
   */
  constructor(code: SpaceChatErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SpaceChatError'
    this.code = code
  }
}
