/**
 * Visible Inbox sections and which decisions each item accepts.
 * The controller passes a recipient's active deferral as the effective section.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/sections
 */

import {
  DECISION_KINDS, INBOX_DECISIONS, INBOX_SECTIONS,
  type InboxDecisionAuthority, type InboxDecisionName, type InboxSection,
} from './types.ts'

export { DECISION_KINDS, INBOX_DECISIONS, INBOX_SECTIONS }
export type { InboxDecisionName, InboxSection }

/** Section value the page shows under Later. */
const LATER_SECTION = 'later'

/** Tabs the page shows: Priority holds the open decisions, Other holds every remaining item. */
export const INBOX_TABS = ['important', 'other'] as const

/** One visible tab. */
export type InboxTab = (typeof INBOX_TABS)[number]

/**
 * Place an item on a tab.
 * @param section - the item's wire section.
 * @returns `important` for an open decision; otherwise `other`, which also holds Later and cleared items.
 */
export function tabOf(section: InboxSection): InboxTab {
  return section === 'important' ? 'important' : 'other'
}

/**
 * Whether the kind is settled with approve or reject.
 * @param kind - stored item kind.
 * @returns true for approval, draft, requisition, and proposal.
 */
export function isDecisionKind(kind: string): boolean {
  return (DECISION_KINDS as readonly string[]).includes(kind)
}

/**
 * Place one stored item into a visible section. Each item is placed once: a non-open state is Cleared, an open item
 * whose stored section is `later` is Later, any other open decision kind is Important, and every remaining open
 * item is Other.
 * @param item - the kind, lifecycle state, and stored section.
 * @returns the visible section.
 */
export function sectionOf(item: { readonly kind: string; readonly state: string; readonly storedSection: string }): InboxSection {
  if (item.state !== 'open') return 'cleared'
  if (item.storedSection === LATER_SECTION) return 'later'
  return isDecisionKind(item.kind) || item.kind === 'question' ? 'important' : 'other'
}

/**
 * Decisions the page offers for one item. Cleared items offer none.
 * @param item - the kind, lifecycle state, and whether an ordinary Session answers the request itself.
 * @returns approve and reject, done, or nothing. A question is answered, never decided, and a mirrored request is
 * decided in its Session.
 */
export function actionsFor(
  item: { readonly kind: string; readonly state: string; readonly mirrored?: boolean },
): readonly InboxDecisionName[] {
  if (item.state !== 'open' || item.kind === 'question' || item.mirrored === true) return []
  return isDecisionKind(item.kind) ? ['approved', 'rejected'] : ['done']
}

/** The Host-projected authority of one item, when it has any. */
interface Authorized {
  readonly authority?: Pick<InboxDecisionAuthority, 'canApprove' | 'canReject'>
}

/**
 * Whether the Host's authority check lets the viewer send a decision.
 * @param item - the item with its projected authority.
 * @param decision - the decision to apply.
 * @returns false when the projection refuses this approval or rejection.
 */
export function permits(item: Authorized, decision: InboxDecisionName): boolean {
  if (decision === 'approved') return item.authority?.canApprove !== false
  return decision !== 'rejected' || item.authority?.canReject !== false
}

/**
 * Whether one item accepts a decision from the viewer.
 * @param item - the kind, lifecycle state, and projected authority.
 * @param decision - the decision to apply.
 * @returns true when {@link actionsFor} includes it and {@link permits} allows it.
 */
export function accepts(
  item: { readonly kind: string; readonly state: string; readonly mirrored?: boolean } & Authorized, decision: InboxDecisionName,
): boolean {
  return actionsFor(item).includes(decision) && permits(item, decision)
}

/**
 * Ids in `selected` that accept `decision`, in list order.
 * @param items - the items the page is showing.
 * @param selected - checked ids.
 * @param decision - the decision the batch would send.
 * @returns the ids to send. Empty when none apply.
 */
export function applicableIds(
  items: readonly ({ readonly id: string; readonly kind: string; readonly state: string; readonly mirrored?: boolean } & Authorized)[],
  selected: readonly string[],
  decision: InboxDecisionName,
): string[] {
  const chosen = new Set(selected)
  return items.filter(item => chosen.has(item.id) && accepts(item, decision)).map(item => item.id)
}

/**
 * Move the reading cursor one step, or land on an end when nothing is current.
 * @param ids - visible ids, in list order.
 * @param current - the focused id, when one is focused.
 * @param direction - `1` moves down (`j`), `-1` moves up (`k`).
 * @returns the id to focus. Stays put at an end. Undefined when the list is empty.
 */
/** What a reading-column key does. */
export type ReadingKey = InboxDecisionName | 'next' | 'prev' | 'toggle-read' | 'choice-1' | 'choice-2' | 'choice-3'

/**
 * Map a keyboard key to a reading action. Anything else is ignored.
 * @param key - `KeyboardEvent.key`.
 * @returns the action, or undefined when the page does not use the key.
 */
export function readingKey(key: string): ReadingKey | undefined {
  switch (key) {
    case 'j': return 'next'
    case 'k': return 'prev'
    case 'a': return 'approved'
    case 'r': return 'rejected'
    case 'e': return 'done'
    case 'u': return 'toggle-read'
    case '1': return 'choice-1'
    case '2': return 'choice-2'
    case '3': return 'choice-3'
    default: return undefined
  }
}

/**
 * Move the reading cursor one step, or land on an end when nothing is current.
 * @param ids - visible ids, in list order.
 * @param current - the focused id, when one is focused.
 * @param direction - `1` moves down (`j`), `-1` moves up (`k`).
 * @returns the id to focus. Stays put at an end. Undefined when the list is empty.
 */
export function moveFocus(ids: readonly string[], current: string | undefined, direction: 1 | -1): string | undefined {
  if (ids.length === 0) return undefined
  const index = current === undefined ? -1 : ids.indexOf(current)
  if (index === -1) return direction === 1 ? ids[0] : ids[ids.length - 1]
  const next = index + direction
  if (next < 0 || next >= ids.length) return ids[index]
  return ids[next]
}
