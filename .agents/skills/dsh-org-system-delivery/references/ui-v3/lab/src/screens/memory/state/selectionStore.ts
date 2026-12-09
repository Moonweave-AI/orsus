/**
 * Shared Selection, Filtering, Navigation & Workspace Layout Store (`selectionStore.ts`).
 * Both List and Graph views plus the Contextual Inspector subscribe to this single source of truth
 * so switching views never drops filters, search text, or the active selected object.
 */
import { useSyncExternalStore } from 'react'
import type { DatasetScale, MemoryCategory, MemoryLayer, MemoryRelationKind } from './memoryStore.ts'

export type MemoryViewMode = 'list' | 'graph'
export type MemoryNavSection = 'all' | 'pinned' | 'review' | 'agent-shared' | `comm:${string}`
export type MemorySortBy = 'updated' | 'title' | 'connections'
export type MemoryGroupBy = 'date' | 'type' | 'scope'

export type InspectorSelection =
  | { readonly kind: 'none' }
  | { readonly kind: 'node'; readonly id: string }
  | { readonly kind: 'edge'; readonly id: string }
  | { readonly kind: 'community'; readonly id: string }
  | { readonly kind: 'multi'; readonly ids: readonly string[] }

export interface SelectionState {
  readonly view: MemoryViewMode
  readonly section: MemoryNavSection
  readonly search: string
  readonly selectedTypes: readonly MemoryCategory[]
  readonly scopeFilter: 'all' | MemoryLayer
  readonly relationFilter: 'all' | MemoryRelationKind
  readonly agentFilter: string | null
  readonly sortBy: MemorySortBy
  readonly groupBy: MemoryGroupBy
  readonly selection: InspectorSelection
  readonly inspectorOpen: boolean
  readonly inspectorWidth: number
  readonly sidebarCollapsed: boolean
  readonly datasetScale: DatasetScale
  readonly paletteOpen: boolean
  readonly settingsOpen: boolean
  readonly createOpen: boolean
}

const ALL_TYPES: readonly MemoryCategory[] = ['knowledge', 'preference', 'episode', 'procedure']

let state: SelectionState = {
  view: 'graph',
  section: 'all',
  search: '',
  selectedTypes: [...ALL_TYPES],
  scopeFilter: 'all',
  relationFilter: 'all',
  agentFilter: null,
  sortBy: 'updated',
  groupBy: 'date',
  selection: { kind: 'none' },
  inspectorOpen: false,
  inspectorWidth: 320,
  sidebarCollapsed: false,
  datasetScale: 'workspace',
  paletteOpen: false,
  settingsOpen: false,
  createOpen: false,
}

const listeners = new Set<() => void>()
const emit = (): void => { for (const fn of listeners) fn() }

function patch(partial: Partial<SelectionState>): void {
  state = { ...state, ...partial }
  emit()
}

