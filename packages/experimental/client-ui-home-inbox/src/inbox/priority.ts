/**
 * Which Inbox list an item belongs to. The Host's Home counts and the Client's Inbox page and sidebar badge use these
 * rules, so they show one number. The file has no value imports.
 */

import type { InboxRequest } from '@moonweaveai/orsus-experimental-human-inbox/types'
/** The Inbox lists: requests that wait for a decision, updates to acknowledge, snoozed items, and handled items. */
export type InboxTab = 'prio' | 'other' | 'snoozed' | 'done'

/** Inbox section of agent lifecycle requests, which are decided on the agent's own surfaces. */
const AGENT_LIFECYCLE_SECTION = 'resident-lifecycle'

/**
 * Whether the Inbox and Home show an item at all.
 * @param item - Inbox item.
 * @returns false for agent lifecycle requests.
 */
export function isListed(item: { readonly section?: string | undefined }): boolean {
  return item.section !== AGENT_LIFECYCLE_SECTION
}

/** The fields of an Inbox item that place it in a list. */
export interface InboxPlacement {
  readonly kind: string
  readonly status: string
  /** The member's personal acknowledgement. */
  readonly dismissed?: boolean | undefined
  /** Deferred without a wake time. */
  readonly later?: boolean | undefined
  /** Epoch milliseconds the item returns. */
  readonly snoozedUntil?: number | undefined
}

/**
 * Whether an item kind only needs acknowledging.
 * @param kind - item kind.
 * @returns true for updates and mentions, which are marked done instead of decided.
 */
export function isAck(kind: string): boolean {
  return kind === 'info' || kind === 'mention'
}

/**
 * Whether the viewer put an item in Snoozed and its wake time has not passed.
 * @param item - Inbox item.
 * @param now - epoch milliseconds.
 * @returns true while the item waits.
 */
export function isSnoozed(item: InboxPlacement, now: number): boolean {
  return item.later === true || (item.snoozedUntil ?? 0) > now
}

/**
 * Whether an item has been handled: decided, answered, withdrawn, resolved, or acknowledged by the viewer.
 * @param item - Inbox item.
 * @returns true when the item belongs in Done.
 */
export function isInboxItemDone(item: InboxPlacement): boolean {
  return item.status !== 'open' || item.dismissed === true
}

/**
 * The list an item belongs to now. Snoozed items return when the wake time passes.
 * @param item - Inbox item.
 * @param now - epoch milliseconds.
 * @returns the list; `prio` is what waits for the member.
 */
export function tabOf(item: InboxPlacement, now: number): InboxTab {
  if (isInboxItemDone(item)) return 'done'
  if (isSnoozed(item, now)) return 'snoozed'
  return isAck(item.kind) ? 'other' : 'prio'
}

/** Start of the stored title of a workspace action an agent asked for. */
const REQUEST_TITLE_PREFIX = 'Approval requested: '

/**
 * The workspace request of an item. An item stored without one is recognised by its title and reads as unknown.
 * @param title - stored item title.
 * @param request - stored request, when present.
 * @returns the request, or undefined for any other item.
 */
export function requestOf(title: string, request: InboxRequest | undefined): InboxRequest | undefined {
  if (request !== undefined) return request
  return title.startsWith(REQUEST_TITLE_PREFIX) ? { action: '', text: { key: '' } } : undefined
}
