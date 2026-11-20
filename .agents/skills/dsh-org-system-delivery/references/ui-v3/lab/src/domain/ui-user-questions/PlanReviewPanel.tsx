/** PlanReviewPanel: plan mode ends with a review card that replaces the composer: approve or reject with a note. Lands in `ui-user-questions` (card in `ui-plan`). */
import { useState } from 'react'
import { Button, IconCheck, IconClose, StatusChip } from '../../ds/index.ts'
import { Tile } from '../ui-conversation/Tile.tsx'
import { IconChecklist } from '../ui-conversation/icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import type { Plan } from '../../store/domains/conversation.ts'
import css from './questions.module.css'

export function PlanReviewPanel({ plan, onDecide }: { plan: Plan; onDecide: (ok: boolean, note?: string) => void }) {
  const t = useT(); const lang = useLang()
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  return (
    <div className={css.card} role="group" aria-labelledby="pl-title">
      <div className={css.head}><Tile hue="violet" size={40}><IconChecklist size={20} /></Tile><div className={css.headText}><p className={css.eyebrow}>{t('conv.plan.review')}</p><h3 className={css.title} id="pl-title">{loc(plan.title, lang)}</h3></div></div>
      <ol className={css.steps}>{plan.steps.map((s, i) => <li key={i}>{loc(s, lang)}</li>)}</ol>
      {rejecting && <textarea className={css.note} autoFocus aria-label={t('conv.plan.noteLabel')} placeholder={t('conv.plan.notePlaceholder')} value={note} onChange={(e) => { setNote(e.target.value) }} />}
      <div className={css.foot}>
        <span className={css.spacer} />
        {rejecting
          ? <><Button variant="ghost" onClick={() => { setRejecting(false) }}>{t('conv.cancel')}</Button><Button variant="danger" size="lg" icon={<IconClose size={14} />} onClick={() => { onDecide(false, note.trim() || undefined) }}>{t('conv.plan.sendBack')}</Button></>
          : <><Button variant="secondary" size="lg" icon={<IconClose size={14} />} onClick={() => { setRejecting(true) }}>{t('conv.plan.reject')}</Button><Button variant="accent" size="lg" icon={<IconCheck size={14} />} onClick={() => { onDecide(true) }}>{t('conv.plan.approve')}</Button></>}
      </div>
    </div>
  )
}

/** Plan in the transcript (also the right-sidebar Plan tab body). */
export function PlanCard({ plan, onOpen }: { plan: Plan; onOpen?: () => void }) {
  const t = useT(); const lang = useLang()
  const status = plan.state === 'approved' ? 'done' : plan.state === 'rejected' ? 'failed' : 'needs-you'
  return (
    <div className={css.planCard}>
      <div className={css.planHead}><strong>{loc(plan.title, lang)}</strong><StatusChip status={status} label={t('conv.plan.state.' + plan.state)} />{onOpen && <Button size="sm" variant="ghost" onClick={onOpen}>{t('conv.plan.open')}</Button>}</div>
      <ol className={css.steps}>{plan.steps.map((s, i) => <li key={i}>{loc(s, lang)}</li>)}</ol>
      {plan.note && <p className={css.line}>{t('conv.plan.note')}: {plan.note}</p>}
    </div>
  )
}
