/**
 * SpecReviewPanel: the plan review for a structured draft (hire charter, charter edit). Same takeover as `PlanReviewPanel`:
 * rows of label / value (or the current and proposed charter text), "Edit details", request changes and one approve action.
 * {@link SpecRecord} is the resolved record in the transcript. Lands in `ui-user-questions` (card in `ui-plan`).
 */
import { useState } from 'react'
import { Button, Field, IconCheck, Sheet, TextInput } from '../../ds/index.ts'
import { Tile } from '../ui-conversation/Tile.tsx'
import { IconChecklist } from '../ui-conversation/icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import type { HireDraft, Spec } from '../../store/domains/conversation.ts'
import '../../screens/conversation/i18nV5.ts'
import css from './questions.module.css'

/** Compact in-place sheet to edit a Creator session agent draft (`HireDraft`) without legacy Workforce pages. */
export function HireDraftSheet({
  open,
  initial,
  onClose,
  onSave,
}: {
  open: boolean
  initial: HireDraft
  onClose: () => void
  onSave: (draft: HireDraft) => void
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const [roleName, setRoleName] = useState(() => loc(initial.roleName, lang))
  const [systemPrompt, setSystemPrompt] = useState(() => loc(initial.systemPrompt ?? initial.purpose, lang))
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={zh ? '调整智能体草案' : 'Edit agent draft'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
          <Button
            variant="accent"
            onClick={() => {
              onSave({
                ...initial,
                roleName: { en: roleName, zh: roleName },
                systemPrompt: { en: systemPrompt, zh: systemPrompt },
              })
            }}
          >
            {zh ? '保存' : 'Save'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label={zh ? '名称 / 岗位' : 'Name / Role'}>
          <TextInput value={roleName} onChange={(e) => { setRoleName(e.target.value) }} />
        </Field>
        <Field label={zh ? '系统提示词' : 'System prompt'}>
          <textarea
            className={css.note}
            rows={5}
            value={systemPrompt}
            onChange={(e) => { setSystemPrompt(e.target.value) }}
          />
        </Field>
      </div>
    </Sheet>
  )
}

function Rows({ spec }: { spec: Spec }) {
  const lang = useLang(); const t = useT()
  return (
    <>
      <dl className={css.props}>{spec.rows.map((r, i) => <div key={i}><dt>{loc(r.label, lang)}</dt><dd>{loc(r.value, lang)}</dd></div>)}</dl>
      {spec.before && spec.after && (
        <div className={css.diff}>
          <p className={css.diffOld}><span>{t('conv.spec.before')}</span>{loc(spec.before, lang)}</p>
          <p className={css.diffNew}><span>{t('conv.spec.after')}</span>{loc(spec.after, lang)}</p>
        </div>
      )}
    </>
  )
}

export function SpecReviewPanel({ spec, onDecide, onEditHire }: { spec: Spec; onDecide: (ok: boolean, edited?: Partial<Spec>) => void; onEditHire?: () => void }) {
  const t = useT(); const lang = useLang()
  const [mode, setMode] = useState<'view' | 'charter' | 'reject'>('view')
  const [text, setText] = useState(loc(spec.after, lang))
  const [note, setNote] = useState('')
  return (
    <div className={css.card} role="group" aria-labelledby="sp-title">
      <div className={css.head}><Tile hue="violet" size={40}><IconChecklist size={20} /></Tile><div className={css.headText}><p className={css.eyebrow}>{loc(spec.eyebrow, lang)}</p><h3 className={css.title} id="sp-title">{loc(spec.title, lang)}</h3></div></div>
      {mode === 'charter'
        ? <textarea className={css.note} autoFocus aria-label={t('conv.spec.after')} value={text} onChange={(e) => { setText(e.target.value) }} />
        : <Rows spec={spec} />}
      {mode === 'reject' && <textarea className={css.note} autoFocus aria-label={t('conv.plan.noteLabel')} placeholder={t('conv.plan.notePlaceholder')} value={note} onChange={(e) => { setNote(e.target.value) }} />}
      <div className={css.foot}>
        <span className={css.spacer} />
        {mode === 'charter' ? <><Button variant="ghost" onClick={() => { setMode('view') }}>{t('conv.cancel')}</Button><Button variant="accent" size="lg" onClick={() => { onDecide(true, { after: text }) }}>{t('conv.spec.saveApprove')}</Button></>
          : mode === 'reject' ? <><Button variant="ghost" onClick={() => { setMode('view') }}>{t('conv.cancel')}</Button><Button variant="danger" size="lg" onClick={() => { onDecide(false, note.trim() ? { note: note.trim() } : undefined) }}>{t('conv.plan.sendBack')}</Button></>
          : <>
            {spec.edit && <Button variant="ghost" onClick={() => { if (spec.edit === 'hire') onEditHire?.(); else setMode('charter') }}>{t('conv.spec.edit')}</Button>}
            <Button variant="ghost" onClick={() => { setMode('reject') }}>{t('conv.plan.reject')}</Button>
            <Button variant="accent" size="lg" icon={<IconCheck size={14} />} onClick={() => { onDecide(true) }}>{t('conv.spec.approve')}</Button>
          </>}
      </div>
    </div>
  )
}

/** Resolved or waiting spec in the transcript: title, state and the rows as a flat two-column list. */
export function SpecRecord({ spec }: { spec: Spec }) {
  const t = useT(); const lang = useLang()
  if (spec.state === 'pending') return <div className={css.line} role="status">{t('conv.spec.waiting')}</div>
  return (
    <div className={css.record}>
      <p className={css.recordHead}><b>{loc(spec.title, lang)}</b><span data-state={spec.state}>{t('conv.spec.state.' + spec.state)}</span></p>
      <Rows spec={spec} />
      {spec.note && <p className={css.line}>{t('conv.plan.note')}: {spec.note}</p>}
    </div>
  )
}
