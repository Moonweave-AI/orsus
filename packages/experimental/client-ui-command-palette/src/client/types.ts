/** Types for the global command palette. */

import type { ReactNode } from 'react'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { UiHomeCaptureTask } from '@moonweaveai/orsus-experimental-client-ui-home-inbox/client'

/** Palette sections in display order. */
export const PALETTE_SECTIONS = ['navigate', 'create', 'commands', 'search'] as const

/** Section grouping palette items: jump targets, creation actions, commands, and search results. */
export type PaletteSection = (typeof PALETTE_SECTIONS)[number]

/** Filter pill selection; `all` shows every section. */
export type PaletteFilter = 'all' | PaletteSection

/** One actionable row in the command palette. */
export interface PaletteItem {
  /** Unique item identifier; a later registration with the same id replaces an earlier one. */
  readonly id: string
  /** Localized item title, matched by the query. */
  readonly title: string
  /** Localized supporting text, matched by the query. */
  readonly description?: string
  /** Section the item belongs to. */
  readonly section: PaletteSection
  /** Extra localized or English match terms. */
  readonly keywords?: readonly string[]
  /** Shortcut command whose effective keys the row displays; absent shows no key badge. */
  readonly shortcutId?: ShortcutCommandId
  /**
   * Project the item's registered icon, if it has one.
   * @param size - Square edge in pixels.
   * @param active - Whether this item is highlighted.
   * @returns The contributing icon, or undefined for the section icon.
   */
  renderIcon?(size: number, active: boolean): ReactNode
  /** A live permission check for a search result; a false result removes it from the palette. */
  available?(): boolean
  /**
   * Run the item after the palette closed.
   * A rejection restores the previous query with a failure notice if the palette has not reopened.
   */
  onSelect(): void | Promise<void>
}

/** Item with the effective keys of its shortcut command resolved at read time. */
export interface PaletteRow extends PaletteItem {
  /** Display keys from the shortcut catalog; empty when unbound or no shortcut is declared. */
  readonly keys: readonly string[]
  /** Whether the row heads the list as a recently used item; only present for an empty query under `all`. */
  readonly recent?: true
}

/** Synchronous item provider evaluated on every read, so contributions can track live state. */
export type PaletteItemProvider = () => readonly PaletteItem[]

/** Arguments passed when a mode paints inside the open palette. */
export interface PaletteModeView {
  /** Text after the mode prefix, with surrounding whitespace removed. */
  readonly text: string
  /** Replace the question while keeping the active mode. */
  readonly setText: (text: string) => void
  /** Close the palette. */
  readonly close: () => void
}

/**
 * One prefix that replaces the row list with a caller-rendered view.
 * The prefix is one character and is not `#`, `+`, `>`, `?`, or whitespace.
 */
export interface PaletteMode {
  /** Identity; a later registration with the same id replaces the earlier mode. */
  readonly id: string
  /** Single leading character that activates the mode. */
  readonly prefix: string
  /**
   * Paint the mode under the search field.
   * @param view - the current text and the palette close action.
   * @returns the view to mount.
   */
  readonly render: (view: PaletteModeView) => ReactNode
}

/** Active mode copied into the palette snapshot. */
export interface PaletteModeState {
  /** Registration id. */
  readonly id: string
  /** Prefix used by the query parser to enter this mode. */
  readonly prefix: string
  /** Text after the prefix, with surrounding whitespace removed. */
  readonly text: string
  /**
   * Paint the mode under the search field.
   * @param view - the current text and the palette close action.
   * @returns the view to mount.
   */
  readonly render: (view: PaletteModeView) => ReactNode
}

/** Asynchronous search source queried while the user types. */
export interface PaletteSearchSource {
  /**
   * Find items matching a nonblank query.
   * @param query - trimmed query text without a section prefix.
   * @param signal - aborted when the query changes or the palette closes.
   * @returns result items; the palette places them in the search section regardless of `section`.
   */
  search(query: string, signal: AbortSignal): Promise<readonly PaletteItem[]>
}

/** Observable state of the palette dialog. */
export interface CommandPaletteState {
  readonly open: boolean
  readonly query: string
  readonly filter: PaletteFilter
  /** Index of the highlighted row in the filtered list. */
  readonly selectedIndex: number
  /** Still-available results for the current query; empty while a replacement search runs. */
  readonly searchResults: readonly PaletteItem[]
  /** Whether a search is in flight. */
  readonly searching: boolean
  /** Count of search sources that rejected for the latest query. */
  readonly failedSources: number
  /** Whether the last selected item failed to run. */
  readonly runFailed: boolean
  /** Prefix mode for the current query, or null when the row list is showing. */
  readonly mode: PaletteModeState | null
}

/** Render-ready palette snapshot. */
export interface CommandPaletteView extends CommandPaletteState {
  readonly rows: readonly PaletteRow[]
  /** A registered question mode makes the Ask tab available. */
  readonly canAsk: boolean
}

/** State hook and actions delivered by the shell overlay registration. */
export interface CommandPaletteInjected {
  readonly hooks: {
    readonly palette: HostObservable<CommandPaletteView>
    readonly captureNotice: HostObservable<string | null>
  }
  readonly close: () => void
  readonly dismissCaptureNotice: (requestId: string) => void
  readonly setQuery: (query: string) => void
  readonly setFilter: (filter: PaletteFilter, query?: string) => void
  readonly setSelectedIndex: (index: number) => void
  readonly selectItem: (id: string) => Promise<void>
}

/** Options supplied when opening the palette. */
export interface OpenPaletteOptions {
  readonly filter?: PaletteFilter
  readonly query?: string
}

/** Live host operations behind the built-in items; an absent member hides the items it backs. */
export interface PaletteHost {
  /** Navigable main panels in sidebar order. */
  panels?: () => readonly {
    readonly id: string
    readonly label: string
    readonly renderIcon?: PaletteItem['renderIcon']
  }[]
  /** Select a main panel, or the Conversation for `null`. */
  selectPanel?: (id: string | null) => void
  /** Start a new Session. */
  startSession?: () => void
  /** Capture text as an Inbox task in the current member's Space, when configured. */
  captureTask?: UiHomeCaptureTask | undefined
  /** Toggle the sidebar. */
  toggleSidebar?: () => void
  /** Open the desktop full-screen control bar ("Use my screen"), when desktop screen control is available. */
  useScreen?: (() => void | Promise<void>) | undefined
  /** Sessions available to search, newest first. */
  sessions?: () => readonly { readonly id: string; readonly title: string }[]
  /** Open a Session in the main view. */
  openSession?: (id: string) => void
  /**
   * Resolve display keys of a shortcut command.
   * @param id - shortcut command id.
   * @returns effective keys; empty when unbound.
   */
  shortcutKeys?: (id: ShortcutCommandId) => readonly string[]
}
