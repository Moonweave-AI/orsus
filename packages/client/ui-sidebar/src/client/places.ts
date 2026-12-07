/**
 * Favorites and Recent places: the member's pinned and recently opened global panels.
 * The lists belong to the member and are stored by the Host's member preferences, so every device
 * shows the same ones; browser storage keeps a copy for the first paint and for a Host without
 * member preferences. Entries are panel ids with the label shown when they were recorded.
 */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'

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
export const PLACES_STORAGE_KEY = 'cantilune.sidebar.places.v1'
const LEGACY_PLACES_STORAGE_KEY = 'dsh.sidebar.places.v1'

/** Host operations that persist the lists as member preferences. */
export interface PlacesPort {
  /**
   * Read the member's stored lists.
   * @returns the lists, or `undefined` when the Host serves no member preferences.
   */
  load(): Promise<Places | undefined>
  /**
   * Replace the stored lists.
   * @param places - both lists after a local change.
   * @returns settlement once the Host answered; a refusal rejects.
   */
  save(places: Places): Promise<void>
}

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
  /**
   * Read the Host's lists again, for a change another device made.
   * @returns settlement after the lists were applied; resolves without a change when the Host serves no lists.
   */
  refresh(): Promise<void>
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
    raw = storage.getItem(PLACES_STORAGE_KEY) ?? storage.getItem(LEGACY_PLACES_STORAGE_KEY)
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
 * Narrow the lists a Host stored to the panel ids this client knows.
 * @param stored - favorites and recent entries as the Host returned them.
 * @returns the lists with malformed entries dropped and the limits applied.
 */
export function placesFromHost(stored: { readonly favorites: readonly unknown[]; readonly recent: readonly unknown[] }): Places {
  return { favorites: readList(stored.favorites, MAX_FAVORITES), recent: readList(stored.recent, MAX_RECENT) }
}

const isEmpty = (value: Places): boolean => value.favorites.length === 0 && value.recent.length === 0

/**
 * Create the place lists over a storage area and, optionally, the Host's member preferences.
 * The Host's lists win once they hold an entry; a Host that holds none receives the lists this
 * browser already had, once.
 * @param storage - local copy; omit for in-memory lists.
 * @param port - Host persistence; omit to keep the lists in the browser only.
 * @returns the reactive lists and their actions.
 */
export function createPlaces(storage?: Pick<Storage, 'getItem' | 'setItem'>, port?: PlacesPort): PlacesController {
  const places = createSnapshotStore<Places>(load(storage))
  let saving: Promise<void> = Promise.resolve()
  let changes = 0
  const mirror = (next: Places): void => {
    try {
      storage?.setItem(PLACES_STORAGE_KEY, JSON.stringify(next))
    } catch (error) {
      // The lists stay correct for this page; only persistence across reloads is lost.
      void error
    }
  }
  const commit = (next: Places): void => {
    changes += 1
    places.set(next)
    mirror(next)
    if (port === undefined) return
    // Writes run one after another so the Host ends with the newest lists.
    saving = saving.then(() => port.save(places.getSnapshot())).catch((error: unknown) => {
      // The Host refused or is unreachable; the browser copy stays and the next change retries.
      void error
    })
  }
  const refresh = async (): Promise<void> => {
    if (port === undefined) return
    await saving
    const seen = changes
    let stored: Places | undefined
    try {
      stored = await port.load()
    } catch (error) {
      // An unreachable Host leaves the browser copy in place.
      void error
      return
    }
    // A change made while the read was in flight is newer than the stored lists.
    if (stored === undefined || seen !== changes) return
    const local = places.getSnapshot()
    if (isEmpty(stored) && !isEmpty(local)) {
      commit(local)
      return
    }
    places.set({ favorites: stored.favorites.slice(0, MAX_FAVORITES), recent: stored.recent.slice(0, MAX_RECENT) })
    mirror(places.getSnapshot())
  }
  return {
    refresh,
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
