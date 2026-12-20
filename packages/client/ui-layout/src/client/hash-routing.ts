/**
 * Bidirectional URL-hash deep-linking for registered main panels.
 * Unknown or empty hashes preserve the shell's default selection without redirect loops.
 */
import type { MainPanelId } from './service.ts'

/** Canonical hash-route table mapping URL fragments to main panel ids (`null` = Conversation). */
const HASH_TO_PANEL: readonly (readonly [string, MainPanelId | null])[] = [
  ['#/home', 'home' as MainPanelId],
  ['#/inbox', 'comms-inbox' as MainPanelId],
  ['#/messages', 'comms-messages' as MainPanelId],
  ['#/projects', 'work-projects' as MainPanelId],
  ['#/goals', 'goals' as MainPanelId],
  ['#/calendar', 'work-calendar' as MainPanelId],
  ['#/docs', 'docs' as MainPanelId],
  ['#/files', 'space-files' as MainPanelId],
  ['#/session', null],
  ['#/org', 'org-chart' as MainPanelId],
  ['#/cluster', 'swarm' as MainPanelId],
  ['#/memory', 'memory-explorer' as MainPanelId],
  ['#/automations', 'automations' as MainPanelId],
  ['#/customize', 'customize' as MainPanelId],
  ['#/settings', 'settings' as MainPanelId],
  ['#/computer', 'settings' as MainPanelId],
]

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
  /** Remove listeners and panel subscriptions. */
  readonly dispose: () => void
}

/**
 * Wire bidirectional `hashchange`/`popstate` synchronization between `window.location.hash`
 * and the layout controller's active main panel.
 * @param options - selection hook, panel existence predicate, and active panel observer.
 * @returns handle exposing `applyPending` (for late panel registrations) and `dispose`.
 */
export function attachHashRouting(options: {
  readonly selectPanel: (id: MainPanelId | null) => void
  readonly hasPanel: (id: MainPanelId) => boolean
  readonly subscribePanel: (listener: () => void) => () => void
  readonly getActivePanel: () => MainPanelId | null
}): HashRoutingHandle {
  if (typeof window === 'undefined') return { applyPending: () => {}, dispose: () => {} }
  let syncingFromHash = false
  let pendingHashPanel: MainPanelId | undefined

  const applyCurrentHash = (): void => {
    const parsed = parseHashRoute(window.location.hash)
    if (!parsed.matched) {
      pendingHashPanel = undefined
      return
    }
    if (parsed.panelId !== null && !options.hasPanel(parsed.panelId)) {
      pendingHashPanel = parsed.panelId
      return
    }
    pendingHashPanel = undefined
    if (options.getActivePanel() === parsed.panelId) return
    syncingFromHash = true
    try {
      options.selectPanel(parsed.panelId)
    } finally {
      syncingFromHash = false
    }
  }

  const syncHashFromPanel = (): void => {
    if (syncingFromHash) return
    if (pendingHashPanel !== undefined && options.hasPanel(pendingHashPanel)) {
      applyCurrentHash()
      return
    }
    const targetHash = hashForPanel(options.getActivePanel())
    if (targetHash === undefined) return
    const current = window.location.hash
    const parsedCurrent = parseHashRoute(current)
    // Only rewrite empty hashes or already-mapped routes so custom/deep sub-hashes stay intact.
    if (current !== '' && current !== '#' && current !== '#/' && !parsedCurrent.matched) return
    if (parsedCurrent.matched && hashForPanel(parsedCurrent.panelId) === targetHash) return
    if (current !== targetHash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`)
    }
  }

  const onHashOrPop = (): void => { applyCurrentHash() }
  window.addEventListener('hashchange', onHashOrPop)
  window.addEventListener('popstate', onHashOrPop)
  const unsubscribe = options.subscribePanel(syncHashFromPanel)
  applyCurrentHash()

  return {
    applyPending: () => {
      if (pendingHashPanel !== undefined && options.hasPanel(pendingHashPanel)) {
        applyCurrentHash()
      }
    },
    dispose: () => {
      pendingHashPanel = undefined
      unsubscribe()
      window.removeEventListener('hashchange', onHashOrPop)
      window.removeEventListener('popstate', onHashOrPop)
    },
  }
}