export const selectionStore = {
  getState: (): SelectionState => state,
  subscribe: (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  },

  setView: (view: MemoryViewMode): void => {
    if (state.view !== view) patch({ view })
  },

  setSection: (section: MemoryNavSection): void => {
    patch({
      section,
      agentFilter: null,
      // Switching to Review Queue makes List active so conflicts are directly actionable
      ...(section === 'review' ? { view: 'list', selection: { kind: 'none' }, inspectorOpen: false } : {}),
    })
  },

  setSearch: (search: string): void => { patch({ search }) },

  toggleType: (cat: MemoryCategory): void => {
    const has = state.selectedTypes.includes(cat)
    const next = has
      ? state.selectedTypes.filter((c) => c !== cat)
      : [...state.selectedTypes, cat]
    patch({ selectedTypes: next })
  },

  setScopeFilter: (scopeFilter: 'all' | MemoryLayer): void => { patch({ scopeFilter }) },
  setRelationFilter: (relationFilter: 'all' | MemoryRelationKind): void => { patch({ relationFilter }) },
  setAgentFilter: (agentFilter: string | null): void => { patch({ agentFilter }) },

  resetFilters: (): void => {
    patch({
      search: '',
      selectedTypes: [...ALL_TYPES],
      scopeFilter: 'all',
      relationFilter: 'all',
      agentFilter: null,
    })
  },

  setSortBy: (sortBy: MemorySortBy): void => { patch({ sortBy }) },
  setGroupBy: (groupBy: MemoryGroupBy): void => { patch({ groupBy }) },

  selectNode: (id: string, openInspector = true): void => {
    patch({
      selection: { kind: 'node', id },
      ...(openInspector ? { inspectorOpen: true } : {}),
    })
  },

  toggleMultiNode: (id: string): void => {
    const cur = state.selection
    let ids: string[]
    if (cur.kind === 'multi') {
      ids = cur.ids.includes(id) ? cur.ids.filter((x) => x !== id) : [...cur.ids, id]
    } else if (cur.kind === 'node') {
      ids = cur.id === id ? [] : [cur.id, id]
    } else {
      ids = [id]
    }
    if (ids.length === 0) {
      patch({ selection: { kind: 'none' } })
    } else if (ids.length === 1) {
      patch({ selection: { kind: 'node', id: ids[0]! }, inspectorOpen: true })
    } else {
      patch({ selection: { kind: 'multi', ids }, inspectorOpen: true })
    }
  },

  selectMultiple: (ids: readonly string[]): void => {
    const unique = [...new Set(ids)]
    if (unique.length === 0) {
      patch({ selection: { kind: 'none' } })
    } else if (unique.length === 1) {
      patch({ selection: { kind: 'node', id: unique[0]! }, inspectorOpen: true })
    } else {
      patch({ selection: { kind: 'multi', ids: unique }, inspectorOpen: true })
    }
  },

  selectEdge: (id: string): void => {
    patch({ selection: { kind: 'edge', id }, inspectorOpen: true })
  },

  selectCommunity: (id: string): void => {
    patch({ selection: { kind: 'community', id }, inspectorOpen: true })
  },

  clearSelection: (closeInspector = false): void => {
    patch({
      selection: { kind: 'none' },
      ...(closeInspector ? { inspectorOpen: false } : {}),
    })
  },

  setInspectorOpen: (inspectorOpen: boolean): void => { patch({ inspectorOpen }) },
  toggleInspector: (): void => { patch({ inspectorOpen: !state.inspectorOpen }) },
  setInspectorWidth: (w: number): void => {
    patch({ inspectorWidth: Math.max(280, Math.min(400, Math.round(w))) })
  },

  setSidebarCollapsed: (sidebarCollapsed: boolean): void => { patch({ sidebarCollapsed }) },
  toggleSidebar: (): void => { patch({ sidebarCollapsed: !state.sidebarCollapsed }) },

  setDatasetScale: (datasetScale: DatasetScale): void => {
    patch({
      datasetScale,
      section: 'all',
      selection: { kind: 'none' },
      inspectorOpen: false,
    })
  },

  setPaletteOpen: (paletteOpen: boolean): void => { patch({ paletteOpen }) },
  setSettingsOpen: (settingsOpen: boolean): void => { patch({ settingsOpen }) },
  setCreateOpen: (createOpen: boolean): void => { patch({ createOpen }) },

  /** Sync initial URL query params cleanly without losing other state. */
  applyRouteQuery: (query: URLSearchParams, paramItemId?: string): void => {
    const next: { -readonly [K in keyof SelectionState]?: SelectionState[K] } = {}
    const qView = query.get('view')
    if (qView === 'list' || qView === 'graph') next.view = qView
    const qScope = query.get('scope')
    if (qScope === 'global' || qScope === 'space' || qScope === 'project' || qScope === 'agent' || qScope === 'session') {
      next.scopeFilter = qScope
    }
    const qAgent = query.get('agent')
    if (qAgent) next.agentFilter = qAgent
    const qScale = query.get('scale')
    if (qScale === '100') next.datasetScale = 100
    else if (qScale === '1000') next.datasetScale = 1000
    else if (qScale === '10000') next.datasetScale = 10000
    else if (qScale === 'workspace') next.datasetScale = 'workspace'
    const qSelect = paramItemId ?? query.get('select')
    if (qSelect) {
      next.selection = { kind: 'node', id: qSelect }
      next.inspectorOpen = true
    }
    if (Object.keys(next).length > 0) patch(next)
  },
}

export function useSelectionStore<T>(selector: (s: SelectionState) => T): T {
  return useSyncExternalStore(
    selectionStore.subscribe,
    () => selector(selectionStore.getState()),
  )
}

export function hasActiveFilters(s: SelectionState): boolean {
  return (
    s.search.trim().length > 0 ||
    s.selectedTypes.length < ALL_TYPES.length ||
    s.scopeFilter !== 'all' ||
    s.relationFilter !== 'all' ||
    s.agentFilter !== null
  )
}
