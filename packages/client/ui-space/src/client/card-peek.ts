/** Identity, heading path and authorized record of a database card shown in the shell side peek. */
import type { Crumb, PeekId, PeekKind } from '@moonweaveai/cantilune-client-ui-layout/client'
import type { ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import type { HostObservable } from '@moonweaveai/cantilune-client-ui-slots'
import type { SpaceScreen } from './store-types.ts'

/** The Space card peek kind and its `shell.peek` entry key. */
export const SPACE_CARD_PEEK = 'space.card' as PeekKind

/** The Space, viewer and page a card peek was opened for. */
export interface SpaceCardTarget {
  readonly spaceId: string
  readonly actorId: string | null
  readonly pageId: string
}

/**
 * Encode a card with the Space and viewer that were authorized to open it.
 * @param target - the opened card.
 * @returns its peek identity.
 */
export function spaceCardPeekId(target: SpaceCardTarget): PeekId {
  return JSON.stringify([target.spaceId, target.actorId, target.pageId]) as PeekId
}

/**
 * Read the card a peek identity names.
 * @param id - an identity made by {@link spaceCardPeekId}.
 * @returns the card it names.
 */
export function readSpaceCardPeekId(id: PeekId): SpaceCardTarget {
  const [spaceId, actorId, pageId] = JSON.parse(id) as [string, string | null, string]
  return { spaceId, actorId, pageId }
}

/** A card the current viewer can read, with its database and the snapshot that lists both. */
export interface SpaceCard {
  readonly snapshot: NonNullable<SpaceScreen['snapshot']>
  readonly database: NonNullable<SpaceScreen['snapshot']>['pages'][number]
  readonly page: NonNullable<SpaceScreen['snapshot']>['pages'][number]
}

/**
 * Find the card in the current snapshot. Changed or refused read access that no
 * later snapshot has confirmed, a different Space or viewer, a snapshot
 * without the page, or a page that is no longer an active database card yields undefined.
 * @param screen - the current Space screen.
 * @param target - the opened card.
 * @returns the snapshot, database and card page the current viewer can still read.
 */
export function spaceCard(screen: SpaceScreen, target: SpaceCardTarget): SpaceCard | undefined {
  const snapshot = screen.snapshot
  if (screen.accessStale === true || screen.spaceId !== target.spaceId || screen.actorId !== target.actorId) return undefined
  if (snapshot?.space.id !== target.spaceId) return undefined
  const page = snapshot.pages.find(item => item.id === target.pageId && item.lifecycle === 'active')
  const database = snapshot.pages.find(item => item.id === page?.parentId && item.lifecycle === 'active'
    && item.organizationRole === 'database')
  return page === undefined || database === undefined ? undefined : { snapshot, database, page }
}

/**
 * Show the database and card names in the peek header while the card is readable.
 * @param screen - the observable Space screen.
 * @param id - the previewed card.
 * @returns a path whose snapshot is stable until a name changes.
 */
export function spaceCardCrumbs(screen: HostObservable<SpaceScreen>, id: PeekId): ObservableSnapshot<readonly Crumb[]> {
  const target = readSpaceCardPeekId(id)
  let shown = ''
  let path: readonly Crumb[] = []
  return {
    subscribe: listener => screen.subscribe(listener),
    getSnapshot: () => {
      const card = spaceCard(screen.getSnapshot(), target)
      const next = card === undefined ? [] : [
        { id: card.database.id, label: card.database.title },
        { id: card.page.id, label: card.page.title },
      ]
      const signature = JSON.stringify(next)
      if (signature !== shown) { shown = signature; path = next }
      return path
    },
  }
}
