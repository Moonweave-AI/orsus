/**
 * Session goal bar (F4): sits above the composer. Shows the goal, state, turns used against the budget and
 * pause / resume / complete / clear. Lands in `ui-goal`; state comes from the `goals.*` Remote.
 */
import { useState } from 'react'
import { Button, IconCheck, IconClose, IconMore, IconPause, IconPlay, IconTarget, Menu, ProgressBar, StatusChip, TextInput, cx } from '../../ds/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import './i18n.ts'
import css from './GoalBar.module.css'

export interface SessionGoal { text: string | { en: string; zh: string }; status: 'active' | 'paused' | 'complete'; turns: number; budget: number }

export function GoalBar({ goal, onSet, onPause, onResume, onComplete, onClear }: {
  goal: SessionGoal | null
  onSet: (text: string) => void
  onPause: () => void
  onResume: () => void
  onComplete: () => void
  onClear: () => void
}) {
  const t = useT(); const lang = useLang()
  const [draft, setDraft] = useState('')
  const [menu, setMenu] = useState(false)
  if (goal === null) {
    return (
      <form className={css.bar} data-state="none" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { onSet(draft.trim()); setDraft('') } }}>
        <IconTarget size={16} className={css.icon} />
        <TextInput block aria-label={t('goalBar.set')} value={draft} placeholder={t('goalBar.placeholder')} onChange={(e) => { setDraft(e.target.value) }} />
        <Button type="submit" size="sm" variant="ghost" disabled={!draft.trim()}>{t('goalBar.setBtn')}</Button>
      </form>
    )
  }
  const pct = Math.min(100, Math.round((goal.turns / goal.budget) * 100))
  return (
    <div className={css.bar} data-state={goal.status} role="group" aria-label={t('goalBar.label')}>
      <IconTarget size={16} className={css.icon} />
      <div className={css.main}>
        <span className={cx(css.text, goal.status === 'complete' && css.done)} title={loc(goal.text, lang)}>{loc(goal.text, lang)}</span>
        <span className={css.meta}>
          <StatusChip status={goal.status === 'active' ? 'running' : goal.status === 'paused' ? 'paused' : 'done'} label={t('goalBar.status.' + goal.status)} />
          <span className={css.turns}>{t('goalBar.turns', { n: goal.turns, total: goal.budget })}</span>
          <span className={css.prog}><ProgressBar value={pct} tone={goal.status === 'complete' ? 'success' : goal.status === 'paused' ? 'neutral' : 'agent'} label={t('goalBar.label')} /></span>
        </span>
      </div>
      <div className={css.acts}>
        {goal.status === 'active' && <Button size="sm" variant="ghost" icon={<IconPause size={14} />} onClick={onPause}>{t('goalBar.pause')}</Button>}
        {goal.status === 'paused' && <Button size="sm" variant="ghost" icon={<IconPlay size={14} />} onClick={onResume}>{t('goalBar.resume')}</Button>}
        <Menu open={menu} onClose={() => { setMenu(false) }} align="end" side="top"
          anchor={<Button size="sm" variant="ghost" iconOnly icon={<IconMore size={14} />} aria-label={t('goalBar.more')} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu((o) => !o) }} />}
          items={[...(goal.status !== 'complete' ? [{ id: 'complete', label: t('goalBar.complete'), icon: <IconCheck size={14} /> }] : []), { id: 'clear', label: t('goalBar.clear'), icon: <IconClose size={14} />, danger: true }]}
          onSelect={(id) => { setMenu(false); if (id === 'complete') onComplete(); else onClear() }} />
      </div>
    </div>
  )
}
