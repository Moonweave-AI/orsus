/** Objective card (P22): progress ring, confidence chip, key results with current/target and check-in. Lands in `client-ui-goals-dashboards` (Goals). */
import type { ReactNode } from 'react'
import { Avatar, Button, IconCheck, ProgressBar, ProgressRing, StatusChip, Tooltip } from '../../ds/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import type { KeyResult, Objective } from '../../store/index.ts'
import './i18n.ts'
import css from './GoalCard.module.css'

export const krProgress = (k: KeyResult): number => { const span = k.target - k.start; return span === 0 ? 100 : Math.max(0, Math.min(100, Math.round(((k.current - k.start) / span) * 100))) }
export const objectiveProgress = (o: Objective): number => o.krs.length === 0 ? 0 : Math.round(o.krs.reduce((n, k) => n + krProgress(k), 0) / o.krs.length)
export const CONF_CHIP = { 'on-track': 'done', 'at-risk': 'needs-you', 'off-track': 'failed' } as const
export const CONF_KEY = { 'on-track': 'common.health_on_track', 'at-risk': 'common.health_at_risk', 'off-track': 'common.health_off_track' } as const

export function GoalCard({ objective: o, owner, onCheckIn, canCheckIn = true, checkInReason, menu, onOpen }: {
  objective: Objective
  owner: { kind: 'human' | 'agent'; name: string } | undefined
  onCheckIn: (kr: KeyResult) => void
  canCheckIn?: boolean
  checkInReason?: string
  menu?: ReactNode
  onOpen: () => void
}) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const p = objectiveProgress(o)
  return (
    <article className={css.card} aria-label={loc(o.title, lang)}>
      <header className={css.head}>
        <ProgressRing value={p} size={44} stroke={4} tone={o.confidence === 'off-track' ? 'danger' : o.confidence === 'at-risk' ? 'warn' : 'accent'} label={t('goalCard.progress')}><span className={css.ringNum}>{p}</span></ProgressRing>
        <div className={css.titles}>
          <button type="button" className={css.title} onClick={onOpen}>{loc(o.title, lang)}</button>
          <div className={css.meta}>{owner && <Avatar kind={owner.kind} name={owner.name} size={20} />}<span>{owner?.name}</span><span aria-hidden="true">·</span><span>{f.date(o.start, 'monthDay')} – {f.date(o.end, 'monthDay')}</span></div>
        </div>
        <StatusChip status={CONF_CHIP[o.confidence]} label={t(CONF_KEY[o.confidence])} />
        {menu}
      </header>
      {o.krs.length === 0 ? <p className={css.empty}>{t('goalCard.noKr')}</p> : (
        <ul className={css.krs}>
          {o.krs.map((k) => (
            <li key={k.id}>
              <span className={css.krTitle}>{loc(k.title, lang)}</span>
              <span className={css.krNums}><b>{f.num(k.current)}{k.unit}</b><span>/ {f.num(k.target)}{k.unit}</span></span>
              <span className={css.bar}><ProgressBar value={krProgress(k)} tone={krProgress(k) >= 100 ? 'success' : 'accent'} label={loc(k.title, lang)} /></span>
              {k.kind === 'manual' ? (
                canCheckIn ? <Button size="sm" variant="ghost" icon={<IconCheck size={14} />} onClick={() => { onCheckIn(k) }}>{t('goalCard.checkIn')}</Button>
                  : <Tooltip label={checkInReason ?? ''}><span><Button size="sm" variant="ghost" disabled>{t('goalCard.checkIn')}</Button></span></Tooltip>
              ) : <span className={css.metric}>{t('goalCard.metric')}</span>}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}
