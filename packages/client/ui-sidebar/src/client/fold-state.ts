/** Folded navigation groups, persisted in this browser. */
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { NavigationGroupId } from './navigation.ts'

const STORAGE_KEY = 'dsh.sidebar.folded-groups'

/** The folded groups and the command that changes one. */
export interface GroupFolds {
  readonly folded: ObservableSnapshot<readonly NavigationGroupId[]>
  setFolded(id: NavigationGroupId, folded: boolean): void
}

/**
 * Restore the saved folds. Storage failures keep the folds for this page only.
 * @returns the fold source and its command.
 */
export function createGroupFolds(): GroupFolds {
  const store = createSnapshotStore<readonly NavigationGroupId[]>([], { persist: { name: STORAGE_KEY } })
  // The saved value comes from browser storage, so anything but a list reads as no folds.
  if (!Array.isArray(store.getSnapshot())) store.set([])
  return {
    folded: store,
    setFolded: (id, folded) => {
      const rest = store.getSnapshot().filter(group => group !== id)
      store.set(folded ? [...rest, id] : rest)
    },
  }
}
