/**
 * The pages a member opened, newest first, for Home's "Recently opened" section. Kept in this browser with the
 * rest of Home's view state.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/recents
 */

import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'

/** One opened page: its address and the name it showed. */
export interface HomeRecent {
  readonly to: string
  readonly label: string
}

/** Most pages kept per member. */
export const RECENT_PAGES_MAX = 8

/** Opened pages by member id. */
export interface RecentPages {
  readonly source: ObservableSnapshot<Readonly<Record<string, readonly HomeRecent[]>>>
  /**
   * Move a page to the front of a member's list. Home and Conversation addresses are not kept.
   * @param member - member who opened it.
   * @param page - address and shown name.
   */
  track(member: string, page: HomeRecent): void
  /**
   * Replace a member's list, to clear it or to undo a clear.
   * @param member - owner of the list.
   * @param pages - pages to keep.
   */
  readonly set: (member: string, pages: readonly HomeRecent[]) => void
}

/**
 * Create the persisted list of opened pages.
 * @returns the list and its writers.
 */
export function createRecentPages(): RecentPages {
  const source = createSnapshotStore<Readonly<Record<string, readonly HomeRecent[]>>>(
    {}, { persist: { name: 'orsus.home.recent-pages' } })
  const set = (member: string, pages: readonly HomeRecent[]): void => {
    source.set({ ...source.getSnapshot(), [member]: pages.slice(0, RECENT_PAGES_MAX) })
  }
  return {
    source,
    set,
    track(member, page) {
      if (!page.to.startsWith('#/') || page.to === '#/' || /^#\/(?:home|session)(?:[/?]|$)/.test(page.to)) return
      const current = source.getSnapshot()[member] ?? []
      if (current[0]?.to === page.to && current[0].label === page.label) return
      set(member, [page, ...current.filter(entry => entry.to !== page.to)])
    },
  }
}
