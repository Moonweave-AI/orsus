/** The "discard unsaved changes?" question a dirty dialog shows in place of its content. */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button } from './Button.tsx'
import { isHtmlElement, useOverlayDocument } from './overlay-document.ts'
import css from './Dialog.module.css'

/** Localized copy of the discard question shown when a dirty dialog is asked to close. */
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

/** Props of {@link DiscardQuestion}, produced by {@link useDiscardQuestion}. */
export interface DiscardQuestionProps {
  labels: DiscardLabels
  /** Return to the dialog with its edits. */
  onKeep: () => void
  /** Drop the edits and close the dialog. */
  onDiscard: () => void
}

/** Close handling of a dialog that may hold unsaved edits. */
export interface DiscardState {
  /** Whether the question replaces the dialog content. */
  asking: boolean
  /** Close command: closes a clean dialog, asks for a dirty one, and leaves the question when it is open. */
  request: () => void
  /** Props of the question while it is open. */
  question: DiscardQuestionProps | undefined
}

/**
 * Route a dialog's close command through the discard question while it holds unsaved edits. Focus returns to the
 * control that held it when the person keeps editing.
 * @param labels - question copy, or undefined while the dialog is clean.
 * @param onClose - closes the dialog.
 * @returns the question state and the close command.
 */
export function useDiscardQuestion(labels: DiscardLabels | undefined, onClose: () => void): DiscardState {
  const [open, setOpen] = useState(false)
  const asking = open && labels !== undefined
  const owner = useOverlayDocument() ?? document
  const held = useRef<Element | null>(null)
  const request = useCallback(() => {
    if (asking) setOpen(false)
    else if (labels === undefined) onClose()
    else {
      held.current = owner.activeElement
      setOpen(true)
    }
  }, [asking, labels, onClose, owner])
  const clean = labels === undefined
  useLayoutEffect(() => {
    if (clean) setOpen(false)
  }, [clean])
  // The content is hidden while the question is open, so focus returns only after it shows again.
  useLayoutEffect(() => {
    const target = held.current
    if (asking || target === null) return
    held.current = null
    if (isHtmlElement(target) && target.isConnected) target.focus({ preventScroll: true })
  }, [asking])
  return {
    asking,
    request,
    question: asking
      ? { labels, onKeep: () => { setOpen(false) }, onDiscard: () => { setOpen(false); onClose() } }
      : undefined,
  }
}

/**
 * Render the question as the dialog's header, body and footer; focus starts on the control that keeps the edits.
 * @param props - see {@link DiscardQuestionProps}.
 * @returns the three dialog parts.
 */
export function DiscardQuestion({ labels, onKeep, onDiscard }: DiscardQuestionProps) {
  const keep = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { keep.current?.focus() }, [])
  return (
    <>
      <header className={css.header}><h2 className={css.title}>{labels.title}</h2></header>
      <div className={css.question}>{labels.body}</div>
      <footer className={css.footer}>
        <Button ref={keep} variant="ghost" onClick={onKeep}>{labels.cancel}</Button>
        <Button variant="danger-solid" onClick={onDiscard}>{labels.confirm}</Button>
      </footer>
    </>
  )
}
