/**
 * QuestionComposer (P30): the agent asks the human. Options, "Something else", a pager for several questions,
 * Skip and Continue. Takes over the composer; resolved questions collapse to {@link QuestionReplyView}.
 * Lands in `ui-user-questions`.
 */
import { useEffect, useState } from 'react'
import { Button, IconChat, IconChevronLeft, IconChevronRight, IconClose } from '../../ds/index.ts'
import { Tile } from '../ui-conversation/Tile.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import type { Question } from '../../store/domains/conversation.ts'
import css from './questions.module.css'

export function QuestionComposer({ q, onSubmit, onSkip }: { q: Question; onSubmit: (answers: (string | null)[]) => void; onSkip: () => void }) {
  const t = useT(); const lang = useLang()
  const [page, setPage] = useState(0)
  const [answers, setAnswers] = useState<(string | null)[]>(q.answers)
  const [other, setOther] = useState<string[]>(q.questions.map(() => ''))
  const cur = q.questions[page]
  const last = page === q.questions.length - 1
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || e.isComposing || !cur) return
      if (e.key === 'Enter' && !(el instanceof HTMLButtonElement) && answers[page]) { e.preventDefault(); if (last) onSubmit(answers); else setPage(page + 1); return }
      const n = Number(e.key)
      if (n >= 1 && n <= cur.options.length) setAnswers((a) => a.map((v, i) => (i === page ? loc(cur.options[n - 1]?.label, lang) : v)))
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [cur, page, lang, answers, last, onSubmit])
  if (!cur) return null
  const ans = answers[page] ?? null
  const choose = (v: string): void => { setAnswers((a) => a.map((x, i) => (i === page ? v : x))) }
  const answered = ans != null && ans !== ''
  const go = (): void => { if (last) onSubmit(answers); else setPage(page + 1) }
  return (
    <div className={css.card} role="group" aria-labelledby="q-title">
      <div className={css.head}>
        <Tile hue="violet" size={40}><IconChat size={20} /></Tile>
        <div className={css.headText}><p className={css.eyebrow}>{t('conv.question.eyebrow')}</p><h3 className={css.title} id="q-title">{loc(cur.title, lang)}</h3></div>
        <Button iconOnly variant="ghost" size="sm" aria-label={t('conv.question.skip')} icon={<IconClose size={14} />} onClick={onSkip} />
      </div>
      <ul className={css.opts} role="radiogroup" aria-labelledby="q-title">
        {cur.options.map((o, i) => { const label = loc(o.label, lang); return (
          <li key={i}><button type="button" role="radio" aria-checked={ans === label} className={css.opt} onClick={() => { choose(label) }}>
            <span className={css.num}>{i + 1}</span><span className={css.optText}>{label}{o.desc && <small>{loc(o.desc, lang)}</small>}</span></button></li>) })}
        {cur.free && <li className={css.other}><span className={css.num}>…</span>
          <input aria-label={t('conv.question.other')} placeholder={t('conv.question.other')} value={other[page] ?? ''} onChange={(e) => { const v = e.target.value; setOther((o) => o.map((x, i) => (i === page ? v : x))); choose(v) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && answered) { e.preventDefault(); go() } }} /></li>}
      </ul>
      <div className={css.foot}>
        <span className={css.pager}>
          <Button iconOnly variant="ghost" size="sm" aria-label={t('conv.question.prev')} icon={<IconChevronLeft size={14} />} disabled={page === 0} onClick={() => { setPage(page - 1) }} />
          {page + 1} / {q.questions.length}
          <Button iconOnly variant="ghost" size="sm" aria-label={t('conv.question.next')} icon={<IconChevronRight size={14} />} disabled={last || !answered} onClick={() => { setPage(page + 1) }} />
        </span>
        <span className={css.spacer} />
        <Button variant="ghost" size="lg" onClick={onSkip}>{t('conv.question.skip')}</Button>
        <Button variant="accent" size="lg" disabled={!answered} onClick={go}>{last ? t('conv.question.submit') : t('conv.question.continue')}</Button>
      </div>
    </div>
  )
}

/** Resolved question: the answers as one compact block in the transcript. */
export function QuestionReplyView({ q }: { q: Question }) {
  const t = useT(); const lang = useLang()
  return (
    <div className={css.line} role="status">
      <div>
        <b>{q.state === 'skipped' ? t('conv.question.skipped') : t('conv.question.answered')}</b>
        {q.state === 'answered' && <ul>{q.questions.map((qq, i) => <li key={i}>{loc(qq.title, lang)} <b>{q.answers[i] ?? '—'}</b></li>)}</ul>}
      </div>
    </div>
  )
}
