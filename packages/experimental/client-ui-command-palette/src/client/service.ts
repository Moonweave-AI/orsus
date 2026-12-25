/** Cordis service holding palette state and the item and search-source registries. */

import { Service } from '@moonweaveai/cordis'
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SnapshotStore } from '@moonweaveai/orsus-client-store'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { createBuiltinItems, searchSessions } from './builtins.ts'
import { filterItems, isSectionPrefix, parseQuery } from './filter.ts'
import { NS } from './locales.ts'
import type {
  CommandPaletteInjected,
  CommandPaletteState,
  CommandPaletteView,
  OpenPaletteOptions,
  PaletteFilter,
  PaletteHost,
  PaletteItem,
  PaletteItemProvider,
  PaletteMode,
  PaletteModeState,
  PaletteRow,
  PaletteSearchSource,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Global command palette: open it and contribute items, modes, or search sources. */
    commandPalette: CommandPaletteService
  }
}

/** Recently run items kept, newest first. */
const RECENT_LIMIT = 5

const CLOSED: CommandPaletteView = {
  open: false, query: '', filter: 'all', selectedIndex: 0,
  searchResults: [], searching: false, failedSources: 0, runFailed: false, rows: [], mode: null, canAsk: false,
}

/** Palette state, registries and execution. */
export class CommandPaletteService extends Service {
  private readonly store: SnapshotStore<CommandPaletteView> = createSnapshotStore(CLOSED)
  private readonly items = new Map<string, PaletteItem>()
  private readonly providers = new Set<PaletteItemProvider>()
  private readonly sources = new Set<PaletteSearchSource>()
  private readonly modes = new Map<string, PaletteMode>()
  private readonly captureNotices = createSnapshotStore<string | null>(null)
  /** Latest confirmed Inbox capture until the shell notice expires. */
  readonly captureNotice: CommandPaletteInjected['hooks']['captureNotice'] = this.captureNotices
  private readonly recents = createSnapshotStore<readonly string[]>([], { persist: { name: 'orsus.command-palette.recents' } })
  private search = new AbortController()
  private presentation = 0
  private captureAttempt: { readonly title: string; readonly requestId: string } | undefined

  /**
   * @param ctx - owning plugin context.
   * @param host - live operations behind the built-in items.
   */
  constructor(ctx: Context, private readonly host: PaletteHost) {
    super(ctx, 'commandPalette')
    ctx.effect(() => () => { this.close() }, 'command-palette: dismiss and cancel search')
  }

  /**
   * Register one item.
   * @param item - item definition; the same id replaces a built-in or earlier item.
   * @returns disposer removing this registration only.
   */
  registerItem(item: PaletteItem): () => void {
    this.items.set(item.id, item)
    this.refreshRows()
    return () => {
      if (this.items.get(item.id) !== item) return
      this.items.delete(item.id)
      this.refreshRows()
    }
  }

  /**
   * Register a provider re-evaluated on every read.
   * @param provider - item factory.
   * @returns disposer.
   */
  registerProvider(provider: PaletteItemProvider): () => void {
    this.providers.add(provider)
    this.refreshRows()
    return () => { if (this.providers.delete(provider)) this.refreshRows() }
  }

  /**
   * Register an asynchronous search source.
   * @param source - queried for every nonblank query.
   * @returns disposer.
   */
  registerSearchSource(source: PaletteSearchSource): () => void {
    this.sources.add(source)
    this.refreshSearch()
    return () => { if (this.sources.delete(source)) this.refreshSearch() }
  }

  /**
   * Register a prefix that replaces the row list with `mode.render`.
   * The same id replaces its previous registration. A different id cannot take a prefix already in use.
   * @param mode - prefix and renderer. The prefix is one non-whitespace character other than `#`, `+`, `>`, or `?`.
   * @returns disposer removing this registration only.
   */
  registerMode(mode: PaletteMode): () => void {
    if (mode.prefix.length !== 1 || mode.prefix.trim() !== mode.prefix || isSectionPrefix(mode.prefix)) {
      throw new Error(`command palette mode prefix ${JSON.stringify(mode.prefix)} is reserved`)
    }
    for (const existing of this.modes.values()) {
      if (existing.prefix === mode.prefix && existing.id !== mode.id) {
        throw new Error(`command palette mode prefix ${JSON.stringify(mode.prefix)} is already registered`)
      }
    }
    this.modes.set(mode.id, mode)
    if (this.isOpen()) this.refreshSearch()
    return () => {
      if (this.modes.get(mode.id) !== mode) return
      this.modes.delete(mode.id)
      if (this.isOpen()) this.refreshSearch()
    }
  }

  /**
   * Open the palette with a fresh query.
   * @param options - initial filter and query.
   */
  open(options: OpenPaletteOptions = {}): void {
    this.captureAttempt = undefined
    this.present(options)
  }

