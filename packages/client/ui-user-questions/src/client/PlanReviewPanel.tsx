import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  Button, extractMarkdownPlainText, IconCheckOutlineRegular, IconChecklistOutlineRegular,
  IconCloseOutlineRegular, MarkdownText,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { PendingQuestion, PlanReview, QuestionComposerProps } from './contract/slots.ts'
import css from './PlanReviewPanel.module.css'

/** The panel's own props: the question domain face, the narrowed review, and the locale seat. */
export type PlanReviewPanelProps =
  { pending: PendingQuestion; review: PlanReview } & Pick<QuestionComposerProps, 't' | 'renderSlot'>

/**
 * Optional-prop spread for a decision button's tooltip: `title` is optional on
 * the DOM props, and exactOptionalPropertyTypes rejects an explicit undefined.
 *
 * @param description - the asker's option description, when it carries one.
 * @returns The `title` prop to spread, or nothing.
 */
function tooltip(description: string | undefined): { title?: string } {
  return description === undefined ? {} : { title: description }
}

/**
 * Review the submitted Markdown and send approval or revision feedback.
 *
 * @param props - the question domain face, the narrowed plan review, and `t`.
 * @returns The plan-review takeover for this request.
 */
export function PlanReviewPanel({ pending, review, t, renderSlot }: PlanReviewPanelProps) {
  const titleId = useId()
  const restoreFocus = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const requestChanges = useCallback((button: HTMLButtonElement | null): void => {
    if (button === null || !restoreFocus.current) return
    restoreFocus.current = false
    button.focus()
  }, [])
  const settle = (send: () => Promise<void>, remote = false): void => {
    setBusy(true)
    setError(null)
    void send()
      .then(() => {
        if (!remote) return
        setBusy(false)
        void pending.dismiss().catch(() => { setError(t('status.sent')) })
      })
      .catch((cause: unknown) => {
        setBusy(false)
        setError(cause instanceof Error ? cause.message : String(cause))
      })
  }
  const approve = (): void => {
    settle(() => pending.answer({ answers: [{ id: review.id, selected: [review.approve.label] }] }),
      pending.snapshot().channel === 'rpc')
  }
  const revise = (): void => {
    const custom = note.trim()
    if (custom === '') {
      settle(() => pending.dismiss())
      return
    }
    settle(() => pending.answer({ answers: [{ id: review.id, selected: [], custom }] }),
      pending.snapshot().channel === 'rpc')
  }
  const cancelFeedback = (): void => {
    restoreFocus.current = true
    setEditing(false)
  }
  const noteKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- Safari reports an IME-composing keydown only through keyCode 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || busy) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      cancelFeedback()
    }
  }
  const { title, markdown } = useMemo(() => {
    const document = review.plan.trim()
    const title = extractMarkdownPlainText(document, { mode: 'first-line' })
    const body = document.replace(/^#{1,6}[\t ]+[^\r\n]*(?:\r?\n|$)/, '').trim()
    const singleParagraph = !body.includes('\n') && body === document
      && extractMarkdownPlainText(body, { mode: 'first-paragraph' }) === title
    return { title, markdown: singleParagraph ? '' : body }
  }, [review.plan])
  const labels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') } },
    footnotes: t('markdown.footnotes'),
  }), [t])

  return (
    <div className={css.frame} data-plan-review-key={pending.key}>
      <section className={css.card} aria-label={review.question} aria-busy={busy}>
        <header className={css.header}>
          <span className={css.tile} aria-hidden="true"><IconChecklistOutlineRegular size={20} /></span>
          <div className={css.heading}>
            <p className={css.eyebrow}>{t('plan.header')}</p>
            <h3 className={css.title} id={titleId}>{title}</h3>
          </div>
          <div className={css.previewActions}>
            {renderSlot('conversation.plan-review.actions', { review, requestKey: pending.key })}
          </div>
        </header>
        {markdown !== '' && <div className={css.document} data-plan-review-scroll="" role="group"
          aria-labelledby={titleId} tabIndex={0}><MarkdownText text={markdown} labels={labels} /></div>}
        {editing && <textarea autoFocus rows={2} className={css.note} value={note} disabled={busy}
          aria-label={t('plan.note')} placeholder={t('plan.notePlaceholder')}
          onChange={(event) => { setNote(event.target.value) }} onKeyDown={noteKeyDown} />}
        <div className={css.footer}>
          <div className={css.feedback} role="status">{error}</div>
          <div className={css.actions}>
            {editing
              ? <>
                <Button variant="ghost" disabled={busy} onClick={cancelFeedback}>{t('plan.cancelFeedback')}</Button>
                <Button variant="accent" disabled={busy} onClick={revise}>{t('plan.sendFeedback')}</Button>
              </>
              : <>
                <Button ref={requestChanges} variant="outline" icon={<IconCloseOutlineRegular size={14} />}
                  disabled={busy} onClick={() => { setEditing(true) }}>{t('plan.discuss')}</Button>
                <Button variant="accent" icon={<IconCheckOutlineRegular size={14} />} {...tooltip(review.approve.description)}
                  disabled={busy} onClick={approve}>{t('plan.approve')}</Button>
              </>}
          </div>
        </div>
      </section>
    </div>
  )
}
