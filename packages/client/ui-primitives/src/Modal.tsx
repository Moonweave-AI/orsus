import { useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEventHandler, ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import clsx from 'clsx'
import { Button } from './Button.tsx'
import { IconChevronLeftOutlineRegular, IconCloseOutlineRegular } from './icons/index.tsx'
import { useModalLayer } from './useModalLayer.ts'
import { useOverlayDocument } from './overlay-document.ts'
import { DialogTrailContext } from './DialogTrailContext.ts'
import { RightPanelContext } from './RightPanelContext.ts'
import { SidePeekContext } from './SidePeekContext.ts'
import { useRightPanelClaim } from './useRightPanelClaim.ts'
import { DialogScopeContext, dismissNested, lendShortcutScope, refreshShortcutScope } from './dialog-nesting.ts'
import css from './Modal.module.css'

interface ModalBaseProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  contentClassName?: string
  style?: CSSProperties
  shortcutModal?: string
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
  placement?: 'center' | 'end' | 'palette'
  /** Positioned element that the backdrop covers instead of the window; the dialog is centered in it. */
  container?: HTMLElement | null | undefined
  /** Whether a headless modal renders the enclosing dialog trail above its children (default false). */
  showTrail?: boolean | undefined
  /** Extra class on the backdrop, for a dialog that draws it differently. */
  maskClassName?: string | undefined
  /** Extra class on the outer element of the overlay form. */
  rootClassName?: string | undefined
}

type ModalProps = ModalBaseProps & (
  | { headless: true; closeLabel?: never }
  | { headless?: false; closeLabel: string }
)

/**
 * Render a centered, body-portaled modal over an unblurred page scrim.
 *
 * `placement="end"` renders a trailing-edge sheet. Under a {@link RightPanelContext}
 * a top-level sheet holds the single right panel: it asks the current holder to
 * close first and calls its own `onClose` without rendering when the holder
 * refuses. Inside a {@link SidePeekContext} the sheet instead renders as a
 * region covering the peek body, with a back button named by `closeLabel`.
 *
 * A dialog rendered inside another one stacks above it, also when both mount
 * together. A dismissal requested by the right panel, the peek or the navigation
 * trail asks nested dialogs first, deepest and newest first; if one stays open,
 * the enclosing `onClose` is not called. An owner that clears `open` itself is
 * not asked.
 * @param props.open - whether the dialog is showing.
 * @param props.onClose - application close command, Escape, or mask click; while a menu is open inside the
 * dialog, Escape belongs to that menu first.
 * @param props.title - dialog heading (aria-label in every mode).
 * @param props.closeLabel - localized accessible close-button label.
 * @param props.description - optional supporting sentence under the title.
 * @param props.children - dialog body; mark its initial-focus control with
 * data-modal-autofocus, or give it React autoFocus.
 * @param props.footer - action row (Cancel / Create).
 * @param props.contentClassName - optional class for a scrollable content region.
 * @param props.style - inline style for the dialog card, such as a width.
 * @param props.shortcutModal - command scope allowed by shortcut owners; unnamed
 * dialogs block application commands unless their owner allows the "other" scope.
 * @param props.headless - render children directly in the card (no default
 * header/close/body chrome); mask, card, Escape, and aria-label remain.
 * @param props.container - positioned element to cover instead of the window; the rest of the window stays usable.
 * @param props.showTrail - render the dialog trail bar in headless mode (default false).
 * @param props.maskClassName - extra class on the backdrop of the overlay form.
 * @param props.rootClassName - extra class on the overlay's outer element, which holds the backdrop and the card.
 * @param props.onKeyDownCapture - handle a nested dialog's keys before the document Escape listeners.
 * @returns null when closed; otherwise the overlay tree.
 */
