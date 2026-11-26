import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef } from 'react'
import type { KeyboardEventHandler, ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import clsx from 'clsx'
import { IconChevronLeftOutlineRegular, IconCloseOutlineRegular } from './icons/index.tsx'
import { useModalLayer } from './useModalLayer.ts'
import { DialogTrailContext } from './DialogTrailContext.ts'
import { RightPanelContext } from './RightPanelContext.ts'
import { SidePeekContext } from './SidePeekContext.ts'
import { useRightPanelClaim } from './useRightPanelClaim.ts'
import css from './Modal.module.css'

const ParentDialog = createContext<string | undefined>(undefined)

interface ModalBaseProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  contentClassName?: string
  shortcutModal?: string
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
  backdropBlur?: boolean
  placement?: 'center' | 'end' | 'palette'
}

type ModalProps = ModalBaseProps & (
  | { headless: true; closeLabel?: never }
  | { headless?: false; closeLabel: string }
)

/**
 * Render a centered, body-portaled modal over a blurred page mask.
 *
 * `placement="end"` renders a trailing-edge sheet. Under a {@link RightPanelContext}
 * a top-level sheet holds the single right panel: it asks the current holder to
 * close first and calls its own `onClose` without rendering when the holder
 * refuses. Inside a {@link SidePeekContext} the sheet instead renders as a
 * region covering the peek body, with a back button named by `closeLabel`.
 * @param props.open - whether the dialog is showing.
 * @param props.onClose - application close command, Escape, or mask click; while a menu is open inside the
 * dialog, Escape belongs to that menu first.
 * @param props.title - dialog heading (aria-label in every mode).
 * @param props.closeLabel - localized accessible close-button label.
 * @param props.description - optional supporting sentence under the title.
 * @param props.children - dialog body; mark its initial-focus control with
 * data-modal-autofocus instead of React autoFocus to preserve return focus.
 * @param props.footer - action row (Cancel / Create).
 * @param props.contentClassName - optional class for a scrollable content region.
 * @param props.backdropBlur - disable when the caller already blurs the page; defaults to true.
 * @param props.shortcutModal - command scope allowed by shortcut owners; unnamed
 * dialogs block application commands unless their owner allows the "other" scope.
 * @param props.headless - render children directly in the card (no default
 * header/close/body chrome); mask, card, Escape, and aria-label remain.
 * @param props.onKeyDownCapture - handle a nested dialog's keys before the document Escape listeners.
 * @returns null when closed; otherwise the overlay tree.
 */
export function Modal({
  open, onClose, title, closeLabel, description, children, footer, className, contentClassName,
  onKeyDownCapture, headless = false, backdropBlur = true, shortcutModal, placement = 'center',
}: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null)
  const rightPanel = useContext(RightPanelContext)
  const peek = useContext(SidePeekContext)
  const trailHost = useContext(DialogTrailContext)
  const parent = useContext(ParentDialog)
  const id = `dialog:${useId()}`
  const inline = placement === 'end' && peek !== undefined
  const trail = inline ? undefined : trailHost
  const current = useRef({ title, onClose })
  useLayoutEffect(() => { current.current = { title, onClose } }, [title, onClose])
  const requestClose = useCallback((): boolean => {
    flushSync(() => { current.current.onClose() })
    return dialog.current === null || !dialog.current.isConnected
  }, [])
  const admitted = useRightPanelClaim(
    placement === 'end' && !inline && parent === undefined ? rightPanel : undefined,
    open, requestClose, () => { current.current.onClose() },
  )
  const target = inline ? peek.body : document.body
  const visible = admitted && target !== null
  useModalLayer(dialog, visible, onClose)
  const guard = inline ? peek.guard : undefined
  useLayoutEffect(() => {
    if (!open || guard === undefined) return
    return guard(requestClose)
  }, [open, guard, requestClose])
  useLayoutEffect(() => {
    if (!visible || trail === undefined) return
    return trail.register(id, current.current.title, requestClose, parent)
  }, [id, visible, parent, trail, requestClose])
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
        <ParentDialog.Provider value={id}>
          {headless
            ? children
            : (
              <>
                <div className={clsx(css.content, contentClassName)}>
                  <div className={css.header}>
                    <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
                      <IconChevronLeftOutlineRegular size={14} />
                    </button>
                    {heading}
                  </div>
                  {detail}
                  {bodyContent}
                </div>
                {actions}
              </>
            )}
        </ParentDialog.Provider>
      </div>
    ), target)
  }

  return createPortal((
    <div className={css.root} data-placement={placement} role="presentation" onKeyDownCapture={onKeyDownCapture}>
      <div className={css.mask} style={backdropBlur ? undefined : { backdropFilter: 'none' }} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialog}
        tabIndex={-1}
        data-shortcut-modal={shortcutModal}
        className={clsx(css.dialog, className)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <ParentDialog.Provider value={id}>
          {headless
            ? <>{placement !== 'palette' && trail?.renderTrail(id)}{children}</>
            : (
              <>
                <div className={clsx(css.content, contentClassName)}>
                  <div className={css.header}>
                    {placement !== 'palette' && trail !== undefined ? trail.renderTrail(id, heading) : heading}
                    <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
                      <IconCloseOutlineRegular size={14} />
                    </button>
                  </div>
                  {detail}
                  {bodyContent}
                </div>
                {actions}
              </>
            )}
        </ParentDialog.Provider>
      </div>
    </div>
  ), target)
}
