/**
 * Global Side-Panel Coordinator (`sidePanelCoordinator`):
 * Guarantees at most ONE right-side panel (either `SidePeek`, a page `<Sheet>`, or an inline right dock like `RightSidebar`)
 * is expanded at any time, and provides `InSidePeekContext` so components rendered inside `SidePeek` render sheets/details
 * in-place inside the same `SidePeek` container instead of spawning a second stacked drawer.
 */
import { createContext, useContext, type RefObject } from 'react'

export interface SidePeekEnv {
  inPeek: boolean
  bodyRef: RefObject<HTMLDivElement | null>
}

const DEFAULT_ENV: SidePeekEnv = {
  inPeek: false,
  bodyRef: { current: null },
}

export const InSidePeekContext = createContext<SidePeekEnv>(DEFAULT_ENV)

export function useInSidePeek(): boolean {
  return useContext(InSidePeekContext).inPeek
}

export function useSidePeekEnv(): SidePeekEnv {
  return useContext(InSidePeekContext)
}

const sheetClosers = new Set<() => void>()
const dockClosers = new Set<() => void>()
let peekCloser: (() => void) | null = null

export const sidePanelCoordinator = {
  registerPeekCloser(fn: () => void): () => void {
    peekCloser = fn
    return () => {
      if (peekCloser === fn) peekCloser = null
    }
  },

  registerSheetCloser(fn: () => void): () => void {
    sheetClosers.add(fn)
    return () => { sheetClosers.delete(fn) }
  },

  registerDockCloser(fn: () => void): () => void {
    dockClosers.add(fn)
    return () => { dockClosers.delete(fn) }
  },

  /** Called right before `SidePeek` opens: closes all page-level Sheets and inline right docks. */
  onPeekOpening(): void {
    for (const fn of [...sheetClosers]) fn()
    for (const fn of [...dockClosers]) fn()
  },

  /** Called when a top-level `<Sheet>` opens (outside `SidePeek`): closes `SidePeek` and inline right docks. */
  onSheetOpening(): void {
    peekCloser?.()
    for (const fn of [...dockClosers]) fn()
  },

  /** Called when an inline right dock (`RightSidebar`) opens: closes `SidePeek` and top-level Sheets. */
  onDockOpening(): void {
    peekCloser?.()
    for (const fn of [...sheetClosers]) fn()
  },
}
