/**
 * Non-modal sheet of the Session summary, held to the upper right corner of the Conversation it describes.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/SummarySheet
 */

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import css from './Summary.module.css'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'

/** Gap between the sheet and the edges of the Conversation. */
const INSET = 8

/** Props of {@link SummarySheet}. */
export interface SummarySheetProps {
  /** Button that opened the sheet; it receives focus again on Escape. */
  readonly anchor: RefObject<HTMLButtonElement>
  /** Element id referenced by the button's `aria-controls`. */
  readonly id: string
  /** Accessible name. */
  readonly title: string
  /** Open page; a change that drops focus returns it to the sheet. */
  readonly view: string
  /** The Session in view, whose Conversation the sheet follows. */
  readonly sessionId: string
  /** Width class: the summary itself, one detail page, or the wider change list. */
  readonly size: 'summary' | 'detail' | 'changes'
  /** Dismiss on Escape or on a press or focus outside. */
  readonly close: () => void
  readonly children: ReactNode
}

/** The Conversation body on screen, whose right edge and top the sheet follows. */
function conversationBody(): Element | null {
  return document.querySelector('[data-conversation-content][data-conversation-region="chat"]')
}

/** A press or focus inside a dialog opened from the sheet still belongs to the sheet. */
function insideDialog(target: Node): boolean {
  return target instanceof Element && target.closest('[aria-modal="true"]') !== null
}

/**
 * Render the sheet and keep it in place while the window or the Conversation changes size.
 * @param props - anchor button, accessible identity, open page, width class, dismissal and content.
 * @returns the portalled sheet.
 */
export function SummarySheet({ anchor, id, title, view, sessionId, size, close, children }: SummarySheetProps): ReactNode {
  const sheet = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const element = sheet.current
    const button = anchor.current
    if (element === null || button === null) return
    let body: Element | null = null
    // Each Session draws its own Conversation element, so the sheet looks up the one on screen at every placement.
    const follow = (): void => {
      const shown = conversationBody()
      if (shown === body) return
      observer?.disconnect()
      body = shown
      if (shown !== null) observer?.observe(shown)
    }
    const place = (): void => {
      follow()
      const trigger = button.getBoundingClientRect()
      const frame = body?.getBoundingClientRect() ?? { top: trigger.bottom, right: window.innerWidth, width: window.innerWidth }
      const top = frame.top + INSET
      element.style.top = `${top}px`
      element.style.right = `${Math.max(INSET, window.innerWidth - frame.right + INSET)}px`
      element.style.maxWidth = `${Math.max(0, frame.width - 2 * INSET)}px`
      element.style.maxHeight = `${Math.max(0, window.innerHeight - top - INSET)}px`
    }
    const outside = (event: Event): void => {
      if (!(event.target instanceof Node) || button.contains(event.target) || element.contains(event.target)) return
      if (!insideDialog(event.target)) dismiss.current()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return
      if (event.target instanceof Node && insideDialog(event.target)) return
      event.preventDefault()
      dismiss.current()
      button.focus({ preventScroll: true })
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    place()
    element.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor, sessionId])
  // Opening a page unmounts the pressed row, which would leave focus on the document body.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) sheet.current?.focus({ preventScroll: true })
  }, [view])
  return createPortal(
    <div ref={sheet} id={id} role="dialog" aria-label={title} tabIndex={-1} className={css.sheet} data-size={size}
      data-session-summary="">{children}</div>,
    document.body,
  )
}
