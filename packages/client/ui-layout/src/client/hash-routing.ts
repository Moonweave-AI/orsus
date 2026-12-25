/**
 * Bidirectional URL-hash deep-linking for registered main panels.
 * Unknown or empty hashes preserve the shell's default selection without redirect loops.
 */
import { CUSTOMIZE_PANEL_ID, FILES_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import type { MainPanelId } from './service.ts'

const PROJECTS_PANEL = 'work-projects' as MainPanelId
const GOALS_PANEL = 'goals' as MainPanelId
const CALENDAR_PANEL = 'work-calendar' as MainPanelId

/** URL prefixes by main panel, with each panel's canonical prefix first. */
const HASH_TO_PANEL: readonly (readonly [string, MainPanelId | null])[] = [
  ['#/home', 'home' as MainPanelId],
  ['#/inbox', 'comms-inbox' as MainPanelId],
  ['#/messages', 'comms-messages' as MainPanelId],
  ['#/projects', PROJECTS_PANEL],
  ['#/goals', PROJECTS_PANEL],
  ['#/calendar', PROJECTS_PANEL],
  ['#/docs', 'docs' as MainPanelId],
  ['#/files', FILES_PANEL_ID],
  ['#/session', null],
  ['#/org', 'org-chart' as MainPanelId],
  ['#/cluster', 'swarm' as MainPanelId],
  ['#/memory', 'memory-explorer' as MainPanelId],
  ['#/automations', 'automations' as MainPanelId],
  ['#/review', 'code-review' as MainPanelId],
  ['#/plugins', CUSTOMIZE_PANEL_ID],
  ['#/customize', CUSTOMIZE_PANEL_ID],
  ['#/settings', 'settings' as MainPanelId],
  // A computer address names a Session with its Environment tab open.
  ['#/computer', null],
]

const PROJECTS_ENTRY_HASH = new Map<MainPanelId, string>([
  [GOALS_PANEL, '#/projects/goals'],
  [CALENDAR_PANEL, '#/projects/calendar'],
])

const PANEL_TO_HASH = new Map<string, string>()
for (const [hash, panelId] of HASH_TO_PANEL) {
  if (panelId !== null && !PANEL_TO_HASH.has(panelId)) PANEL_TO_HASH.set(panelId, hash)
}

/** Result of parsing `window.location.hash`. */
export type ParsedHashRoute =
  | { readonly matched: false }
  | { readonly matched: true; readonly panelId: MainPanelId | null }

/**
 * Resolve a URL hash fragment into a main panel id.
 * Prefix routes such as `#/settings/shortcuts` map to their owning panel (`settings`).
 * @param rawHash - value of `window.location.hash`.
 * @returns the matched panel id (`null` for Conversation), or `{ matched: false }` for empty/unknown hashes.
 */
export function parseHashRoute(rawHash: string): ParsedHashRoute {
  const normalized = rawHash.split('?')[0]?.trim().toLowerCase() ?? ''
  if (normalized === '' || normalized === '#' || normalized === '#/') {
    return { matched: false }
  }
  for (const [prefix, panelId] of HASH_TO_PANEL) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return { matched: true, panelId }
    }
  }
  return { matched: false }
}

/**
 * Format the canonical hash for a main panel id, or `undefined` if it has no mapped hash.
 * @param panelId - currently selected panel id (`null` = Conversation).
 * @returns the canonical hash string such as `#/inbox`.
 */
export function hashForPanel(panelId: MainPanelId | null): string | undefined {
  if (panelId === null) return '#/session'
  return PANEL_TO_HASH.get(panelId)
}

/** Controls returned by {@link attachHashRouting}. */
export interface HashRoutingHandle {
  /** Re-check `window.location.hash` after a late main panel registers. */
  readonly applyPending: () => void
  /** Write a fragment, publish it, and select its panel; a `replace` write yields to an address still waiting for its page. */
  readonly write: (hash: string, mode: 'push' | 'replace') => void
  /** Remove listeners and panel subscriptions. */
  readonly dispose: () => void
}

/**
 * Wire bidirectional `hashchange`/`popstate` synchronization between `window.location.hash`
 * and the layout controller's active main panel.
 * @param options - panel selection and observation, plus an optional fragment observer for subroutes.
 * @returns handle exposing `applyPending` (for late panel registrations) and `dispose`.
 */
