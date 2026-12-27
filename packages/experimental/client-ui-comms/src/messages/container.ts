/** Container of the Messages page: sources, actions, and loading read from the workspace store. */

import type { EntityBase, KindName, KindView, Source, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ActivityEntry, EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { GroupEntity, InboxEntity, MessageEntity, PersonEntity } from '../kinds.ts'
import type { ActFn } from './types.ts'

/** The fields the page reads from a `project` entity. */
export interface NamedEntity extends EntityBase {
  readonly name: string
}

/** The fields the reference picker reads from a `file` entity. */
export interface FileRow extends NamedEntity {
  readonly kind: string
  readonly size: number
  readonly trashed?: boolean
}

/** Reactive sources the renderer binds to `useGroups`, `useMessages`, `usePeople`, and `useInbox`. */
export type MessagesHooks = {
  readonly groups: Source<KindView<GroupEntity>>
  readonly messages: Source<KindView<MessageEntity>>
  readonly people: Source<KindView<PersonEntity>>
  readonly inbox: Source<KindView<InboxEntity>>
  readonly projects: Source<KindView<NamedEntity>>
  readonly files: Source<KindView<FileRow>>
  /** Whether the connection to the workspace is lost. */
  readonly offline: Source<boolean>
}

/** The inject face of the Messages page. */
export interface MessagesInjected {
  /** Private reactive sources bound to framework hooks by the renderer. */
  readonly hooks: MessagesHooks
  /** Run a workspace action by name. */
  readonly act: ActFn
  /** Reload the four kinds after a failed load. */
  readonly reload: () => void
  /** Newest changes to one group; `undefined` when the Host could not be read. */
  readonly loadActivity: (groupId: string) => Promise<readonly ActivityEntry[] | undefined>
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
    projects: store.selectKind('project' as KindName) as Source<KindView<NamedEntity>>,
    files: store.selectKind('file' as KindName) as Source<KindView<FileRow>>,
    offline: store.select(state => state.link === 'reconnecting' || state.link === 'closed'),
  }
  for (const kind of ['group', 'message', 'person', 'inbox'] as const) void store.load(kind)
  // Projects and files only fill the task dialog and reference picker, which stay usable while these kinds are absent.
  for (const kind of ['project', 'file']) void store.load(kind as KindName).catch((_absentKind: unknown) => undefined)
  return {
    hooks,
    // A conversation the reader has open shows no number while the Host records the read.
    act: (name, input) => {
      const read = name === 'markGroupRead'
        ? hooks.groups.getSnapshot().items.find(group => group.id === (input as { readonly id?: unknown }).id)
        : undefined
      return read === undefined
        ? store.act(name, input)
        : store.act(name, input, { optimistic: [{ kind: 'group', id: read.id, value: { ...read, unread: 0 } }] })
    },
    reload: () => { void store.refetch() },
    loadActivity: async (groupId) => {
      const read = await store.activity({ entityKind: 'group', entityId: groupId as EntityId, limit: 12 })
      return read.ok ? read.value.items : undefined
    },
    get self() { return viewer() },
  }
}
