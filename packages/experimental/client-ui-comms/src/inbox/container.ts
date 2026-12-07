/** Inject face of the Inbox page: reactive sources for the `hooks` compartment and the action runner. */

import type {
  KindView, Source, StoreResult, WorkspaceStore,
} from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity } from '../kinds.ts'

/** JSON input of a workspace action. */
export type InboxActionInput = Parameters<WorkspaceStore['act']>[1]

/** What the Inbox container injects into the page host. */
export interface InboxContainer {
  /** Sources the renderer binds to selector hooks; each snapshot keeps its reference until the selected value changes. */
  readonly hooks: {
    /** Cache of the `inbox` kind with its load and error state. */
    readonly inbox: Source<KindView<InboxEntity>>
    /** Every cached `inbox` item as the viewing member reads it. */
    readonly items: Source<readonly InboxEntity[]>
    /** Every cached person, for names and avatars. */
    readonly people: Source<readonly PersonEntity[]>
  }
  /**
   * Run a workspace action as the signed-in member.
   * @param name - action name, such as `allowRequest`.
   * @param input - JSON input of the action.
   * @returns the store result: applied with an undo handle, or the reason it was not.
   */
  readonly act: (name: string, input: InboxActionInput) => Promise<StoreResult>
  /**
   * Reload the `inbox` and `person` kinds after an error.
   * @returns after both reloads settled; a failure is on the kind's view.
   */
  readonly refetch: () => Promise<void>
}

/**
 * Create the inject face of the Inbox page and start loading the `inbox` and `person` kinds once.
 * @param store - the workspace store of the signed-in member.
 * @returns the container; create it once per store and reuse it for every mount.
 */
export function createInboxContainer(store: WorkspaceStore): InboxContainer {
  void store.load('inbox')
  void store.load('person')
  return {
    hooks: {
      inbox: store.selectKind('inbox'),
      items: store.project('inbox', item => item),
      people: store.project('person', person => person),
    },
    act: (name, input) => store.act(name, input),
    refetch: async () => {
      await store.refetch('inbox')
      await store.refetch('person')
    },
  }
}
