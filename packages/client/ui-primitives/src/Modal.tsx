import { createContext, useContext, useId, useLayoutEffect, useRef } from 'react'
import type { KeyboardEventHandler, ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import clsx from 'clsx'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { useModalLayer } from './useModalLayer.ts'
import { DialogTrailContext } from './DialogTrailContext.ts'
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
  useModalLayer(dialog, open, onClose)
  const trail = useContext(DialogTrailContext)
  const parent = useContext(ParentDialog)
  const id = `dialog:${useId()}`
  const current = useRef({ title, onClose })
  useLayoutEffect(() => { current.current = { title, onClose } }, [title, onClose])
  useLayoutEffect(() => {
    if (!open || trail === undefined) return
    return trail.register(id, current.current.title, () => {
      flushSync(() => current.current.onClose())
      return dialog.current === null || !dialog.current.isConnected
    }, parent)
  }, [id, open, parent, trail])
  useLayoutEffect(() => {
    if (open) trail?.rename(id, title)
  }, [id, open, title, trail])

  if (!open) return null
  const heading = <h2 className={css.title}>{title}</h2>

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
                  {description !== undefined && description !== '' && (
                    <p className={css.description}>{description}</p>
                  )}
                  {children !== undefined && <div className={css.body}>{children}</div>}
                </div>
                {footer !== undefined && <div className={css.footer}>{footer}</div>}
              </>
            )}
        </ParentDialog.Provider>
      </div>
    </div>
  ), document.body)
}