export function attachHashRouting(options: {
  readonly selectPanel: (id: MainPanelId | null) => void
  readonly hasPanel: (id: MainPanelId) => boolean
  readonly subscribePanel: (listener: () => void) => () => void
  readonly getActivePanel: () => MainPanelId | null
  readonly onHashChange?: (hash: string) => void
}): HashRoutingHandle {
  if (typeof window === 'undefined') return { applyPending: () => {}, write: () => {}, dispose: () => {} }
  let syncingFromHash = false
  let pendingHashPanel: MainPanelId | undefined
  let publishedHash: string | undefined
  let activePanel = options.getActivePanel()

  const publishHash = (): void => {
    const hash = window.location.hash
    if (hash === publishedHash) return
    publishedHash = hash
    options.onHashChange?.(hash)
  }

  const writeHash = (hash: string, mode: 'push' | 'replace'): void => {
    if (window.location.hash === hash) return
    const url = `${window.location.pathname}${window.location.search}${hash}`
    if (mode === 'push') window.history.pushState(null, '', url)
    else window.history.replaceState(null, '', url)
  }

  const applyCurrentHash = (): void => {
    const rawHash = window.location.hash
    const parsed = parseHashRoute(rawHash)
    publishHash()
    if (!parsed.matched) {
      pendingHashPanel = undefined
      return
    }
    let panelId = parsed.panelId
    if (panelId !== null && !options.hasPanel(panelId)) {
      pendingHashPanel = panelId
      // Goals can be installed independently of the Projects workspace.
      if (panelId !== PROJECTS_PANEL || !/^#\/goals(?:[/?]|$)/i.test(rawHash) || !options.hasPanel(GOALS_PANEL)) return
      panelId = GOALS_PANEL
    } else {
      pendingHashPanel = undefined
    }
    if (options.getActivePanel() === panelId) return
    syncingFromHash = true
    try {
      options.selectPanel(panelId)
    } finally {
      syncingFromHash = false
    }
  }

  // The first panel selection names the entry that opened the page; later ones add entries for Back.
  const entryMode = (): 'push' | 'replace' => parseHashRoute(window.location.hash).matched ? 'push' : 'replace'

  const syncHashFromPanel = (): void => {
    const active = options.getActivePanel()
    if (active === activePanel) return
    activePanel = active
    if (syncingFromHash) return
    if (pendingHashPanel !== undefined && options.hasPanel(pendingHashPanel)) {
      applyCurrentHash()
      return
    }
    // The open page was withdrawn, not left: its address stays, and the page returns to the front when it is offered again.
    const shown = parseHashRoute(window.location.hash)
    if (active === null && shown.matched && shown.panelId !== null && !options.hasPanel(shown.panelId)) {
      pendingHashPanel = shown.panelId
      return
    }
    const projectsEntryHash = active === null ? undefined : PROJECTS_ENTRY_HASH.get(active)
    if (projectsEntryHash !== undefined && options.hasPanel(PROJECTS_PANEL)) {
      writeHash(projectsEntryHash, entryMode())
      applyCurrentHash()
      return
    }
    const targetHash = active === GOALS_PANEL ? '#/goals' : hashForPanel(active)
    if (targetHash === undefined) return
    const current = window.location.hash
    const parsedCurrent = parseHashRoute(current)
    // Only rewrite empty hashes or already-mapped routes so custom/deep sub-hashes stay intact.
    if (current !== '' && current !== '#' && current !== '#/' && !parsedCurrent.matched) return
    if (parsedCurrent.matched && hashForPanel(parsedCurrent.panelId) === targetHash) return
    writeHash(targetHash, entryMode())
    publishHash()
  }

  const onHashOrPop = (): void => { applyCurrentHash() }
  window.addEventListener('hashchange', onHashOrPop)
  window.addEventListener('popstate', onHashOrPop)
  const unsubscribe = options.subscribePanel(syncHashFromPanel)
  applyCurrentHash()

  return {
    applyPending: () => {
      if (pendingHashPanel !== undefined) applyCurrentHash()
    },
    write: (hash, mode) => {
      // A replacing write is background bookkeeping; it must not erase an opened address still waiting for its page.
      if (mode === 'replace' && pendingHashPanel !== undefined) return
      writeHash(hash, mode)
      applyCurrentHash()
    },
    dispose: () => {
      pendingHashPanel = undefined
      unsubscribe()
      window.removeEventListener('hashchange', onHashOrPop)
      window.removeEventListener('popstate', onHashOrPop)
    },
  }
}
