/** Objective card: radial progress, confidence chip, Owner + Participants avatars, key results with current/target, trend sparkline and check-in. */
import type { ReactNode } from 'react'
import { Avatar, AvatarStack, Button, Card, IconCheck, StatusChip, Tooltip } from '../../ds/index.ts'
import { ProgressBar, RadialProgress, Sparkline } from '../../ds/charts/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import type { KeyResult, Objective } from '../../store/index.ts'
import './i18n.ts'
import css from './GoalCard.module.css'

export const krProgress = (k: KeyResult): number => { const span = k.target - k.start; return span === 0 ? 100 : Math.max(0, Math.min(100, Math.round(((k.current - k.start) / span) * 100))) }
export const objectiveProgress = (o: Objective): number => o.krs.length === 0 ? 0 : Math.round(o.krs.reduce((n, k) => n + krProgress(k), 0) / o.krs.length)
export const CONF_CHIP = { 'on-track': 'done', 'at-risk': 'needs-you', 'off-track': 'failed' } as const
export const CONF_KEY = { 'on-track': 'common.health_on_track', 'at-risk': 'common.health_at_risk', 'off-track': 'common.health_off_track' } as const
export const CONF_COLOR = { 'on-track': 'emerald', 'at-risk': 'amber', 'off-track': 'rose' } as const

export function krSeries(k: KeyResult): number[] {
  const pts = [k.start, ...[...k.checkIns].sort((a, b) => a.at - b.at).map((c) => c.value), k.current]
  if (pts.length >= 4) return pts
  const n = 8
  return Array.from({ length: n }, (_, i) => { const x = i / (n - 1); return k.start + (k.current - k.start) * (1 - (1 - x) ** 2) })
}

export const daysLeft = (end: string): number => Math.ceil((new Date(end + 'T23:59:59').getTime() - Date.now()) / 864e5)

export function GoalCard({
  objective: o,
  owner,
  participants = [],
  onCheckIn,
  canCheckIn = true,
  checkInReason,
  menu,
  onOpen,
}: {
  objective: Objective
  owner: { kind: 'human' | 'agent'; name: string } | undefined
  participants?: readonly { kind: 'human' | 'agent'; name: string }[] | undefined
  onCheckIn: (kr: KeyResult) => void
  canCheckIn?: boolean
  checkInReason?: string
  menu?: ReactNode
  onOpen: () => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const p = objectiveProgress(o)
  const left = daysLeft(o.end)
  const color = CONF_COLOR[o.confidence]
  return (
    <Card as="article" aria-label={loc(o.title, lang)} className={css.card} padded={false}>
      <header className={css.head}>
        <RadialProgress value={p} size={68} thickness={7} from={color} to={color} ariaLabel={t('goalCard.progress')} />
        <div className={css.titles}>
          <button type="button" className={css.title} onClick={onOpen}>{loc(o.title, lang)}</button>
          <div className={css.meta} style={{ flexWrap: 'wrap', rowGap: 4 }}>
            {owner && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ color: 'var(--dsx-text-3)', fontSize: 11.5 }}>{zh ? '负责人' : 'Owner'}:</span>
                <Avatar kind={owner.kind} name={owner.name} size={20} />
                <span>{owner.name}</span>
              </span>
            )}
            {participants.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ color: 'var(--dsx-text-3)', fontSize: 11.5 }}>{zh ? '参与者' : 'Contributors'}:</span>
                  <AvatarStack people={participants} size={20} max={5} />
                  <span>{participants.length}</span>
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{f.date(o.start, 'monthDay')} – {f.date(o.end, 'monthDay')}</span>
            <span aria-hidden="true">·</span>
            <span className={css.left} data-late={left < 0 || undefined}>{left < 0 ? t('goalCard.ended') : t('goalCard.days', { n: left })}</span>
          </div>
        </div>
        <StatusChip status={CONF_CHIP[o.confidence]} label={t(CONF_KEY[o.confidence])} />
        {menu}
      </header>
      {o.krs.length === 0 ? <p className={css.empty}>{t('goalCard.noKr')}</p> : (
        <ul className={css.krs}>
          {o.krs.map((k) => {
            const kp = krProgress(k)
            return (
              <li key={k.id}>
                <div className={css.krTop}>
                  <span className={css.krTitle}>{loc(k.title, lang)}</span>
                  <span className={css.krNums}>
                    {k.start !== 0 && <span>{f.num(k.start)} → </span>}
                    <b>{f.num(k.current)}{k.unit}</b>
                    <span>/ {f.num(k.target)}{k.unit}</span>
                  </span>
                </div>
                <div className={css.krBottom}>
                  <span className={css.bar}><ProgressBar value={kp} color={kp >= 100 ? 'emerald' : color} to={kp >= 100 ? 'teal' : undefined} size="sm" ariaLabel={loc(k.title, lang)} /></span>
                  <b className={css.pct}>{kp}%</b>
                  <span className={css.spark}><Sparkline data={krSeries(k)} width={72} height={26} color={kp >= 100 ? 'emerald' : color} labels={krSeries(k).map((_, i) => String(i + 1))} format={(v) => `${f.num(v)}${k.unit}`} ariaLabel={t('goalCard.trend', { name: loc(k.title, lang) })} /></span>
                  {k.kind === 'manual' ? (
                    canCheckIn ? <Button size="sm" variant="ghost" icon={<IconCheck size={14} />} onClick={() => { onCheckIn(k) }}>{t('goalCard.checkIn')}</Button>
                      : <Tooltip label={checkInReason ?? ''}><span><Button size="sm" variant="ghost" disabled>{t('goalCard.checkIn')}</Button></span></Tooltip>
                  ) : <span className={css.metric}>{t('goalCard.metric')}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
