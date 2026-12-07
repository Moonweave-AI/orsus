/**
 * Mapping of Space change events to automation events.
 * @module @moonweaveai/cantilune-experimental-automations/space-events
 */

import type { CommentMentioned, SpaceRecordEvent } from '@moonweaveai/cantilune-space'
import type { AutomationEvent, EventData, TriggerKind } from './types.ts'

const KINDS: Readonly<Record<SpaceRecordEvent['kind'], TriggerKind>> = {
  created: 'record.created',
  'status-changed': 'record.status.changed',
  'property-changed': 'record.property.changed',
  'comment-created': 'comment.created',
  'button-pressed': 'record.button',
}

const MENTION_TEXT_CHARS = 500

/**
 * Convert a Space record event. Events caused by people and by the Host are `internal`: Space has no
 * untrusted authors.
 * @param event - the Space event.
 * @param id - unique id for this occurrence.
 * @param at - epoch milliseconds of the occurrence.
 * @returns the automation event.
 */
export function fromRecordEvent(event: SpaceRecordEvent, id: string, at: number): AutomationEvent {
  const data: Record<string, string> = {}
  if (event.propertyId !== undefined) data.propertyId = event.propertyId
  if (event.from !== undefined && event.from !== null) data.from = event.from
  if (event.to !== undefined) data.to = event.to
  if (event.commentId !== undefined) data.commentId = event.commentId
  return { id, kind: KINDS[event.kind], pageId: event.pageId, actor: event.actorId, at, trust: 'internal', data }
}

/**
 * Convert an @-mention of a Space AI member.
 * @param mention - the Space mention event.
 * @param id - unique id for this occurrence.
 * @param at - epoch milliseconds of the occurrence.
 * @returns the automation event.
 */
export function fromMention(mention: CommentMentioned, id: string, at: number): AutomationEvent {
  const data: EventData = { agent: mention.agent.id, text: mention.comment.body.slice(0, MENTION_TEXT_CHARS) }
  return { id, kind: 'mention', pageId: mention.page.id, actor: mention.comment.authorId, at, trust: 'internal', data }
}
