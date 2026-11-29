/**
 * Favorites and Recent places: the member's pinned and recently opened global panels.
 * Both lists are per-browser preferences kept in storage; entries are panel ids with the label
 * shown when they were recorded.
 */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'

/** One pinned or recent destination. */
export interface Place {
  /** Global panel the entry opens. */
  readonly panel: MainPanelId
  /** Localized label captured when the entry was recorded. */
  readonly label: string
}

/** Both place lists, newest first for Recent and in pin order for Favorites. */
export interface Places {
  readonly favorites: readonly Place[]
  readonly recent: readonly Place[]
}

/** Maximum pinned places. */
export const MAX_FAVORITES = 12
/** Maximum remembered recent places. */
export const MAX_RECENT = 8

/** Storage key of the persisted lists; the suffix is the format version. */
export const PLACES_STORAGE_KEY = 'dsh.sidebar.places.v1'

/** Outcome of {@link PlacesController.togglePin}. */
export type PinResult = 'pinned' | 'unpinned' | 'full'

/** Actions over the persisted place lists. */
export interface PlacesController {
  /** Reactive lists. */
  readonly places: SnapshotStore<Places>
  /**
   * Pin the place, or unpin it when already pinned.
   * @param place - destination to toggle.
   * @returns `full` without a change when {@link MAX_FAVORITES} entries are pinned.
   */
  togglePin(place: Place): PinResult
  /**
   * Remove a pinned place.
   * @param panel - panel id of the pinned entry.
   */
  unpin(panel: MainPanelId): void
  /**
   * Record a visit at the head of Recent, replacing an earlier entry for the same panel.
   * @param place - visited destination.
   */
  record(place: Place): void
  /** Empty Recent. */
  clearRecent(): void
}

function isPlace(value: unknown): value is Place {
  return typeof value === 'object' && value !== null
    && typeof (value as Record<string, unknown>).panel === 'string'
    && typeof (value as Record<string, unknown>).label === 'string'
}

function readList(value: unknown, limit: number): readonly Place[] {
  return Array.isArray(value) ? value.filter(isPlace).slice(0, limit) : []
}

/** Parse the stored JSON; a missing or malformed value yields empty lists. */
function load(storage: Pick<Storage, 'getItem'> | undefined): Places {
  const empty: Places = { favorites: [], recent: [] }
  if (storage === undefined) return empty
  let raw: string | null
  try {
    raw = storage.getItem(PLACES_STORAGE_KEY)
  } catch (error) {
    // Blocked storage (private mode, disabled site data) only costs persistence.
    void error
    return empty
  }
  if (raw === null) return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    // A corrupt record is replaced by the next save.
    void error
    return empty
  }
  const record = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  return { favorites: readList(record.favorites, MAX_FAVORITES), recent: readList(record.recent, MAX_RECENT) }
}

/**
 * Create the place lists over a storage area.
 * @param storage - persistence target; omit for in-memory lists.
 * @returns the reactive lists and their actions.
 */
export function createPlaces(storage?: Pick<Storage, 'getItem' | 'setItem'>): PlacesController {
  const places = createSnapshotStore<Places>(load(storage))
  const commit = (next: Places): void => {
    places.set(next)
    try {
      storage?.setItem(PLACES_STORAGE_KEY, JSON.stringify(next))
    } catch (error) {
      // The lists stay correct for this page; only persistence across reloads is lost.
      void error
    }
  }
  return {
    places,
    togglePin(place) {
      const current = places.getSnapshot()
      if (current.favorites.some(item => item.panel === place.panel)) {
        commit({ ...current, favorites: current.favorites.filter(item => item.panel !== place.panel) })
        return 'unpinned'
      }
      if (current.favorites.length >= MAX_FAVORITES) return 'full'
      commit({ ...current, favorites: [...current.favorites, place] })
      return 'pinned'
    },
    unpin(panel) {
      const current = places.getSnapshot()
      if (!current.favorites.some(item => item.panel === panel)) return
      commit({ ...current, favorites: current.favorites.filter(item => item.panel !== panel) })
    },
    record(place) {
      const current = places.getSnapshot()
      if (current.recent[0]?.panel === place.panel && current.recent[0].label === place.label) return
      commit({
        ...current,
        recent: [place, ...current.recent.filter(item => item.panel !== place.panel)].slice(0, MAX_RECENT),
      })
    },
    clearRecent() {
      const current = places.getSnapshot()
      if (current.recent.length === 0) return
      commit({ ...current, recent: [] })
    },
  }
}
