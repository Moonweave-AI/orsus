/** Authorized Space page titles and navigation for optional global search. */
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import type { SpaceScreenStore } from './store.ts'
import { displayPageTitle } from './page-title.ts'
import type { SpaceScreen } from './store-types.ts'

/** Title and navigation for one currently readable ordinary Space page. */
export interface SpacePalettePage {
  /** Stable display key for this result. */
  readonly key: string
  readonly title: string
  /**
   * Open the page through Space navigation.
   * @returns true if the result was still authorized.
   */
  open(): boolean
}

/** Read-only search projection owned by the active Space screen. */
export interface UiSpaceSearch {
  /**
   * Read searchable page titles.
   * @returns titles in the active authorized Space.
   */
  pages(): readonly SpacePalettePage[]
  /**
   * Find body matches through the active member connection.
   * @param query - search terms.
   * @param signal - cancellation for a superseded search.
   * @returns matching pages that still belong to the authorized view, in the Host's rank order.
   */
  search(query: string, signal: AbortSignal): Promise<readonly SpacePalettePage[]>
  /**
   * Observe changes in available pages or current Space identity.
   * @param listener - notified after replacing the projection.
   * @returns observer disposer.
   */
  subscribe(listener: () => void): () => void
}

function authorizedSnapshot(screen: SpaceScreen): SpaceScreen['snapshot'] {
  const { spaceId, actorId, snapshot } = screen
  if (screen.status !== 'ready' || spaceId === null || snapshot?.space.id !== spaceId) return null
  if (actorId === null) return snapshot
  const active = snapshot.members.some(member => member.spaceId === spaceId && member.principalId === actorId && member.status === 'active')
  const human = snapshot.principals.some(person => person.id === actorId && (person.kind === 'local-user' || person.kind === 'account'))
  return active && human ? snapshot : null
}

function sameScope(left: SpaceScreen, right: SpaceScreen): boolean {
  return left.snapshot === right.snapshot && left.actorId === right.actorId && left.spaceId === right.spaceId
    && left.status === right.status && left.referenceAccessVersion === right.referenceAccessVersion
}

/**
 * Project titles from the same authorized view as the Space tree. A permission-change event
 * withdraws its snapshot until the Store supplies a fresh one.
 * @param store - active Space screen and permission-change notifications.
 * @param openPage - ordinary page navigation.
 * @param untitled - localized title shown for a page with an empty stored title.
 * @returns the search projection and its Store listener disposer.
 */
export function createSpacePaletteSearch(
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'searchMemberPages'>,
  openPage: (pageId: string) => void,
  untitled = '',
): { readonly source: UiSpaceSearch; dispose: () => void } {
  let previous = store.getSnapshot()
  let revoked: SpaceScreen['snapshot'] = null
  let generation = 0
  const state = createSnapshotStore<readonly SpacePalettePage[]>([])
  const update = (screen: SpaceScreen): void => {
    const current = ++generation
    const snapshot = authorizedSnapshot(screen)
    state.set(snapshot === revoked ? [] : ordinaryNavigationPages(snapshot).map(page => ({
      key: `space:${page.id}`,
      title: displayPageTitle(page.title, untitled),
      open: () => {
        if (current !== generation || !sameScope(screen, store.getSnapshot())) return false
        openPage(page.id)
        return true
      },
    })))
  }
  update(previous)
  const stop = store.subscribe(() => {
    const next = store.getSnapshot()
    const accessChanged = next.referenceAccessVersion !== previous.referenceAccessVersion
    if (accessChanged) revoked = next.snapshot
    const changed = !sameScope(next, previous)
    previous = next
    if (changed) update(next)
  })
  const pages = (): readonly SpacePalettePage[] => sameScope(previous, store.getSnapshot()) ? state.getSnapshot() : []
  return {
    source: {
      pages,
      search: async (query, signal) => {
        const started = generation
        try {
          const hits = await store.searchMemberPages(query, signal)
          if (started !== generation) return []
          const current = new Map(pages().map(page => [page.key, page]))
          return [...hits].flatMap(key => current.get(key) ?? [])
        } catch (error: unknown) {
          if (started !== generation) return []
          throw error
        }
      },
      subscribe: listener => state.subscribe(listener),
    },
    dispose: () => {
      stop()
      generation++
      state.set([])
    },
  }
}
