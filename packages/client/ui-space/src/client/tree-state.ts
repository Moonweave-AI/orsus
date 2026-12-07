/** Browser-persisted folding of the sidebar Space tree. */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/cantilune-client-store'

/** Whether the tree is expanded and which branches the user explicitly opened or closed. */
export interface SpaceTreeState {
  readonly open: boolean
  readonly openBranches: readonly string[]
  readonly closedBranches: readonly string[]
}

/** The saved tree folding and the commands that change it. */
export interface SpaceTreeStore {
  readonly source: SnapshotStore<SpaceTreeState>
  readonly setOpen: (open: boolean) => void
  readonly setBranchOpen: (pageId: string, open: boolean) => void
}

const DEFAULT_STATE: SpaceTreeState = { open: true, openBranches: [], closedBranches: [] }

function isTreeState(stored: Partial<SpaceTreeState> | null): boolean {
  return typeof stored?.open === 'boolean' && Array.isArray(stored.openBranches) && Array.isArray(stored.closedBranches)
}

/**
 * Create the tree folding store. Branches default to collapsed unless expanded by the user or on the active page path.
 * @returns the observable folding and its two commands.
 */
export function createSpaceTreeStore(): SpaceTreeStore {
  const source = createSnapshotStore<SpaceTreeState>(DEFAULT_STATE, { persist: { name: 'dsh.ui-space.tree.v1' } })
  const stored: Partial<SpaceTreeState> | null = source.getSnapshot()
  if (!isTreeState(stored)) source.set(DEFAULT_STATE)
  return {
    source,
    setOpen: (open: boolean): void => { source.set({ ...source.getSnapshot(), open }) },
    setBranchOpen: (pageId: string, open: boolean): void => {
      const { openBranches, closedBranches, ...state } = source.getSnapshot()
      const nextOpen = openBranches.filter(id => id !== pageId)
      const nextClosed = closedBranches.filter(id => id !== pageId)
      source.set({
        ...state,
        openBranches: open ? [...nextOpen, pageId] : nextOpen,
        closedBranches: open ? nextClosed : [...nextClosed, pageId],
      })
    },
  }
}
