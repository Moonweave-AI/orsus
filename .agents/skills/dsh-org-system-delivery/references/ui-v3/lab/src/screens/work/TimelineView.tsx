/**
 * Task timeline (C7): one bar per task from its creation to its due date, grouped by project, with a today line
 * and optional milestone markers. Window: 2 weeks back to 6 weeks ahead. Bars open the task peek.
 */
import { useMemo } from 'react'
import { EmptyState, cx } from '../../ds/index.ts'
import type { Milestone, Task } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { catVars, effStatus, workHref } from './model.ts'
import { useTaskCard, useTaskCat } from './parts.tsx'
import css from './views.module.css'

const BACK = 14
const SPAN = 56
const dayIndex = (iso: string, origin: Date): number => Math.round((new Date(iso + 'T00:00:00').getTime() - origin.getTime()) / 864e5)

export function TimelineView({ tasks, milestones = [], groupBy = 'project' }: { tasks: Task[]; milestones?: Milestone[]; groupBy?: 'project' | 'none' }) {
  const t = useT()
  const f = useFormat()
  const lang = useLang()
  const card = useTaskCard()
  const catOf = useTaskCat()
  const origin = useMemo(() => { const d = new Date(new Date().toDateString()); d.setDate(d.getDate() - BACK); return d }, [])
  const weeks = Array.from({ length: SPAN / 7 }, (_, i) => { const d = new Date(origin); d.setDate(d.getDate() + i * 7); return d })
  const rows = useMemo(() => {
    const items = tasks.filter((x) => x.status !== 'cancelled').map((x) => {
      const end = x.due ? dayIndex(x.due, origin) : undefined
      const created = dayIndex(new Date(x.createdAt).toISOString().slice(0, 10), origin)
      const start = Math.min(created, end ?? created)
      return { task: x, start, end: Math.max(end ?? start + 2, start + 1) }
    })
    return items.filter((r) => r.end >= 0 && r.start < SPAN).sort((a, b) => a.start - b.start)
  }, [tasks, origin])
  const groups = groupBy === 'project' ? [...new Set(rows.map((r) => card(r.task).project ?? t('work.noProject')))].map((name) => ({ name, rows: rows.filter((r) => (card(r.task).project ?? t('work.noProject')) === name) })) : [{ name: '', rows }]
  const today = BACK
  const track = { '--days': SPAN, '--today': today } as React.CSSProperties
  return (
    <div className={css.tl} role="group" aria-label={t('work.view.timeline')}>
      <div className={css.tlScroll}>
        <div className={css.tlGrid} style={track}>
          <div className={css.tlHead}>
            <div className={css.tlLabelCell} />
            <div className={css.tlWeeks}>{weeks.map((d, i) => <span key={i} className={css.tlWeek}>{f.date(d, 'monthDay')}</span>)}</div>
          </div>
          {milestones.length > 0 && (
            <div className={css.tlRow}>
              <div className={css.tlLabel}>{t('work.milestones')}</div>
              <div className={css.tlTrack}>
                {milestones.map((m) => { const i = dayIndex(m.due, origin); return i >= 0 && i < SPAN ? <span key={m.id} className={css.ms} data-done={m.done || undefined} style={{ '--c1': i + 1 } as React.CSSProperties} title={`${loc(m.title, lang)} · ${f.date(m.due, 'monthDay')}`}><i /><b>{loc(m.title, lang)}</b></span> : null })}
              </div>
            </div>
          )}
          {groups.map((g) => (
            <div key={g.name} role="rowgroup">
              {g.name && <div className={css.tlGroup}>{g.name}</div>}
              {g.rows.map(({ task, start, end }) => {
                const s = effStatus(task)
                return (
                  <div key={task.id} className={css.tlRow}>
                    <div className={css.tlLabel} title={loc(task.title, lang)}><code>{task.key}</code> {loc(task.title, lang)}</div>
                    <div className={css.tlTrack}>
                      <button type="button" className={cx(css.bar)} data-status={s} style={{ ...catVars(catOf(task)), '--c1': Math.max(start, 0) + 1, '--c2': Math.min(end, SPAN) + 2 } as React.CSSProperties}
                        aria-label={`${loc(task.title, lang)}${task.due ? ' · ' + f.date(task.due, 'monthDay') : ''}`} onClick={() => { navigate(workHref(`${ROUTES.work}/task/${task.id}`)) }}><span>{card(task).who?.name ?? ''}</span></button>
                    </div>
                  </div>
                )
              })}
            </div>
          ))}
          <div className={css.tlToday} aria-hidden="true"><span>{t('work.today')}</span></div>
        </div>
      </div>
      {rows.length === 0 && <EmptyState compact illustration="search-none" title={t('work.timeline.empty')} />}
    </div>
  )
}
