/** Shared UI state between the Messages page and its in-place level-2 sidebar rail. */

/** Snapshot of shared Messages rail UI state. */
export interface MessagesRailSnapshot {
  /** Currently focused conversation id, or empty string before selection. */
  readonly selectedChannelId: string
  /** Whether the shared new-message dialog overlay is open. */
  readonly newSheetOpen: boolean
}

/** Reactive store coordinating Messages channel selection and the new-message sheet. */
export interface MessagesRailState {
  getSnapshot(): MessagesRailSnapshot
  subscribe(listener: () => void): () => void
  setSelectedChannelId(id: string): void
  setNewSheetOpen(open: boolean): void
}

/**
 * Create a lightweight observable store shared across `MessagesPage`, `MessagesSidebarView`, and `NewSheet` overlay.
 * @returns the store instance.
 */
export function createMessagesRailState(): MessagesRailState {
  let state: MessagesRailSnapshot = {
    selectedChannelId: '',
    newSheetOpen: false,
  }
  const listeners = new Set<() => void>()
  const set = (next: MessagesRailSnapshot): void => {
    if (next.selectedChannelId === state.selectedChannelId
      && next.newSheetOpen === state.newSheetOpen) return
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
  }
}