  private present(options: OpenPaletteOptions): void {
    this.presentation++
    this.updateSearch({ ...CLOSED, open: true, filter: options.filter ?? 'all', query: options.query ?? '' })
  }

  /** Close the palette and cancel any search in flight. */
  close(): void {
    this.presentation++
    this.search.abort()
    if (this.store.getSnapshot().open) this.store.set(CLOSED)
  }

  /**
   * Clear a confirmed capture notice if it is still current.
   * @param requestId - Submission identified by the expiring notice.
   */
  dismissCaptureNotice(requestId: string): void {
    if (this.captureNotices.getSnapshot() === requestId) this.captureNotices.set(null)
  }

  /**
   * Read the current presentation state.
   * @returns whether the palette is open.
   */
  isOpen(): boolean {
    return this.store.getSnapshot().open
  }

  /**
   * Replace the query, restart the search and highlight the first row.
   * @param query - raw input text, optionally starting with a section prefix.
   */
  setQuery(query: string): void {
    this.updateSearch({ ...this.store.getSnapshot(), query, selectedIndex: 0, runFailed: false })
  }

  /**
   * Select a filter pill.
   * @param filter - section or `all`.
   * @param query - text that replaces the current query during the same transition.
   */
  setFilter(filter: PaletteFilter, query?: string): void {
    const current = this.store.getSnapshot()
    this.updateSearch({ ...current, filter, query: query ?? current.query, selectedIndex: 0 })
  }

  /**
   * Move the highlight, clamped to the first row.
   * @param index - requested row index.
   */
  setSelectedIndex(index: number): void {
    this.store.set({ ...this.store.getSnapshot(), selectedIndex: Math.max(0, index) })
  }

  /**
   * Resolve rows from the latest catalogs.
   * @returns matches with effective shortcut keys.
   */
  getRows(): readonly PaletteRow[] {
    return this.buildRows(this.store.getSnapshot())
  }

  /** Republish rows after the Host catalog or locale changes. */
  refreshRows(): void {
    const state = this.store.getSnapshot()
    if (state.open) this.publish(state, state.rows[state.selectedIndex]?.id)
  }

  private buildRows(state: CommandPaletteState): readonly PaletteRow[] {
    if (this.findMode(state.query) !== undefined) return []
    const t = this.ctx.locale.bind(NS)
    const pool = new Map<string, PaletteItem>()
    const add = (item: PaletteItem): void => { pool.set(item.id, item) }
    createBuiltinItems(this.host, t).forEach(add)
    this.items.forEach(add)
    for (const provider of this.providers) provider().forEach(add)
    const { filter, text } = parseQuery(state.query, state.filter)
    const captureTask = this.host.captureTask
    if ((filter === 'all' || filter === 'create') && text !== '' && captureTask !== undefined) {
      add({
        id: 'create:capture-task',
        section: 'create',
        title: t('item.create.capture', { title: text }),
        keywords: [text],
        onSelect: async () => {
          const request = this.captureAttempt?.title === text ? this.captureAttempt : { title: text, requestId: randomUUID() }
          this.captureAttempt = request
          const task = await captureTask(request)
          if (task === undefined) throw new Error('Inbox task capture was not confirmed')
          if (this.captureAttempt === request) {
            this.captureAttempt = undefined
            this.captureNotices.set(request.requestId)
          }
        },
      })
    }
    const sessions = text !== '' && (filter === 'all' || filter === 'search') ? searchSessions(this.host, text, t) : []
    const matches = [...sessions, ...state.searchResults].filter(item => item.available?.() !== false)
    const rows = filterItems([...pool.values()], matches, state.filter, state.query)
      .map((item): PaletteRow => ({ ...item, keys: item.shortcutId === undefined ? [] : this.host.shortcutKeys?.(item.shortcutId) ?? [] }))
    // Enter runs what the text names; keeping it as a task comes after every match.
    if (text !== '' && filter === 'all') return [...rows].sort((a, b) => Number(a.id === 'create:capture-task') - Number(b.id === 'create:capture-task'))
    if (text !== '' || filter !== 'all') return rows
    // Recently run items lead an unfiltered list, newest first; they leave their own section.
    const recent = this.recentIds().flatMap((id) => {
      const row = rows.find(candidate => candidate.id === id)
      return row === undefined ? [] : [{ ...row, recent: true as const }]
    })
    const recentIds = new Set(recent.map(row => row.id))
    return [...recent, ...rows.filter(row => !recentIds.has(row.id))]
  }

  private recentIds(): readonly string[] {
    const stored: unknown = this.recents.getSnapshot()
    // The saved value comes from browser storage, so anything but a list reads as no history.
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : []
  }

