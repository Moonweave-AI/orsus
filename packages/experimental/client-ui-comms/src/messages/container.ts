/** Container of the Messages page: sources, actions, and loading read from the workspace store. */

import type { KindView, Source, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { GroupEntity, InboxEntity, MessageEntity, PersonEntity } from '../kinds.ts'
import type { ActFn } from './types.ts'

/** Reactive sources the renderer binds to `useGroups`, `useMessages`, `usePeople`, and `useInbox`. */
export type MessagesHooks = {
  readonly groups: Source<KindView<GroupEntity>>
  readonly messages: Source<KindView<MessageEntity>>
  readonly people: Source<KindView<PersonEntity>>
  readonly inbox: Source<KindView<InboxEntity>>
}

/** The inject face of the Messages page. */
export interface MessagesInjected {
  /** Private reactive sources bound to framework hooks by the renderer. */
  readonly hooks: MessagesHooks
  /** Run a workspace action by name. */
  readonly act: ActFn
  /** Reload the four kinds after a failed load. */
  readonly reload: () => void
  /** Person id of the viewing member; empty until `viewer` names one. */
  readonly self: string
}

/**
 * Build the inject face of the Messages page over the workspace store and start loading its kinds.
 * @param store - the workspace store of the signed-in member.
 * @param viewer - person id of the viewing member, read each time the face is read so a member change is followed.
 * @returns the face; its sources keep their references for the life of the store.
 */
export function createMessagesContainer(store: WorkspaceStore, viewer: () => string = () => ''): MessagesInjected {
  const hooks: MessagesHooks = {
    groups: store.selectKind('group'),
    messages: store.selectKind('message'),
    people: store.selectKind('person'),
    inbox: store.selectKind('inbox'),
  }
  for (const kind of ['group', 'message', 'person', 'inbox'] as const) void store.load(kind)
  return {
    hooks,
    act: (name, input) => store.act(name, input),
    reload: () => { void store.refetch() },
    get self() { return viewer() },
  }
}
