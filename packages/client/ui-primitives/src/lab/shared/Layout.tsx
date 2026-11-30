/* oxlint-disable @stylistic/max-len, typescript/no-dynamic-delete -- ported from the design lab with its one-line handlers so the port stays diffable against the lab; page ids are the keys of the persisted per-page map */
import { useSyncExternalStore } from 'react'
import type { MenuEntry } from './Menus.tsx'

interface LayoutPrefs { defaultFull: boolean; pages: Record<string, boolean> }
let prefs: LayoutPrefs = { defaultFull: false, pages: {} }
try { const r = localStorage.getItem('lab.pagelayout.v1'); if (r) prefs = JSON.parse(r) as LayoutPrefs } catch (error) { void error }
const subs = new Set<() => void>()
const save = (p: LayoutPrefs) => { prefs = p; try { localStorage.setItem('lab.pagelayout.v1', JSON.stringify(p)) } catch (error) { void error } subs.forEach((f) =>{  f() }) }
const use = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => prefs)

/** Full-width state of one document page: the per-page override if set, else the global default. `setFull(null)` clears the override. */
export function usePageFullWidth(pageId?: string  ) {
  const p = use()
  const override = pageId ? p.pages[pageId] : undefined
  return { full: override ?? p.defaultFull, override, setFull: (v: boolean | null) => { if (!pageId) return; const pages = { ...prefs.pages }; if (v === null) delete pages[pageId]; else pages[pageId] = v; save({ ...prefs, pages }) } }
}
/** Global default for reading pages (Settings > Appearance: "Full width by default"). */
export function useDefaultFullWidth() { const p = use(); return [p.defaultFull, (v: boolean) =>{  save({ ...prefs, defaultFull: v }) }] as const }
/** Checked menu entry for a page's ⋯ menu: "Full width". Pass the page id the PageFrame uses. */
export function fullWidthEntry(pageId: string, full: boolean, label: string): MenuEntry {
  return { id: 'full-width', label, checked: full, onSelect: () => { const cur = prefs.pages[pageId] ?? prefs.defaultFull; const pages = { ...prefs.pages, [pageId]: !cur }; save({ ...prefs, pages }) } }
}