export function Modal({
  open, onClose, title, closeLabel, description, children, footer, className, contentClassName, style,
  onKeyDownCapture, headless = false, shortcutModal, placement = 'center', showTrail = false, container, maskClassName, rootClassName,
}: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null)
  const rightPanel = useContext(RightPanelContext)
  const peek = useContext(SidePeekContext)
  const trailHost = useContext(DialogTrailContext)
  const enclosing = useContext(DialogScopeContext)
  const id = `dialog:${useId()}`
  const inline = placement === 'end' && peek !== undefined
  const trail = inline ? undefined : trailHost
  const current = useRef({ title, onClose })
  useLayoutEffect(() => { current.current = { title, onClose } }, [title, onClose])
  const nested = useRef(new Set<() => boolean>()).current
  const requestClose = useCallback((): boolean => {
    if (!dismissNested(nested)) return false
    flushSync(() => { current.current.onClose() })
    return dialog.current === null || !dialog.current.isConnected
  }, [nested])
  const admitted = useRightPanelClaim(
    placement === 'end' && !inline && enclosing === undefined ? rightPanel : undefined,
    open, requestClose, () => { current.current.onClose() },
  )
  const overlayDocument = useOverlayDocument()
  const target = inline ? peek.body : container ?? (overlayDocument ?? document).body
  const visible = admitted && target !== null && enclosing?.attached !== false
  useModalLayer(dialog, visible, onClose)
  const [attached, setAttached] = useState(false)
  useLayoutEffect(() => {
    if (!visible) return
    setAttached(true)
    return () => { setAttached(false) }
  }, [visible])
  // The enclosing dialog asks its nested ones; the peek asks only the outermost.
  const enclosingNested = enclosing?.nested
  const guard = enclosingNested === undefined ? peek?.guard : undefined
  useLayoutEffect(() => {
    if (!visible) return
    if (enclosingNested === undefined) return guard?.(requestClose)
    enclosingNested.add(requestClose)
    return () => { enclosingNested.delete(requestClose) }
  }, [visible, enclosingNested, guard, requestClose])
  useLayoutEffect(() => {
    if (visible && inline && dialog.current !== null) return lendShortcutScope(dialog.current)
  }, [visible, inline])
  useLayoutEffect(() => {
    if (visible && inline && dialog.current !== null) refreshShortcutScope(dialog.current)
  }, [visible, inline, shortcutModal])
  const parentTrailId = enclosing?.trailId
  useLayoutEffect(() => {
    if (!visible || trail === undefined) return
    return trail.register(id, current.current.title, requestClose, parentTrailId)
  }, [id, visible, parentTrailId, trail, requestClose])
  const trailId = trail === undefined ? parentTrailId : id
  const scope = useMemo(() => ({ trailId, attached, nested }), [trailId, attached, nested])
  useLayoutEffect(() => {
    if (visible) trail?.rename(id, title)
  }, [id, visible, title, trail])

  if (!visible) return null
  const heading = <h2 className={css.title}>{title}</h2>
  const detail = description !== undefined && description !== '' && <p className={css.description}>{description}</p>
  const bodyContent = children !== undefined && <div className={css.body}>{children}</div>
  const actions = footer !== undefined && <div className={css.footer}>{footer}</div>

  if (inline) {
    return createPortal((
      <div
        ref={dialog}
        tabIndex={-1}
        data-shortcut-modal={shortcutModal}
        className={clsx(css.inline, className)}
        role="region"
        aria-label={title}
        onKeyDownCapture={onKeyDownCapture}
      >
        <DialogScopeContext.Provider value={scope}>
          {headless
            ? children
            : (
              <>
                <div className={clsx(css.content, contentClassName)}>
                  <div className={css.header}>
                    <Button size="sm" className={css.close} aria-label={closeLabel} onClick={onClose} icon={<IconChevronLeftOutlineRegular size={14} />} />
                    {heading}
                  </div>
                  {detail}
                  {bodyContent}
                </div>
                {actions}
              </>
            )}
        </DialogScopeContext.Provider>
      </div>
    ), target)
  }

  const overlay = (
    <div className={clsx(css.root, rootClassName)} data-placement={placement} data-contained={container != null || undefined} role="presentation" onKeyDownCapture={onKeyDownCapture}>
      <div className={clsx(css.mask, maskClassName)} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialog}
        tabIndex={-1}
        data-shortcut-modal={shortcutModal}
        className={clsx(css.dialog, className)}
        style={style}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <DialogScopeContext.Provider value={scope}>
          {headless
            ? <>{showTrail && placement !== 'palette' && trail?.renderTrail(id)}{children}</>
            : (
              <>
                <div className={clsx(css.content, contentClassName)}>
                  <div className={css.header}>
                    {placement !== 'palette' && trail !== undefined ? trail.renderTrail(id, heading) : heading}
                    <Button size="sm" className={css.close} aria-label={closeLabel} onClick={onClose} icon={<IconCloseOutlineRegular size={14} />} />
                  </div>
                  {detail}
                  {bodyContent}
                </div>
                {actions}
              </>
            )}
        </DialogScopeContext.Provider>
      </div>
    </div>
  )
  // A sheet opened above this overlay must not render beneath it, inside the peek.
  return createPortal(<SidePeekContext.Provider value={undefined}>{overlay}</SidePeekContext.Provider>, target)
}
