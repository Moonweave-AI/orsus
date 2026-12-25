import { useState } from 'react'
import { Button, EntityRichText, QuietField, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity } from './kinds.ts'
import type { InboxQuestionAnswer, InboxTranslate } from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link QuestionForm}. */
export interface QuestionFormProps {
  /** Questions of the item, in the order they were asked. */
  readonly questions: InboxEntity['questions']
  /** An earlier answer is still on its way. */
  readonly busy: boolean
  readonly t: InboxTranslate
  /** Send one answer for every question. */
  readonly onSend: (answers: readonly InboxQuestionAnswer[]) => void
}

interface Draft { readonly selected: readonly string[]; readonly text: string }
const EMPTY: Draft = { selected: [], text: '' }

/**
 * Answer form of an item with several questions or several allowed choices. Each question takes its own answer, and the
 * form is sent once every question has one.
 * @param props - questions, state, and the send callback.
 * @returns the form.
 */
export function QuestionForm({ questions, busy, t, onSend }: QuestionFormProps) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({})
  const draftOf = (id: string): Draft => drafts[id] ?? EMPTY
  const change = (id: string, next: Partial<Draft>): void => { setDrafts(all => ({ ...all, [id]: { ...(all[id] ?? EMPTY), ...next } })) }
  const complete = questions.every(({ id }) => draftOf(id).selected.length > 0 || draftOf(id).text.trim() !== '')
  return (
    <form className={css.questions} onSubmit={(event) => {
      event.preventDefault()
      if (busy || !complete) return
      onSend(questions.map(({ id }) => {
        const { selected, text } = draftOf(id)
        return { id, selected, ...text.trim() === '' ? {} : { text: text.trim() } }
      }))
    }}>
      {questions.map((question) => {
        const { selected, text } = draftOf(question.id)
        return (
          <fieldset key={question.id} className={css.question}>
            <legend className={css.questionTitle}><EntityRichText text={question.question} /></legend>
            {question.detail !== undefined && <p className={css.note}>{question.detail}</p>}
            {question.options.length > 0 && (
              <div className={css.questionOptions}>
                {question.options.map(({ label, description }) => {
                  const on = selected.includes(label)
                  const next = on ? selected.filter(entry => entry !== label) : question.multiSelect ? [...selected, label] : [label]
                  return (
                    <span key={label} title={description}>
                      <kit.Chip on={on} onClick={() => { change(question.id, { selected: next }) }}>{label}</kit.Chip>
                    </span>
                  )
                })}
              </div>
            )}
            <QuietField value={text} onChange={(value) => { change(question.id, { text: value }) }} placeholder={t('writeYourAnswer')}
              label={t('answerTo', { question: question.question })} width="100%" />
          </fieldset>
        )
      })}
      <div className={css.actions}>
        <Button size="sm" variant="primary" type="submit" disabled={busy || !complete}>{t('send')}</Button>
        {!complete && <span className={css.note}>{t('answerEach')}</span>}
      </div>
    </form>
  )
}
