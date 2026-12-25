/** Tasks timeline layout: scheduled tasks as bars grouped by project, with category hues, milestones, and dependency arrows. */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CalendarOff, ChevronRight } from 'lucide-react'
import { Button, EmptyState, hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { formatDay } from '../model.ts'
import type { Ops } from './ListView.tsx'
import { useFmtDate, useT, useWork, type Project, type Task } from './model.tsx'
import { projectIcon, StatusIcon, Who } from './parts.tsx'
import { projectHueOf } from './project-helpers.ts'
import css from './projects.module.css'

const { cx } = kit
const R0 = -11
const R1 = 46
const ROW = 36
type ScheduledTask = Task & { start: number; due: number }
type RowDef =
  | { key: string; kind: 'project'; y: number; project: Project; pid: string }
  | { key: string; kind: 'task'; y: number; task: ScheduledTask; pid: string; project: Project }

/**
 * Render the Tasks tab timeline view.
 * @param props - visible tasks, task operations, peeked task id, and week/month zoom.
 * @returns the tasks timeline element.
 */
export function TimelineView({
  tasks,
  ops,
  peekId,
  zoom,
  onShowList,
}: {
  readonly tasks: readonly Task[]
  readonly ops: Ops
  readonly peekId: string | null
  readonly zoom: 'week' | 'month'
  readonly onShowList?: (() => void) | undefined
}) {
  const t = useT()
  const fmt = useFmtDate()
  const work = useWork()
  const dayW = zoom === 'week' ? 22 : 10
  const days = R1 - R0 + 1
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const scroller = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<string | null>(null)
  // jsdom has no Element.scrollTo.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  useEffect(() => { scroller.current?.scrollTo?.({ left: 0 }) }, [dayW])

  const scheduled = tasks.filter((x): x is ScheduledTask => x.start !== null && x.due !== null)
  const undated = tasks.length - scheduled.length
  const rows = useMemo(() => {
    const out: RowDef[] = []
    let y = 0
    for (const p of work.projects.filter(item => item.status === 'active')) {
      const own = scheduled.filter(x => x.project === p.id)
      if (own.length === 0) continue
      out.push({ key: `p-${p.id}`, kind: 'project', y, project: p, pid: p.id })
      y += ROW
      if (!closed.has(p.id)) {
        for (const x of own.sort((a, b) => a.start - b.start)) {
          out.push({ key: x.id, kind: 'task', y, task: x, pid: p.id, project: p })
          y += ROW
        }
      }
    }
    return out
  }, [scheduled, closed, work.projects])

  if (rows.length === 0) {
    return (
      <EmptyState
        illustration="calendar"
        title={undated > 1 ? t('p1TasksHaveNoDatesAnd', { p1: undated })
          : undated === 1 ? t('timeline.oneUndated') : scheduled.length > 0 ? t('timeline.noProject') : t('noTasksYet')}
        body={undated === 0 && scheduled.length > 0 ? t('timeline.noProjectDesc') : t('timeline.emptyDesc')}
        action={onShowList === undefined ? undefined : (
          <Button variant="primary" size="md" onClick={onShowList}>{t('timeline.showList')}</Button>
        )}
      />
    )
  }

  const height = rows.length * ROW
  const byId = new Map(rows.flatMap(r => (r.kind === 'task' ? [[r.task.id, r] as const] : [])))
  const x0 = (offset: number): number => (offset - R0) * dayW
  const dayDate = (i: number): Date => new Date((work.today + R0 + i) * 86_400_000)
  const months: { label: string; from: number; n: number }[] = []
  for (let i = 0; i < days; i++) {
    const label = formatDay(work.today + R0 + i, work.locale, { month: 'long', year: 'numeric' })
    const last = months[months.length - 1]
    if (last?.label === label) last.n += 1
    else months.push({ label, from: i, n: 1 })
  }
  const deps: { from: Extract<RowDef, { kind: 'task' }>; to: Extract<RowDef, { kind: 'task' }> }[] = []
  const focusId = hover ?? peekId
  for (const r of rows) {
    if (r.kind !== 'task') continue
    for (const b of r.task.blockedBy ?? []) {
      const from = byId.get(b)
      if (from !== undefined && (focusId === b || focusId === r.task.id)) deps.push({ from, to: r })
    }
  }

  return (
    <div className={css['pj-tl']} ref={scroller}>
      <div className={css['pj-tl-grid']} style={{ width: 320 + days * dayW, '--dw': `${dayW}px` } as CSSProperties}>
        <div className={css['pj-tl-head']}>
          <div className={cx(css['pj-tl-corner'], css['t-caption-m'], css['c3'])}>{t('entity.task')}</div>
          <div className={css['pj-tl-axis']} style={{ width: days * dayW }}>
            <div className={css['pj-tl-months']}>
              {months.map(m => (
                <span key={m.label} style={{ left: m.from * dayW, width: m.n * dayW }}>{m.label}</span>
              ))}
            </div>
            <div className={css['pj-tl-days']}>
              {Array.from({ length: days }, (_, i) => {
                const date = dayDate(i)
                const weekday = date.getUTCDay()
                return (
                  <span
                    key={i}
                    data-today={R0 + i === 0}
                    data-wk={weekday === 0 || weekday === 6}
                    style={{ left: i * dayW, width: dayW }}
                    className={css['tnum']}
                  >
                    {zoom === 'week' || weekday === 1 ? date.getUTCDate() : ''}
                  </span>
                )
              })}
            </div>
          </div>
        </div>
        <div className={css['pj-tl-body']} style={{ height }}>
          <div className={css['pj-tl-labels']}>
            {rows.map((r) => {
              if (r.kind === 'project') {
                const p = r.project
                const hue = projectHueOf(p)
                const own = tasks.filter(x => x.project === p.id)
                const done = own.filter(x => x.status === 'done').length
                const open = !closed.has(p.id)
                return (
                  <button
                    key={r.key}
                    type="button"
                    className={cx(css['pj-tl-label'], css['pj-tl-proj'])}
                    style={{ top: r.y }}
                    aria-expanded={open}
                    onClick={() => {
                      const next = new Set(closed)
                      if (open) next.add(p.id)
                      else next.delete(p.id)
                      setClosed(next)
                    }}
                  >
                    <span className={css['pj-chev']} data-open={open}><ChevronRight size={12} /></span>
                    <span className={css['pj-tl-picon']} style={hueStyle(hue)}>
                      <kit.I icon={projectIcon(p.id)} size={16} />
                    </span>
                    <span className={cx(css['t-ui'], css['c1'], css['trunc'], css['grow'])}>{p.name[0]}</span>
                    <span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{done}/{own.length}</span>
                  </button>
                )
              }
              const x = r.task
              return (
                <button
                  key={r.key}
                  type="button"
                  className={css['pj-tl-label']}
                  data-peek={peekId === x.id}
                  style={{ top: r.y }}
                  onClick={() => { ops.open(x.id) }}
                  onMouseEnter={() => { setHover(x.id) }}
                  onMouseLeave={() => { setHover(null) }}
                >
                  <StatusIcon status={x.status} size={14} />
                  <span className={cx(css['mono'], css['c3'], css['tnum'])} style={{ width: 56 }}>{x.id}</span>
                  <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{x.title[0]}</span>
                </button>
              )
            })}
          </div>
          <div className={css['pj-tl-chart']} style={{ width: days * dayW }}>
            {Array.from({ length: days }, (_, i) => {
              const weekday = dayDate(i).getUTCDay()
              return (
                <span
                  key={i}
                  className={css['pj-tl-col']}
                  data-wk={weekday === 0 || weekday === 6}
                  data-mon={weekday === 1}
                  style={{ left: i * dayW, width: dayW }}
                />
              )
            })}
            <span className={css['pj-tl-today']} style={{ left: x0(0) + dayW / 2 }} />
            {rows.map((r) => {
              const hue = projectHueOf(r.project)
              if (r.kind === 'project') {
                const own = scheduled.filter(x => x.project === r.pid)
                const s = Math.min(...own.map(x => x.start))
                const e = Math.max(...own.map(x => x.due))
                const ms = work.milestones.filter(m => m.project === r.pid)
                const share = own.filter(x => x.status === 'done').length / own.length
                return (
                  <div key={r.key} className={css['pj-tl-row']} style={{ top: r.y, height: ROW }}>
                    <span
                      className={css['pj-tl-span']}
                      style={{ ...hueStyle(hue), left: x0(s), width: (e - s + 1) * dayW }}
                    >
                      <span style={{ width: `${share * 100}%` }} />
                    </span>
                    {ms.map(m => (
                      <span
                        key={m.id}
                        className={css['pj-tl-ms']}
                        style={{ ...hueStyle(hue), left: x0(m.at) + dayW / 2 }}
                        title={`${m.title[0]} · ${fmt(m.at)}`}
                      >
                        <i />
                        <span className={cx(css['t-caption'], css['c2'])}>{m.title[0]}</span>
                      </span>
                    ))}
                  </div>
                )
              }
              const x = r.task
              const w = Math.max(dayW, (x.due - x.start + 1) * dayW)
              const kids = x.subs !== undefined && x.subs.length > 0
                ? x.subs.filter(s => s.done).length / x.subs.length
                : x.status === 'done'
                  ? 1
                  : 0
              const outside = w < 120
              return (
                <div
                  key={r.key}
                  className={css['pj-tl-row']}
                  style={{ top: r.y, height: ROW }}
                  onMouseEnter={() => { setHover(x.id) }}
                  onMouseLeave={() => { setHover(null) }}
                >
                  <button
                    type="button"
                    className={css['pj-tl-bar']}
                    data-st={x.status}
                    data-peek={peekId === x.id}
                    data-blocked={x.blocked === true && x.status !== 'done' && x.status !== 'canceled'}
                    style={{ ...hueStyle(hue), left: x0(x.start), width: w }}
                    aria-label={`${x.title[0]}, ${fmt(x.start)} - ${fmt(x.due)}`}
                    onClick={() => { ops.open(x.id) }}
                  >
                    {kids > 0 && <span className={css['pj-tl-fill']} style={{ width: `${kids * 100}%` }} />}
                    {!outside && (
                      <>
                        <Who id={x.assignee} size={16} />
                        <span className={cx(css['t-caption-m'], css['trunc'])}>{x.title[0]}</span>
                      </>
                    )}
                  </button>
                  {outside && (
                    <span
                      className={cx(css['pj-tl-outside'], css['t-caption'], css['c2'], css['trunc'])}
                      style={{ left: x0(x.start) + w + 8 }}
                    >
                      <Who id={x.assignee} size={16} />
                      {x.title[0]}
                    </span>
                  )}
                </div>
              )
            })}
            <svg className={css['pj-tl-deps']} width={days * dayW} height={height} aria-hidden>
              <defs>
                <marker id="pj-arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0 0L6 3L0 6z" fill="context-stroke" />
                </marker>
              </defs>
              {deps.map((d, i) => {
                const from = d.from.task
                const to = d.to.task
                const x1 = x0(from.due + 1)
                const y1 = d.from.y + ROW / 2
                const x2 = x0(to.start)
                const y2 = d.to.y + ROW / 2
                const mid = Math.max(x1 + 8, Math.min(x2 - 8, (x1 + x2) / 2))
                return (
                  <path
                    key={i}
                    d={`M${x1} ${y1} H${mid} V${y2} H${x2 - 1}`}
                    className={css['pj-tl-dep']}
                    data-hot
                    markerEnd="url(#pj-arrow)"
                  />
                )
              })}
            </svg>
          </div>
        </div>
        {undated > 0 && (
          <div className={cx(css['pj-tl-foot'], css['t-caption'], css['c3'])}>
            <CalendarOff size={14} />
            {t('p1TasksHaveNoDatesAnd', { p1: undated })}
          </div>
        )}
      </div>
    </div>
  )
}
