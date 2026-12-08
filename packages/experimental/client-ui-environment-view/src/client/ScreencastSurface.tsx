/** The browser surface: the latest screencast frame, with pointer, wheel, key, and paste capture while the human controls it. @module */

import { useRef, type ClipboardEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type WheelEvent } from 'react'
import type { ViewInput, ViewPointerButton, VirtualCursorState } from '../types.ts'
import type { ViewScreen } from './model.ts'
import { VirtualCursorOverlay, type VirtualCursorLabels } from './VirtualCursorOverlay.tsx'
import css from './environment-view.module.css'

/** Props of {@link ScreencastSurface}. */
export interface ScreencastSurfaceProps {
  /** Latest frame; `undefined` draws nothing. */
  readonly screen: ViewScreen | undefined
  /** Accessible name of the screen. */
  readonly label: string
  /** Whether the human controls the browser; without it, interaction either auto-steps-in or reports that a takeover is needed. */
  readonly controlling: boolean
  /** When `true`, intentional clicks, keys, scroll, or paste forward to `send` so the model can auto-acquire control. */
  readonly autoStepIn?: boolean | undefined
  /** Send one input item to the Host. */
  readonly send: (input: ViewInput) => void
  /** Report that the human tried to interact without taking over. */
  readonly blocked: () => void
  /** Optional live synthetic Agent cursor rendered above the stream. */
  readonly cursor?: VirtualCursorState | undefined
  /** Localized labels for the synthetic cursor overlay. */
  readonly cursorLabels?: VirtualCursorLabels | undefined
}

/** Minimum milliseconds between two pointer moves sent to the Host. */
const MOVE_INTERVAL_MS = 16

const BUTTONS: readonly ViewPointerButton[] = ['left', 'middle', 'right']

/** CDP modifier bit set of a DOM event: Alt 1, Ctrl 2, Meta 4, Shift 8. */
function modifiersOf(
  event: { readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean },
): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
}

/** Button held during a move: the lowest pressed one, so drags select text. */
function heldButton(buttons: number): ViewPointerButton {
  if ((buttons & 1) !== 0) return 'left'
  if ((buttons & 4) !== 0) return 'middle'
  if ((buttons & 2) !== 0) return 'right'
  return 'none'
}

/**
 * Draw the browser screencast and forward the human's input.
 * @param props - frame, label, control state, and the input sinks.
 * @returns the focusable screen.
 */
export function ScreencastSurface({
  screen, label, controlling, autoStepIn = false, send, blocked, cursor, cursorLabels,
}: ScreencastSurfaceProps): ReactNode {
  const image = useRef<HTMLImageElement>(null)
  const lastMove = useRef(0)
  const interactive = controlling || autoStepIn

  /** Viewport position of a client position, in the coordinate space of the frame. */
  const position = (clientX: number, clientY: number): { x: number; y: number } | undefined => {
    const rect = image.current?.getBoundingClientRect()
    if (rect === undefined || screen === undefined || rect.width === 0 || rect.height === 0) return undefined
    return { x: (clientX - rect.left) * screen.width / rect.width, y: (clientY - rect.top) * screen.height / rect.height }
  }

  const onPointer = (action: 'move' | 'down' | 'up') => (event: PointerEvent<HTMLDivElement>): void => {
    if (action === 'move' && !controlling) return
    if (!interactive) {
      if (action === 'down') blocked()
      return
    }
    const at = position(event.clientX, event.clientY)
    if (at === undefined) return
    if (action === 'move') {
      if (event.timeStamp - lastMove.current < MOVE_INTERVAL_MS) return
      lastMove.current = event.timeStamp
    } else {
      event.currentTarget.focus()
      if (action === 'down' && typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
    }
    send({
      type: 'pointer', action, ...at, clicks: action === 'move' ? 0 : Math.max(1, event.detail),
      button: action === 'move' ? heldButton(event.buttons) : (BUTTONS[event.button] ?? 'left'), modifiers: modifiersOf(event),
    })
  }

  const onWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (!interactive) return
    const at = position(event.clientX, event.clientY)
    if (at !== undefined) send({ type: 'wheel', ...at, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifiersOf(event) })
  }

  const onKey = (action: 'down' | 'up') => (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!interactive) {
      if (action === 'down') blocked()
      return
    }
    event.preventDefault()
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey
    const text = printable ? event.key : event.key === 'Enter' ? '\r' : undefined
    send({ type: 'key', action, key: event.key, code: event.code, modifiers: modifiersOf(event), ...text === undefined ? {} : { text } })
  }

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (!interactive) return
    event.preventDefault()
    const text = event.clipboardData.getData('text/plain')
    if (text !== '') send({ type: 'text', text })
  }

  return (
    <div
      className={css.screen}
      role="application"
      aria-label={label}
      tabIndex={0}
      data-controlling={controlling ? '' : undefined}
      onPointerDown={onPointer('down')}
      onPointerUp={onPointer('up')}
      onPointerMove={onPointer('move')}
      onWheel={onWheel}
      onKeyDown={onKey('down')}
      onKeyUp={onKey('up')}
      onPaste={onPaste}
      onContextMenu={(event) => { if (controlling) event.preventDefault() }}
    >
      {screen !== undefined && (
        <img
          ref={image}
          className={css.frame}
          src={`data:${screen.data.startsWith('iVBOR') ? 'image/png' : screen.data.startsWith('PHN2') ? 'image/svg+xml' : 'image/jpeg'};base64,${screen.data}`}
          alt=""
          draggable={false}
        />
      )}
      {cursor !== undefined && cursorLabels !== undefined && (
        <VirtualCursorOverlay
          cursor={cursor}
          viewport={screen === undefined ? undefined : { width: screen.width, height: screen.height }}
          labels={cursorLabels}
        />
      )}
    </div>
  )
}
