/**
 * Typed structured errors raised by `ctx.channels` and its adapters.
 * @module @moonweaveai/cantilune-experimental-channels/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the channels subsystem. Messages name fields and ids, never message
 * text, credentials, or platform URLs.
 *
 * - `CHANNEL_ADAPTER_UNKNOWN`: no adapter is registered under the name.
 * - `CHANNEL_ADAPTER_DUPLICATE`: an adapter is already registered under the name.
 * - `CHANNEL_ADAPTER_INVALID`: an adapter name or limit is invalid.
 * - `CHANNEL_MESSAGE_INVALID`: an inbound message or outbound text is empty, too long, or malformed.
 * - `CHANNEL_MESSAGE_REJECTED`: the CloudEvents parser refused the message, for example because it is too large.
 * - `CHANNEL_THREAD_NOT_FOUND`: no thread has the id.
 * - `CHANNEL_APPROVAL_REQUIRED`: a send to a non-owner has no Agent to ask for approval.
 * - `CHANNEL_ROLE_FORBIDDEN`: a role change would create or alter an owner.
 * - `CHANNEL_CREDENTIAL_UNAVAILABLE`: a referenced credential resolves to nothing.
 * - `CHANNEL_SEND_FAILED`: the platform refused or did not answer an approved send.
 * - `CHANNEL_CLOSED`: the operation arrived after the service disposed.
 */
export type ChannelErrorCode =
  | 'CHANNEL_ADAPTER_UNKNOWN'
  | 'CHANNEL_ADAPTER_DUPLICATE'
  | 'CHANNEL_ADAPTER_INVALID'
  | 'CHANNEL_MESSAGE_INVALID'
  | 'CHANNEL_MESSAGE_REJECTED'
  | 'CHANNEL_THREAD_NOT_FOUND'
  | 'CHANNEL_APPROVAL_REQUIRED'
  | 'CHANNEL_ROLE_FORBIDDEN'
  | 'CHANNEL_CREDENTIAL_UNAVAILABLE'
  | 'CHANNEL_SEND_FAILED'
  | 'CHANNEL_CLOSED'

/** Structured failure raised by `ctx.channels` and its adapters. */
export class ChannelError extends HarnessError {
  declare readonly code: ChannelErrorCode
}
