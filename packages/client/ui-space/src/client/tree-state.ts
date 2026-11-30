/** Browser-persisted folding of the sidebar Space tree. */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'

/** Whether the tree is expanded and which documents hide their child pages. */
export interface SpaceTreeState {
  readonly open: boolean
  readonly closedBranches: readonly string[]
}

/** The saved tree folding and the commands that change it. */
export interface SpaceTreeStore {
  readonly source: SnapshotStore<SpaceTreeState>
  readonly setOpen: (open: boolean) => void
  readonly setBranchOpen: (pageId: string, open: boolean) => void
}

const EXPANDED: SpaceTreeState = { open: true, closedBranches: [] }

function isTreeState(stored: Partial<SpaceTreeState> | null): boolean {
  return typeof stored?.open === 'boolean' && Array.isArray(stored.closedBranches)
}

/**
 * Create the tree folding store. A stored value of another shape reads as fully expanded.
 * @returns the observable folding and its two commands.
 */
export function createSpaceTreeStore(): SpaceTreeStore {
  const source = createSnapshotStore<SpaceTreeState>(EXPANDED, { persist: { name: 'dsh.ui-space.tree.v1' } })
  const stored: Partial<SpaceTreeState> | null = source.getSnapshot()
  if (!isTreeState(stored)) source.set(EXPANDED)
  return {
    source,
    setOpen: (open: boolean): void => { source.set({ ...source.getSnapshot(), open }) },
    setBranchOpen: (pageId: string, open: boolean): void => {
      const { closedBranches, ...state } = source.getSnapshot()
      const others = closedBranches.filter(id => id !== pageId)
      source.set({ ...state, closedBranches: open ? others : [...others, pageId] })
    },
  }
}
