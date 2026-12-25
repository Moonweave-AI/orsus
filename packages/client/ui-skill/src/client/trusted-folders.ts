/** Client state of the trusted-folder controls: the Host's two lists, one pending change, and the last failure. */

import type { RemoteResult, SkillFoldersView } from '@moonweaveai/orsus-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'

/** What the controls render. */
export interface TrustedFoldersState {
  /** The lists as last read; absent before the first successful read. */
  readonly view?: SkillFoldersView
  /** Folder whose change is in flight. */
  readonly pending?: string
  /** `forbidden` outside the owner session; otherwise the Host's message. */
  readonly failure?: 'forbidden' | { readonly message: string }
  /** Path of the folder opened last from these controls. */
  readonly opened?: string
}

/** Ask for a folder and make it a Workspace; null when the person cancels, a rejection when it could not be opened. */
export type OpenFolder = () => Promise<{ readonly path: string } | null>

/** The `skillFolders` Remote methods the controls call. */
export interface SkillFoldersRemote {
  /** Read both lists. */
  list(): Promise<RemoteResult<SkillFoldersView>>
  /** Trust an offered folder. */
  trust(folder: string): Promise<RemoteResult<SkillFoldersView>>
  /** Withdraw a trusted folder. */
  withdraw(folder: string): Promise<RemoteResult<SkillFoldersView>>
}

/** Actions and state the controls receive. */
export interface TrustedFoldersFace {
  /** Read the lists again. */
  readonly refresh: () => void
  /** Trust an offered folder. */
  readonly trust: (folder: string) => void
  /** Withdraw a trusted folder. */
  readonly withdraw: (folder: string) => void
  /** Whether this composition can open a folder. */
  readonly canOpen: () => boolean
  /** Ask for a folder, make it a Workspace, and read the lists again. */
  readonly open: () => void
  readonly hooks: { readonly trustedFolders: SnapshotStore<TrustedFoldersState> }
}

/**
 * Create the shared state of the trusted-folder controls.
 * @param remote - the Host's `skillFolders` namespace.
 * @param changed - runs after the Host accepts a change, so cached skill catalogs are dropped.
 * @param opener - looks up the command that opens a folder, absent in a composition without Spaces.
 * @returns the face both controls bind.
 */
export function createTrustedFolders(
  remote: SkillFoldersRemote, changed: () => void, opener: () => OpenFolder | undefined,
): TrustedFoldersFace {
  const store = createSnapshotStore<TrustedFoldersState>({})
  // A later request's answer wins: an older read must not restore a list a change replaced.
  let latest = 0
  const run = (
    request: () => Promise<RemoteResult<SkillFoldersView>>,
    { pending, outcome }: {
      readonly pending?: string
      /** What opening a folder led to; the opened folder is named only with the list that was read after it. */
      readonly outcome?: Pick<TrustedFoldersState, 'opened' | 'failure'>
    } = {},
  ): void => {
    const turn = ++latest
    const { view, opened } = store.getSnapshot()
    const kept = { ...view !== undefined && { view }, ...opened !== undefined && { opened } }
    store.set({
      ...kept, ...pending !== undefined && { pending }, ...outcome?.failure !== undefined && { failure: outcome.failure },
    })
    void request().then((result) => {
      if (result.ok && pending !== undefined) changed()
      if (turn !== latest) return
      if (result.ok) {
        store.set({ ...kept, view: result.value, ...outcome })
        return
      }
      const failure = result.error.code === 'skill-folders/forbidden' ? 'forbidden' : { message: result.error.message }
      store.set({ ...kept, failure })
    })
  }
  const refresh = (): void => { run(() => remote.list()) }
  return {
    refresh,
    canOpen: () => opener() !== undefined,
    open: () => {
      void opener()?.().then((folder) => {
        if (folder !== null) run(() => remote.list(), { outcome: { opened: folder.path } })
      }, (error: unknown) => {
        // The folder can be a Workspace already although it was not linked, so the lists are read again as well.
        run(() => remote.list(), { outcome: { failure: { message: error instanceof Error ? error.message : String(error) } } })
      })
    },
    trust: (folder) => { run(() => remote.trust(folder), { pending: folder }) },
    withdraw: (folder) => { run(() => remote.withdraw(folder), { pending: folder }) },
    hooks: { trustedFolders: store },
  }
}
