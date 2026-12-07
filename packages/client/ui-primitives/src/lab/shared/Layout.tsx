/* oxlint-disable @stylistic/max-len, typescript/no-dynamic-delete -- ported from the design lab with its one-line handlers so the port stays diffable against the lab; page ids are the keys of the persisted per-page map */
import { useEffect, useSyncExternalStore } from 'react'
import type { MenuEntry } from './Menus.tsx'

/** Body attribute reflecting the global full-width layout preference (`"true"` or `"false"`). */
export const FULL_WIDTH_BODY_ATTRIBUTE = 'data-layout-full-width'

interface LayoutPrefs { defaultFull: boolean; pages: Record<string, boolean> }
const syncFullWidthAttr = (full: boolean) => { if (typeof document !== 'undefined' && document.body != null) document.body.setAttribute(FULL_WIDTH_BODY_ATTRIBUTE, full ? 'true' : 'false') }
let prefs: LayoutPrefs = { defaultFull: false, pages: {} }
try { const r = localStorage.getItem('lab.pagelayout.v1'); if (r) prefs = JSON.parse(r) as LayoutPrefs } catch (error) { void error }
syncFullWidthAttr(prefs.defaultFull)
const subs = new Set<() => void>()
const save = (p: LayoutPrefs) => { prefs = p; syncFullWidthAttr(p.defaultFull); try { localStorage.setItem('lab.pagelayout.v1', JSON.stringify(p)) } catch (error) { void error } subs.forEach((f) =>{  f() }) }
const use = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => prefs)

/**
 * Full-width state of one document page: the per-page override if set, else the global default. `setFull(null)` clears the override.
 * @param pageId - optional page identifier for per-page overrides.
 * @returns effective full-width flag, optional override, and setter.
 */
export function usePageFullWidth(pageId?: string  ) {
  const p = use()
  const override = pageId ? p.pages[pageId] : undefined
  return { full: override ?? p.defaultFull, override, setFull: (v: boolean | null) => { if (!pageId) return; const pages = { ...prefs.pages }; if (v === null) delete pages[pageId]; else pages[pageId] = v; save({ ...prefs, pages }) } }
}
/**
 * Global default for reading and chat pages (Settings > Appearance: "Full width").
 * Syncs `document.body[data-layout-full-width]` live on mount and change.
 * @returns current full-width flag and setter tuple.
 */
export function useDefaultFullWidth() {
  const p = use()
  useEffect(() => { syncFullWidthAttr(p.defaultFull) }, [p.defaultFull])
  return [p.defaultFull, (v: boolean) =>{  save({ ...prefs, defaultFull: v }) }] as const
}
/**
 * Checked menu entry for a page's ⋯ menu: "Full width". Pass the page id the PageFrame uses.
 * @param pageId - page identifier matching `PageFrame`.
 * @param full - current checked state.
 * @param label - localized menu label.
 * @returns menu entry toggling this page's override.
 */
export function fullWidthEntry(pageId: string, full: boolean, label: string): MenuEntry {
  return { id: 'full-width', label, checked: full, onSelect: () => { const cur = prefs.pages[pageId] ?? prefs.defaultFull; const pages = { ...prefs.pages, [pageId]: !cur }; save({ ...prefs, pages }) } }
}
