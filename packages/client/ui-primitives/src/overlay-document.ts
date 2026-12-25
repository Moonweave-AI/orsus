/**
 * The document that shows a component when its content is drawn in a second window of the same page.
 *
 * React runs once, in the application's window. Content portaled into another
 * window keeps that React tree, but its menus, dialogs, listeners and viewport
 * measurements belong to the window the user is looking at. Elements created
 * there are not `instanceof` this window's DOM classes, so the checks here read
 * properties.
 * @module @moonweaveai/orsus-client-ui-primitives/overlay-document
 */
import { createContext, useContext } from 'react'

const OverlayDocumentContext = createContext<Document | undefined>(undefined)

/** Names the document that overlays opened below it are portaled into. */
export const OverlayDocumentProvider = OverlayDocumentContext.Provider

/**
 * Read the document that shows this component.
 * @returns the second window's document, or undefined in the application's own window.
 */
export function useOverlayDocument(): Document | undefined {
  return useContext(OverlayDocumentContext)
}

/**
 * Resolve the window that shows a node.
 * @param node - a mounted node; without one, or while its document has no window, the application's window is used.
 * @returns the window whose viewport and events apply to the node.
 */
export function windowOf(node: Node | null | undefined): Window {
  return node?.ownerDocument?.defaultView ?? window
}

/**
 * Tell whether an event target or focused element is an HTML element of any window.
 * @param target - the value to test.
 * @returns whether HTML element members, such as `focus` and `offsetWidth`, can be read.
 */
export function isHtmlElement(target: EventTarget | null | undefined): target is HTMLElement {
  return target !== null && target !== undefined && 'offsetParent' in target
}

/**
 * Tell whether an event target is a DOM node of any window.
 * @param target - the value to test.
 * @returns whether the value can be passed to `contains`.
 */
export function isDomNode(target: EventTarget | null | undefined): target is Node {
  return target !== null && target !== undefined && 'nodeType' in target
}

/**
 * Tell whether an event target is an HTML or SVG element of any window.
 * @param target - the value to test.
 * @returns whether element members, such as `closest`, can be read.
 */
export function isDomElement(target: EventTarget | null | undefined): target is Element {
  return isDomNode(target) && target.nodeType === 1
}
