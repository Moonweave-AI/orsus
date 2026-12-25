/** Archived-banner caption counting the group chats whose messages carry this Session's card. */
import type { ReactNode } from 'react'
import type { PropsRuntime, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { GroupEntity, MessageEntity, SessionEntity } from '../kinds.ts'
import type { SessionTranslate } from './translate.ts'

/** Entity sources and copy of the archived caption. */
export interface ArchivedReferenceNoteInjected {
  readonly hooks: {
    readonly messages: { getSnapshot(): KindView<MessageEntity>; subscribe(listener: () => void): () => void }
    readonly groups: { getSnapshot(): KindView<GroupEntity>; subscribe(listener: () => void): () => void }
    readonly workSessions: { getSnapshot(): KindView<SessionEntity>; subscribe(listener: () => void): () => void }
  }
  readonly t: SessionTranslate
}

/** Archived caption slot share and the injected sources. */
export type ArchivedReferenceNoteProps = Pick<PropsRuntime<'conversation.session.archivedNote'>, 'sessionId'> & {
  readonly useMessages: SnapshotSelectorHook<KindView<MessageEntity>>
  readonly useGroups: SnapshotSelectorHook<KindView<GroupEntity>>
  readonly useWorkSessions: SnapshotSelectorHook<KindView<SessionEntity>>
  readonly t: SessionTranslate
}

/**
 * Count the group chats that reference a Session with a message card.
 * @param props - the Session, message, group and work-session sources, and copy.
 * @returns the caption; without a referencing group chat it says only that the Session is read-only.
 */
export function ArchivedReferenceNote({ sessionId, useMessages, useGroups, useWorkSessions, t }: ArchivedReferenceNoteProps): ReactNode {
  const messages = useMessages(view => view.items)
  const groups = useGroups(view => view.items)
  const workSessions = useWorkSessions(view => view.items)
  // A card names either the product Session or the work session that follows it.
  const ids = new Set<string>([sessionId, ...workSessions.filter(item => item.sessionId === sessionId).map(item => String(item.id))])
  const chats = new Set<string>(groups.filter(group => group.kind !== 'dm' && !group.trashed).map(group => String(group.id)))
  const count = new Set(messages
    .filter(message => !message.deleted && chats.has(message.conv) && message.refs.some(ref => ref.kind === 'session' && ids.has(ref.id)))
    .map(message => message.conv)).size
  if (count === 0) return t('archivedUnreferenced')
  return t(count === 1 ? 'archivedReferencedOne' : 'archivedReferenced', { count: String(count) })
}
