/** Shared UI state between the Messages page and its in-place level-2 sidebar rail. */

/** Snapshot of shared Messages rail UI state. */
export interface MessagesRailSnapshot {
  /** Currently focused conversation id, or empty string before selection. */
  readonly selectedChannelId: string
  /** Whether the shared new-message dialog overlay is open. */
  readonly newSheetOpen: boolean
  /** Count of mounted `MessagesSidebarView` instances (prevents double rails). */
  readonly mountedSidebarViewCount: number
}

/** Reactive store coordinating Messages channel selection, new-message sheet, and rail mount status. */
export interface MessagesRailState {
  getSnapshot(): MessagesRailSnapshot
  subscribe(listener: () => void): () => void
  setSelectedChannelId(id: string): void
  setNewSheetOpen(open: boolean): void
  /** Increment mounted sidebar view count; returns the matching decrement disposer. */
  mountSidebarView(): () => void
}

/**
 * Create a lightweight observable store shared across `MessagesPage`, `MessagesSidebarView`, and `NewSheet` overlay.
 * @returns the store instance.
 */
export function createMessagesRailState(): MessagesRailState {
  let state: MessagesRailSnapshot = {
    selectedChannelId: '',
    newSheetOpen: false,
    mountedSidebarViewCount: 0,
  }
  const listeners = new Set<() => void>()
  const set = (next: MessagesRailSnapshot): void => {
    if (next.selectedChannelId === state.selectedChannelId
      && next.newSheetOpen === state.newSheetOpen
      && next.mountedSidebarViewCount === state.mountedSidebarViewCount) return
    state = next
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setSelectedChannelId: (id) => { set({ ...state, selectedChannelId: id }) },
    setNewSheetOpen: (open) => { set({ ...state, newSheetOpen: open }) },
    mountSidebarView: () => {
      set({ ...state, mountedSidebarViewCount: state.mountedSidebarViewCount + 1 })
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        set({ ...state, mountedSidebarViewCount: Math.max(0, state.mountedSidebarViewCount - 1) })
      }
    },
  }
}
