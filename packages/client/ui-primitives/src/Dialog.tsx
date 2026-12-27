// Dialog: the one modal form dialog (header, scrolling body, footer) built on Modal, so nesting,
// focus return and Escape ownership stay shared with every other overlay. ConfirmDialog is the
// consequence prompt callers open for a destructive command.

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { Button as LabButton } from './Button.tsx'
import { IconButton } from './IconButton.tsx'
import { DiscardQuestion, useDiscardQuestion } from './DiscardQuestion.tsx'
import type { DiscardLabels } from './DiscardQuestion.tsx'
import { Tabs } from './ds/Tabs.tsx'
import { Modal } from './Modal.tsx'
import { popupSelector } from './useModalLayer.ts'
import css from './Dialog.module.css'
import { isComposingKey } from './keyboard-composition.ts'

/** Stepper under a dialog title, such as an agent creation wizard. */
export interface DialogSteps {
  /** Localized step names in order. */
  labels: string[]
  /** Zero-based index of the current step. */
  current: number
  /** Localized accessible name of the step list. */
  label: string
}

/** `sm` 440 (confirm), `md` 560 (form), `lg` 680 (create and settings). */
export type DialogSize = 'sm' | 'md' | 'lg'

const widths: Record<DialogSize, number> = { sm: 440, md: 560, lg: 680 }

/** Underline tabs shown under a dialog header; they do not scroll with the body. */
export interface DialogTabs {
  items: { id: string; label: string; count?: number }[]
  value: string
  onChange: (id: string) => void
  /** Localized accessible name of the tab list. */
  label: string
}

/** Unsaved-edit handling: passing `dirty` requires the localized discard prompt. */
export type DialogDirty = { dirty?: false; discard?: DiscardLabels } | { dirty: boolean; discard: DiscardLabels }

/** Props shared by {@link Dialog} and the dialogs composed from it. */
export type DialogProps = {
  title: string
  /** One muted line under the title. */
  description?: string
  children: ReactNode
  /** Footer content (buttons); omit for dialogs that save in place. */
  footer?: ReactNode
  /** Close command: Escape, the scrim and the close button route here once the dialog is clean. */
  onClose: () => void
  /** Localized accessible name of the close button. */
  closeLabel: string
  /** Render inline (gallery, tests): no portal, scrim, focus trap or keys. */
  static?: boolean
  size?: DialogSize
  /** `true` is `size="md"`. */
  wide?: boolean
  /** A size name, or a pixel width. */
  width?: DialogSize | number
  steps?: DialogSteps
  /** Replaces the title block in the header (the close button stays). The title still names the dialog. */
  head?: ReactNode
  tabs?: DialogTabs
  /** Called on Cmd/Ctrl+Enter, unless the footer's last button, its primary action, is disabled. */
  onSubmit?: () => void
  /** Dropped files anywhere on the dialog; shows `dropLabel` while dragging. */
  onFiles?: (files: File[]) => void
  /** Localized hint shown over the dialog while files are dragged; required with `onFiles`. */
  dropLabel?: string
  /** Extra class on the dialog element. */
  className?: string | undefined
  /** Draw the look of the settings, customization and organization pages; see `.soft`. */
  soft?: boolean | undefined
} & DialogDirty

function pixelWidth({ size, wide, width }: Pick<DialogProps, 'size' | 'wide' | 'width'>): number {
  if (typeof width === 'number') return width
  return widths[size ?? width ?? (wide === true ? 'md' : 'sm')]
}

const bodyField = 'input:not(:disabled), textarea:not(:disabled), select:not(:disabled)'

/** Body wrapper whose layout effect marks the initial-focus control before Modal captures focus. */
function DialogBody({ children, edge, bodyId }: {
  children: ReactNode
  edge: (top: boolean, bottom: boolean) => void
  bodyId: string
}) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = body.current
    /* v8 ignore next -- the ref is attached before any layout effect runs. */
    if (element === null) return
    const card = element.closest<HTMLElement>('[role="dialog"]')
    const target = card?.querySelector<HTMLElement>('[data-autofocus]')
      ?? element.querySelector<HTMLElement>(bodyField)
      ?? element.querySelector<HTMLElement>('button:not(:disabled)')
      ?? card?.querySelector<HTMLElement>('[data-dialog-part="footer"] button:not(:disabled)')
      ?? element
    target.setAttribute('data-modal-autofocus', '')
    const measure = (): void => {
      edge(element.scrollTop > 0, element.scrollTop + element.clientHeight < element.scrollHeight - 1)
    }
    measure()
    element.addEventListener('scroll', measure, { passive: true })
    if (typeof ResizeObserver === 'undefined') return () => { element.removeEventListener('scroll', measure) }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild)
    return () => { observer.disconnect(); element.removeEventListener('scroll', measure) }
  }, [edge])
  return <div ref={body} id={bodyId} tabIndex={-1} className={css.body} data-dialog-part="body">{children}</div>
}

/**
 * The one modal form dialog: a raised card whose body scrolls between a fixed header and footer, with a
 * hairline on each only while content is hidden behind it. Escape, the scrim and the close button close
 * a clean dialog and ask to discard a dirty one; Cmd/Ctrl+Enter calls `onSubmit` once per press; Tab is trapped and
 * focus returns on close. Initial focus goes to `[data-autofocus]`, else the first body field, else the
 * first body button, else the first footer button. The discard question replaces the dialog's content while
 * the fields stay mounted; Escape and the scrim then return to the dialog. Below 520px, setting rows stack labels above controls.
 * @param props - see {@link DialogProps}.
 * @returns the portaled dialog, or the bare card when `static`.
 */
