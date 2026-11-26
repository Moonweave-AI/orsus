/** Dismissal order and shared chrome for dialogs opened inside other dialogs. */
import { createContext } from 'react'
import { modalSelector } from './useModalLayer.ts'

/** What a dialog tells the dialogs rendered inside it. */
export interface DialogScope {
  /** Nearest enclosing dialog the navigation trail registered. */
  readonly trailId: string | undefined
  /** Nested dialogs wait for this, so their layers and portals follow the enclosing one. */
  readonly attached: boolean
  /** Dismissals of the directly nested dialogs, oldest first. */
  readonly nested: Set<() => boolean>
}

/** Present inside a dialog's content. */
export const DialogScopeContext = createContext<DialogScope | undefined>(undefined)

/**
 * Ask nested dialogs to close, newest first; each asks its own nested dialogs before itself.
 * @param nested - live dismissals; one withdrawn during the walk is skipped.
 * @returns false as soon as one stays open, leaving the remaining ones unasked.
 */
export function dismissNested(nested: ReadonlySet<() => boolean>): boolean {
  for (const requestClose of [...nested].reverse()) {
    if (nested.has(requestClose) && !requestClose()) return false
  }
  return true
}

const inlineSheets = new WeakMap<Element, HTMLElement[]>()

function applyScope(host: Element, sheets: readonly HTMLElement[]): void {
  const scope = sheets.at(-1)?.dataset.shortcutModal
  if (scope === undefined) host.removeAttribute('data-shortcut-modal')
  else host.setAttribute('data-shortcut-modal', scope)
}

function enclosingDialog(sheet: HTMLElement): Element | null {
  return sheet.parentElement?.closest(modalSelector) ?? null
}

/**
 * Reapply the lent scope after a sheet's own scope changed.
 * @param sheet - attached in-place sheet.
 */
export function refreshShortcutScope(sheet: HTMLElement): void {
  const host = enclosingDialog(sheet)
  const sheets = host === null ? undefined : inlineSheets.get(host)
  if (host !== null && sheets !== undefined) applyScope(host, sheets)
}

/**
 * Shortcut owners read the scope of the foreground dialog, which a sheet rendered
 * as a region is not. Give the enclosing dialog the newest such sheet's scope.
 * @param sheet - attached in-place sheet carrying its own `data-shortcut-modal`.
 * @returns the disposer that restores the previous sheet's scope.
 */
export function lendShortcutScope(sheet: HTMLElement): () => void {
  const host = enclosingDialog(sheet)
  if (host === null) return () => {}
  const sheets = inlineSheets.get(host) ?? []
  inlineSheets.set(host, sheets)
  sheets.push(sheet)
  applyScope(host, sheets)
  return () => {
    sheets.splice(sheets.indexOf(sheet), 1)
    applyScope(host, sheets)
  }
}
