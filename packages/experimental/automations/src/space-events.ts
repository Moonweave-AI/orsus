/**
 * Mapping of Space change events to automation events.
 * @module @moonweaveai/orsus-experimental-automations/space-events
 */

import type { CommentMentioned, GroupMessagePosted, SpaceRecordEvent } from '@moonweaveai/orsus-space'
import type { AutomationEvent, EventData, TriggerKind } from './types.ts'

const KINDS: Readonly<Record<SpaceRecordEvent['kind'], TriggerKind>> = {
  created: 'record.created',
  'status-changed': 'record.status.changed',
  'property-changed': 'record.property.changed',
  'comment-created': 'comment.created',
  'button-pressed': 'record.button',
}

const MENTION_TEXT_CHARS = 500
const MESSAGE_TEXT_CHARS = 5000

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

/**
 * Convert a message that a person wrote in a chat group. It names no Space, because a group belongs to its members;
 * the caller limits it to rules whose authorizer is one of them.
 * @param posted - the message.
 * @returns the automation event.
 */
export function fromGroupMessage(posted: GroupMessagePosted): AutomationEvent {
  return {
    id: `message:${posted.messageId}`, kind: 'chat.message', actor: posted.authorId, at: posted.at, trust: 'internal',
    data: { channel: posted.groupName, source: 'orsus', group: posted.groupId, messageId: posted.messageId, sender: posted.authorId, text: posted.text.slice(0, MESSAGE_TEXT_CHARS) },
  }
}
