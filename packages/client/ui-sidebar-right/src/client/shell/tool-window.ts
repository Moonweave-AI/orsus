/**
 * Second browser windows that show one sidebar tab each.
 *
 * A window belongs to the application page: it runs no scripts of its own, its
 * content is portaled from the application's React tree, and it closes with the
 * page. The application's style sheets and theme attributes are copied into it
 * and follow later changes.
 * @module @moonweaveai/orsus-client-ui-sidebar-right/client/shell/tool-window
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { addFrameWindow } from '@moonweaveai/orsus-client-store'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'

/** Window name prefix; the Desktop shell admits only `about:blank` windows named with it. */
export const TOOL_WINDOW_NAME = 'orsus-tool-'

/** One open tool window. */
export interface ToolWindowHandle {
  /** The document that shows the tab. */
  readonly document: Document
  /** Close the window; its closed callback still runs. */
  readonly close: () => void
}

/** Wire application input into a new tool window; returns the release. */
export type AdoptToolWindow = (child: Window) => () => void

const STYLE_SELECTOR = 'style, link[rel="stylesheet"]'

/** Copy one style element; a link keeps its absolute address because the new document has no path of its own. */
function copyStyle(source: Element, target: Document): Element {
  const copy = target.importNode(source, true)
  if (source.tagName === 'LINK') copy.setAttribute('href', (source as HTMLLinkElement).href)
  return copy
}

/** Mirror style sheets and root attributes into a tool window until the returned cleanup runs. */
function mirrorPresentation(source: Document, target: Document): () => void {
  const copies = new Map<Element, { readonly text: string | null; readonly copy: Element }>()
  const styles = (): void => {
    const current = [...source.querySelectorAll(STYLE_SELECTOR)]
    for (const [original, { copy }] of copies) {
      if (current.includes(original)) continue
      copy.remove()
      copies.delete(original)
    }
    let previous: Element | undefined
    for (const original of current) {
      const text = original.textContent
      let entry = copies.get(original)
      if (entry?.text !== text) {
        entry?.copy.remove()
        entry = { text, copy: copyStyle(original, target) }
        copies.set(original, entry)
      }
      const { copy } = entry as { readonly copy: Element }
      const inPlace = copy.parentNode === target.head && copy.previousElementSibling === (previous ?? null)
      if (!inPlace) target.head.insertBefore(copy, previous === undefined ? target.head.firstChild : previous.nextSibling)
      previous = copy
    }
  }
  const attributes = (): void => {
    for (const [from, to] of [[source.documentElement, target.documentElement], [source.body, target.body]] as const) {
      for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name)
      for (const { name, value } of [...from.attributes]) if (to.getAttribute(name) !== value) to.setAttribute(name, value)
    }
  }
  styles()
  attributes()
  const styleObserver = new MutationObserver(styles)
  styleObserver.observe(source.head, { childList: true, subtree: true, characterData: true })
  const attributeObserver = new MutationObserver(attributes)
  attributeObserver.observe(source.documentElement, { attributes: true })
  attributeObserver.observe(source.body, { attributes: true })
  return () => { styleObserver.disconnect(); attributeObserver.disconnect() }
}

let opened = 0

/**
 * Open an empty window styled like the application.
 * @param onClosed - called once when the window closes, by the member or through the handle.
 * @param adopt - wires application input into the window while it is open.
 * @returns the open window, or undefined when the browser blocked it.
 */
export function openToolWindow(onClosed: () => void, adopt?: AdoptToolWindow): ToolWindowHandle | undefined {
  opened += 1
  const child = window.open('about:blank', `${TOOL_WINDOW_NAME}${opened}`, 'popup,width=650,height=640')
  if (child === null) return undefined
  child.opener = null
  const { document: target } = child
  // A file dropped outside a drop target would otherwise open in place of the tab.
  const refuseDrop = (event: Event): void => { event.preventDefault() }
  target.addEventListener('dragover', refuseDrop)
  target.addEventListener('drop', refuseDrop)
  const stopMirroring = mirrorPresentation(document, target)
  // The application window may be hidden while this one shows streamed content.
  const removeFrames = addFrameWindow(child)
  const release = adopt?.(child)
  const close = (): void => { if (!child.closed) child.close() }
  child.addEventListener('pagehide', () => {
    stopMirroring()
    removeFrames()
    release?.()
    window.removeEventListener('pagehide', close)
    onClosed()
    // A reload of the window hides its page without closing it, which would leave a blank window.
    close()
  }, { once: true })
  window.addEventListener('pagehide', close)
  return { document: target, close }
}

/** Windows of one Session's sidebar tabs. */
export interface ToolWindows {
  readonly windows: ReadonlyMap<TabId, ToolWindowHandle>
  /** The tab whose window the browser blocked, until the member dismisses the notice. */
  readonly blocked: TabId | undefined
  readonly detach: (tabId: TabId) => void
  readonly attach: (tabId: TabId) => void
  readonly dismissBlocked: () => void
}

/**
 * Keep the tool windows of one Session's tabs; a window closes with its tab and with this owner.
 * @param tabs - the Session's committed tabs by id.
 * @param adopt - wires application input into each window.
 * @returns the open windows and the commands that move a tab between the panel and its own window.
 */
export function useToolWindows(tabs: Readonly<Record<string, unknown>>, adopt?: AdoptToolWindow): ToolWindows {
  const [windows, setWindows] = useState<ReadonlyMap<TabId, ToolWindowHandle>>(() => new Map())
  const [blocked, setBlocked] = useState<TabId>()
  const live = useRef(windows)
  live.current = windows
  const forget = useCallback((tabId: TabId) => {
    setWindows((current) => {
      if (!current.has(tabId)) return current
      const next = new Map(current)
      next.delete(tabId)
      return next
    })
  }, [])
  const attach = useCallback((tabId: TabId) => {
    forget(tabId)
    live.current.get(tabId)?.close()
  }, [forget])
  const detach = useCallback((tabId: TabId) => {
    if (live.current.has(tabId)) return
    const handle = openToolWindow(() => { forget(tabId) }, adopt)
    setBlocked(handle === undefined ? tabId : undefined)
    if (handle !== undefined) setWindows(current => new Map(current).set(tabId, handle))
  }, [forget, adopt])
  useEffect(() => {
    for (const tabId of windows.keys()) if (tabs[tabId] === undefined) attach(tabId)
  }, [windows, tabs, attach])
  useEffect(() => () => { for (const handle of live.current.values()) handle.close() }, [])
  const dismissBlocked = useCallback(() => { setBlocked(undefined) }, [])
  return { windows, blocked, detach, attach, dismissBlocked }
}