export function Dialog(props: DialogProps) {
  const {
    title, description, children, footer, onClose, closeLabel, static: inline, steps, head, tabs,
    dirty, discard, onSubmit, onFiles, dropLabel, className, soft,
  } = props
  const id = useId()
  const [edges, setEdges] = useState({ top: false, bottom: false })
  const { asking, request, question } = useDiscardQuestion(dirty === true ? discard : undefined, onClose)
  const [dragging, setDragging] = useState(false)
  const edge = useCallback((top: boolean, bottom: boolean) => {
    setEdges(previous => previous.top === top && previous.bottom === bottom ? previous : { top, bottom })
  }, [])
  const style = { '--dialog-width': `${pixelWidth(props)}px` } as CSSProperties
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (asking || onSubmit === undefined) return
    // React also delivers the keys of a dialog opened from this one, which submits for itself.
    if (!event.currentTarget.contains(event.target as Node)) return
    if ((event.target as Element).closest(`${popupSelector}, [data-popover-portal]`) !== null) return
    // An Enter that confirms an input-method candidate belongs to the field.
    if (isComposingKey(event)) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      const primary = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-dialog-part="footer"] button')].at(-1)
      if (!event.repeat && primary?.disabled !== true) onSubmit()
    }
  }
  const drop = onFiles === undefined || asking ? {} : {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) }
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      setDragging(false)
      onFiles([...event.dataTransfer.files])
    },
  }
  const content = (
    <div className={css.content} hidden={asking}>
      <header className={css.header} data-dialog-part="header" data-edge={edges.top ? true : undefined}>
        {head ?? (
          <div className={css.heading}>
            <h2 className={css.title}>{title}</h2>
            {description !== undefined && <p className={css.description}>{description}</p>}
          </div>
        )}
        <IconButton icon={IconCloseOutlineRegular} label={closeLabel} size="xs" onClick={request} />
      </header>
      {steps !== undefined && (
        <ol className={css.steps} aria-label={steps.label}>
          {steps.labels.map((label, index) => (
            <li
              key={label}
              data-state={index < steps.current ? 'done' : index === steps.current ? 'current' : undefined}
              aria-current={index === steps.current ? 'step' : undefined}
            >
              <span className={css.stepNumber}>{index < steps.current ? '✓' : index + 1}</span>{label}
            </li>
          ))}
        </ol>
      )}
      {tabs !== undefined && tabs.items.length > 0 && (
        <div className={css.tabs}>
          <Tabs
            ariaLabel={tabs.label}
            value={tabs.value}
            onChange={tabs.onChange}
            tabs={tabs.items}
          />
        </div>
      )}
      <DialogBody edge={edge} bodyId={`${id}-body`}>{children}</DialogBody>
      {footer != null && <footer className={css.footer} data-dialog-part="footer" data-edge={edges.bottom ? true : undefined}>{footer}</footer>}
      {dragging && dropLabel !== undefined && <div className={css.drop} aria-hidden="true">{dropLabel}</div>}
    </div>
  )
  const asked = question === undefined ? undefined : <DiscardQuestion {...question} />
  const dialogClass = clsx(css.dialog, soft === true && css.soft, asking && css.asking, className)
  if (inline === true) {
    return (
      <div className={dialogClass} role="dialog" aria-label={question?.labels.title ?? title} data-static style={style} {...drop}>
        {content}
        {asked}
      </div>
    )
  }
  return (
    <Modal
      open
      headless
      title={question?.labels.title ?? title}
      onClose={request}
      className={dialogClass}
      maskClassName={soft === true ? css.softScrim : undefined}
      style={style}
      onKeyDownCapture={onKeyDownCapture}
    >
      <div className={css.card} {...drop}>{content}{asked}</div>
    </Modal>
  )
}

/**
 * Confirmation dialog, 440 wide: a question as the title and one or two lines of consequence as children
 * (include bindings and "used by N"). It is the only place a solid danger button appears; focus starts on Cancel.
 * @param props.title - the question.
 * @param props.children - consequence text.
 * @param props.confirmLabel - localized confirm label.
 * @param props.cancelLabel - localized cancel label.
 * @param props.closeLabel - localized accessible name of the close button.
 * @param props.danger - solid danger confirm button when true (default); otherwise primary.
 * @param props.onConfirm - confirm command, also bound to Cmd/Ctrl+Enter.
 * @param props.onClose - cancel, Escape, scrim or close button.
 * @param props.static - render inline.
 * @param props.soft - see {@link DialogProps}.
 * @returns the confirmation dialog.
 */
export function ConfirmDialog({
  title, children, confirmLabel, cancelLabel, closeLabel, danger = true, onConfirm, onClose, static: inline, soft,
}: {
  title: string
  children?: ReactNode
  confirmLabel: string
  cancelLabel: string
  closeLabel: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
  static?: boolean
  soft?: boolean
}) {
  return (
    <Dialog
      title={title}
      size="sm"
      soft={soft}
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      onSubmit={onConfirm}
      className={css.confirm}
      footer={(
        <>
          <LabButton variant="ghost" onClick={onClose} data-autofocus>{cancelLabel}</LabButton>
          <LabButton variant={danger ? 'danger-solid' : 'primary'} onClick={onConfirm}>{confirmLabel}</LabButton>
        </>
      )}
    >
      {children != null && <div className={css.consequence}>{children}</div>}
    </Dialog>
  )
}
