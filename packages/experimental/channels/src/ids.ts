/**
 * Branded identifiers and principal vocabulary of `ctx.channels`.
 * @module @moonweaveai/cantilune-experimental-channels/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one conversation with one external counterpart on one adapter. */
export type ChannelThreadId = Branded<'ChannelThreadId'>

/**
 * Brand a channel thread id.
 * @param value - id derived by {@link channelThreadIdOf} or read from storage.
 * @returns the same string carrying the `ChannelThreadId` brand.
 */
export function ChannelThreadId(value: string): ChannelThreadId {
  return brandString<ChannelThreadId>(value)
}

/** Identifies one external sender on one adapter. */
export type ExternalPrincipalId = Branded<'ExternalPrincipalId'>

/**
 * Brand an external principal id.
 * @param value - id derived by {@link externalPrincipalIdOf} or read from storage.
 * @returns the same string carrying the `ExternalPrincipalId` brand.
 */
export function ExternalPrincipalId(value: string): ExternalPrincipalId {
  return brandString<ExternalPrincipalId>(value)
}

/** Every standing a sender can hold, from the verified owner to an unrecognized sender. */
export const PRINCIPAL_ROLES = ['owner', 'member', 'contact', 'unknown'] as const

/**
 * Standing of an external sender.
 * - `owner`: the verified owner; replies to this principal are routine.
 * - `member`: a member of the owner's organization.
 * - `contact`: a person the owner knows.
 * - `unknown`: any other sender; the default for a first message.
 */
export type PrincipalRole = (typeof PRINCIPAL_ROLES)[number]

/** Adapter instance names are lowercase segments so they can serve as CloudEvents source instances. */
export const ADAPTER_ID_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Derive the id of a sender.
 * @param adapter - adapter instance name.
 * @param externalId - platform sender id such as a Telegram user id or a lowercase mail address.
 * @returns a stable id, equal for every message of the same sender on that adapter.
 */
export function externalPrincipalIdOf(adapter: string, externalId: string): ExternalPrincipalId {
  return ExternalPrincipalId(`${adapter}/${encodeURIComponent(externalId)}`)
}

/**
 * Derive the id of a conversation.
 * @param adapter - adapter instance name.
 * @param conversationId - platform conversation id such as a Telegram chat id or a mail thread key.
 * @returns a stable id, equal for every message of the same conversation on that adapter.
 */
export function channelThreadIdOf(adapter: string, conversationId: string): ChannelThreadId {
  return ChannelThreadId(`${adapter}/${encodeURIComponent(conversationId)}`)
}
