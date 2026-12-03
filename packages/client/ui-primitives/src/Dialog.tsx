// Dialog: the one modal form dialog (header, scrolling body, footer) built on Modal, so nesting,
// focus return and Escape ownership stay shared with every other overlay. ConfirmDialog is the
// consequence prompt that Dialog itself opens when closing with unsaved edits.

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { Button as LabButton } from './lab/Button.tsx'
import { Tabs as LabTabs } from './lab/Tabs.tsx'
import { Modal } from './Modal.tsx'
import css from './Dialog.module.css'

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

/** Localized copy of the discard prompt shown when a dirty dialog is asked to close. */
export interface DiscardLabels {
  /** Question, such as "Discard unsaved changes?". */
  title: string
  /** One line of consequence. */
  body: string
  /** Destructive confirm label. */
  confirm: string
  /** Label that keeps the dialog open. */
  cancel: string
}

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
  /** Called on Cmd/Ctrl+Enter. */
  onSubmit?: () => void
  /** Dropped files anywhere on the dialog; shows `dropLabel` while dragging. */
  onFiles?: (files: File[]) => void
  /** Localized hint shown over the dialog while files are dragged; required with `onFiles`. */
  dropLabel?: string
  /** Extra class on the dialog element. */
  className?: string | undefined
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
    target?.setAttribute('data-modal-autofocus', '')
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
  return <div ref={body} id={bodyId} className={css.body} data-dialog-part="body">{children}</div>
}

/**
 * The one modal form dialog: a raised card whose body scrolls between a fixed header and footer, with a
 * hairline on each only while content is hidden behind it. Escape, the scrim and the close button close
 * a clean dialog and ask to discard a dirty one; Cmd/Ctrl+Enter calls `onSubmit`; Tab is trapped and
 * focus returns on close. Initial focus goes to `[data-autofocus]`, else the first body field, else the
 * first body button. Below 520px, setting rows stack labels above controls.
 * @param props - see {@link DialogProps}.
 * @returns the portaled dialog, or the bare card when `static`.
 */
export function Dialog(props: DialogProps) {
  const {
    title, description, children, footer, onClose, closeLabel, static: inline, steps, head, tabs,
    dirty, discard, onSubmit, onFiles, dropLabel, className,
  } = props
  const id = useId()
  const [edges, setEdges] = useState({ top: false, bottom: false })
  const [asking, setAsking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const edge = useCallback((top: boolean, bottom: boolean) => {
    setEdges(previous => previous.top === top && previous.bottom === bottom ? previous : { top, bottom })
  }, [])
  const request = useCallback(() => {
    if (dirty === true) setAsking(true)
    else onClose()
  }, [dirty, onClose])
  const style = { '--dialog-width': `${pixelWidth(props)}px` } as CSSProperties
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (asking || onSubmit === undefined) return
    if ((event.target as Element | null)?.closest('[data-popover-portal], [role="listbox"], [role="menu"]') !== null) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      onSubmit()
    }
  }
  const drop = onFiles === undefined ? {} : {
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
    <>
      <header className={css.header} data-dialog-part="header" data-edge={edges.top ? true : undefined}>
        {head ?? (
          <div className={css.heading}>
            <h2 className={css.title}>{title}</h2>
            {description !== undefined && <p className={css.description}>{description}</p>}
          </div>
        )}
        <button type="button" className={css.close} aria-label={closeLabel} onClick={request}>
          <IconCloseOutlineRegular size={14} />
        </button>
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
          <LabTabs
            aria-label={tabs.label}
            value={tabs.value}
            onChange={tabs.onChange}
            items={tabs.items}
          />
        </div>
      )}
      <DialogBody edge={edge} bodyId={`${id}-body`}>{children}</DialogBody>
      {footer != null && <footer className={css.footer} data-dialog-part="footer" data-edge={edges.bottom ? true : undefined}>{footer}</footer>}
      {dragging && dropLabel !== undefined && <div className={css.drop} aria-hidden="true">{dropLabel}</div>}
      {asking && discard !== undefined && (
        <DiscardConfirmDialog
          discard={discard}
          closeLabel={closeLabel}
          onCancel={() => { setAsking(false) }}
          onConfirm={() => { setAsking(false); onClose() }}
        />
      )}
    </>
  )
  if (inline === true) {
    return (
      <div className={clsx(css.dialog, className)} role="dialog" aria-label={title} data-static style={style} {...drop}>
        {content}
      </div>
    )
  }
  return (
    <Modal
      open
      headless
      title={title}
      onClose={request}
      className={clsx(css.dialog, className)}
      style={style}
      onKeyDownCapture={onKeyDownCapture}
    >
      <div className={css.card} {...drop}>{content}</div>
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
 * @returns the confirmation dialog.
 */
export function ConfirmDialog({
  title, children, confirmLabel, cancelLabel, closeLabel, danger = true, onConfirm, onClose, static: inline,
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
}) {
  return (
    <Dialog
      title={title}
      size="sm"
      static={inline ?? false}
      closeLabel={closeLabel}
      onClose={onClose}
      onSubmit={onConfirm}
      className={css.confirm}
      footer={(
        <>
          <LabButton v="ghost" onClick={onClose} data-autofocus>{cancelLabel}</LabButton>
          <LabButton v={danger ? 'danger-solid' : 'primary'} onClick={onConfirm}>{confirmLabel}</LabButton>
        </>
      )}
    >
      {children != null && <div className={css.consequence}>{children}</div>}
    </Dialog>
  )
}

/**
 * Render the discard-changes confirmation dialog when a dirty dialog close is intercepted.
 * @param props - Confirmation copy, close label, and dismiss/confirm callbacks.
 * @returns The confirmation modal element.
 */
export function DiscardConfirmDialog({
  discard,
  closeLabel,
  onCancel,
  onConfirm,
}: {
  discard: DiscardLabels
  closeLabel: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <ConfirmDialog
      title={discard.title}
      confirmLabel={discard.confirm}
      cancelLabel={discard.cancel}
      closeLabel={closeLabel}
      onClose={onCancel}
      onConfirm={onConfirm}
    >
      {discard.body}
    </ConfirmDialog>
  )
}