  private remember(id: string): void {
    if (id === 'create:capture-task' || id.startsWith('search:')) return
    this.recents.set([id, ...this.recentIds().filter(candidate => candidate !== id)].slice(0, RECENT_LIMIT))
  }

  /**
   * Close the palette and run the row at an index. A failure reopens the palette with the
   * previous query and a notice instead of discarding the input.
   * @param index - row index in the current list.
   */
  async selectIndex(index: number): Promise<void> {
    const row = this.store.getSnapshot().rows[index]
    if (row !== undefined) await this.selectItem(row.id)
  }

  /**
   * Resolve a visible row by identity against the current catalog before invoking it.
   * @param id - identity of the row the user selected.
   */
  async selectItem(id: string): Promise<void> {
    const before = this.store.getSnapshot()
    if (!before.open) return
    const row = this.getRows().find(item => item.id === id)
    if (row === undefined) return
    this.remember(row.id)
    this.close()
    const presentation = this.presentation
    try {
      await row.onSelect()
    } catch {
      // The operation can finish after another palette has opened or the plugin has unloaded.
      if (this.presentation !== presentation) return
      this.present({ filter: before.filter, query: before.query })
      this.store.set({ ...this.store.getSnapshot(), runFailed: true })
    }
  }

  /** Run the highlighted row. */
  async executeCurrent(): Promise<void> {
    await this.selectIndex(this.store.getSnapshot().selectedIndex)
  }

  /**
   * Subscribe to state changes.
   * @param listener - change callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  /**
   * Read the current presentation.
   * @returns the current immutable state.
   */
  getSnapshot(): CommandPaletteView {
    return this.store.getSnapshot()
  }

  private publish(state: CommandPaletteState, selectedId?: string): void {
    const mode = state.open ? this.modeState(state.query) : null
    const rows = state.open && mode === null ? this.buildRows(state) : []
    const selectedIndex = selectedId === undefined
      ? state.selectedIndex
      : Math.max(0, rows.findIndex(item => item.id === selectedId))
    this.store.set({
      ...state,
      rows,
      selectedIndex,
      mode,
      canAsk: this.findMode('@') !== undefined,
      searchResults: mode === null ? state.searchResults.filter(item => item.available?.() !== false) : [],
      searching: mode === null && state.searching,
    })
  }

  private findMode(query: string): PaletteMode | undefined {
    const prefix = query.trimStart().charAt(0)
    if (prefix === '') return undefined
    for (const mode of this.modes.values()) if (mode.prefix === prefix) return mode
    return undefined
  }

  private modeState(query: string): PaletteModeState | null {
    const mode = this.findMode(query)
    if (mode === undefined) return null
    return { id: mode.id, prefix: mode.prefix, text: query.trimStart().slice(1).trim(), render: mode.render }
  }

  /** Withdraw old results and search again with the current query and section. */
  refreshSearch(): void {
    const state = this.store.getSnapshot()
    if (state.open) this.updateSearch(state, state.rows[state.selectedIndex]?.id)
  }

  private updateSearch(state: CommandPaletteState, selectedId?: string): void {
    this.search.abort()
    const controller = new AbortController()
    this.search = controller
    const { filter, text } = parseQuery(state.query, state.filter)
    const searching = state.open && this.findMode(state.query) === undefined && text !== ''
      && (filter === 'all' || filter === 'search') && this.sources.size > 0
    this.publish({ ...state, searchResults: [], searching, failedSources: 0 }, selectedId)
    if (searching) void this.runSearch(text, controller)
  }

  private async runSearch(text: string, controller: AbortController): Promise<void> {
    const settled = await Promise.allSettled([...this.sources].map(async source => source.search(text, controller.signal)))
    if (controller.signal.aborted) return
    const found = settled.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    const failed = settled.filter(result => result.status === 'rejected').length
    const state = this.store.getSnapshot()
    this.publish({ ...state, searchResults: found, searching: false, failedSources: failed }, state.rows[state.selectedIndex]?.id)
  }
}

/**
 * Bind the shell overlay to the plugin's observable state and actions.
 * @param service - plugin-owned palette state.
 * @returns injections shared by all mounts of the overlay.
 */
export function paletteOverlay(service: CommandPaletteService): CommandPaletteInjected {
  return {
    hooks: {
      palette: { subscribe: listener => service.subscribe(listener), getSnapshot: () => service.getSnapshot() },
      captureNotice: service.captureNotice,
    },
    close: () => { service.close() },
    dismissCaptureNotice: (requestId) => { service.dismissCaptureNotice(requestId) },
    setQuery: (query) => { service.setQuery(query) },
    setFilter: (filter, query) => { service.setFilter(filter, query) },
    setSelectedIndex: (index) => { service.setSelectedIndex(index) },
    selectItem: id => service.selectItem(id),
  }
}
