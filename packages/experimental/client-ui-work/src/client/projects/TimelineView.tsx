/** Tasks timeline layout: scheduled tasks as bars grouped by project, with category hues, milestones, and dependency arrows. */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CalendarOff, ChevronRight } from 'lucide-react'
import { Button, EmptyState, hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Ops } from './ListView.tsx'
import { useFmtDate, useT, useWork, type Project, type Task } from './model.tsx'
import { projectIcon, StatusIcon, Who } from './parts.tsx'
import { projectHueOf } from './project-helpers.ts'
import css from './projects.module.css'

const { cx } = kit
const ROW = 36
type ScheduledTask = Task & { start: number; due: number; dueOnly: boolean }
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
  const scheduled = useMemo(() => tasks.flatMap((task): ScheduledTask[] => {
    const start = task.start ?? task.due
    const due = task.due ?? task.start
    return start === null || due === null
      ? []
      : [{ ...task, start, due: Math.max(start, due), dueOnly: task.start === null && task.due !== null }]
  }), [tasks])
  const undatedTasks = useMemo(
    () => tasks.filter(task => task.start === null && task.due === null),
    [tasks],
  )
  const undated = undatedTasks.length
  const R0 = scheduled.reduce((day, task) => Math.min(day, task.start), -11)
  const R1 = scheduled.reduce((day, task) => Math.max(day, task.due), 46)
  const days = R1 - R0 + 1
  const [scrollPage, setScrollPage] = useState(0)
  // Keep the grid proportional even when a distant deadline would create thousands of DOM nodes.
  const firstColumn = Math.max(0, Math.min(days - 600, (scrollPage - 1) * 60))
  const columns = Array.from({ length: Math.min(days - firstColumn, 600) }, (_, i) => firstColumn + i)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const scroller = useRef<HTMLDivElement>(null)
  const chartRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [dropDay, setDropDay] = useState<number | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  // Days between a dragged bar's first day and the point where it was taken hold of.
  const grabDays = useRef(0)
  // jsdom has no Element.scrollTo.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  useEffect(() => { scroller.current?.scrollTo?.({ left: 0 }) }, [dayW])

  const rows = useMemo(() => {
    const out: RowDef[] = []
    let y = 0
    const orderedProjects = [
      ...work.projects.filter(item => item.status === 'active'),
      ...work.projects.filter(item => item.status !== 'active' && item.status !== 'trashed'),
    ]
    const seenProjects = new Set<string>()
    for (const p of orderedProjects) {
      seenProjects.add(p.id)
      const own = scheduled.filter(x => x.project === p.id)
      if (own.length === 0) continue
      out.push({ key: `p-${p.id}`, kind: 'project', y, project: p, pid: p.id })
      y += ROW
      if (!closed.has(p.id)) {
        for (const x of own.sort((a, b) => a.start - b.start || a.due - b.due)) {
          out.push({ key: x.id, kind: 'task', y, task: x, pid: p.id, project: p })
          y += ROW
        }
      }
    }
    const orphans = scheduled.filter(x => !seenProjects.has(x.project))
    if (orphans.length > 0) {
      const fallbackProject: Project = work.projects[0] ?? {
        id: 'inbox', name: [t('inboxProject'), t('inboxProject')], lead: null, members: [],
        health: 'on', due: 14, hue: 'slate', status: 'active',
      }
      out.push({ key: 'p-orphan', kind: 'project', y, project: fallbackProject, pid: fallbackProject.id })
      y += ROW
      if (!closed.has(fallbackProject.id)) {
        for (const x of orphans.sort((a, b) => a.start - b.start || a.due - b.due)) {
          out.push({ key: x.id, kind: 'task', y, task: x, pid: fallbackProject.id, project: fallbackProject })
          y += ROW
        }
      }
    }
    return out
  }, [scheduled, closed, work.projects, t])

  if (rows.length === 0 && undated === 0) {
    return (
      <EmptyState
        illustration="calendar"
        title={t('noTasksYet')}
        body={t('timeline.emptyDesc')}
        action={onShowList === undefined ? undefined : (
          <Button variant="primary" size="md" onClick={onShowList}>{t('timeline.showList')}</Button>
        )}
      />
    )
  }

  const height = Math.max(ROW * 2, rows.length * ROW)
  const byId = new Map(rows.flatMap(r => (r.kind === 'task' ? [[r.task.id, r] as const] : [])))
  const x0 = (offset: number): number => (offset - R0) * dayW
  const dayDate = (i: number): Date => new Date((work.today + R0 + i) * 86_400_000)
  const monthFormat = new Intl.DateTimeFormat(work.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const months: { label: string; from: number; n: number }[] = []
  for (const i of columns) {
    const label = monthFormat.format(dayDate(i))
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
    <div className={css['pj-tl']} ref={scroller} onScroll={(e) => { setScrollPage(Math.floor(e.currentTarget.scrollLeft / (dayW * 60))) }}>
      <div className={css['pj-tl-grid']} style={{ width: `calc(var(--pj-tl-left, 320px) + ${days * dayW}px)`, '--dw': `${dayW}px` } as CSSProperties}>
        <div className={css['pj-tl-head']}>
          <div className={cx(css['pj-tl-corner'], css['t-caption-m'], css['c3'])}>{t('entity.task')}</div>
          <div className={css['pj-tl-axis']} style={{ width: days * dayW }}>
            <div className={css['pj-tl-months']}>
              {months.map(m => (
                <span key={m.label} style={{ left: m.from * dayW, width: m.n * dayW }}>{m.label}</span>
              ))}
            </div>
            <div className={css['pj-tl-days']}>
              {columns.map((i) => {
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
          <div
            ref={chartRef}
            className={css['pj-tl-chart']}
            style={{ width: days * dayW }}
            data-testid="pj-tl-chart"
            onDragOver={(e) => {
              if (work.readOnly) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              const colEl = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-day-offset]') : null
              const attrDay = colEl === null ? Number.NaN : Number(colEl.dataset['dayOffset'])
              if (Number.isFinite(attrDay)) {
                setDropDay(attrDay)
                return
              }
              const rect = chartRef.current?.getBoundingClientRect()
              if (rect === undefined || !Number.isFinite(e.clientX)) return
              const col = Math.max(0, Math.min(days - 1, Math.floor((e.clientX - rect.left) / dayW)))
              setDropDay(R0 + col)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropDay(null)
            }}
            onDrop={(e) => {
              if (work.readOnly) return
              e.preventDefault()
              const colEl = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-day-offset]') : null
              const attrDay = colEl === null ? Number.NaN : Number(colEl.dataset['dayOffset'])
              const rect = chartRef.current?.getBoundingClientRect()
              const targetOffset = Number.isFinite(attrDay)
                ? attrDay
                : (rect !== undefined && Number.isFinite(e.clientX) && rect.width > 0)
                  ? R0 + Math.max(0, Math.min(days - 1, Math.floor((e.clientX - rect.left) / dayW)))
                  : (dropDay ?? 0)
              const taskId = e.dataTransfer.getData('text/task-id') || e.dataTransfer.getData('text/plain') || draggingId
              setDropDay(null)
              setDraggingId(null)
              if (taskId === null || taskId === '') return
              const existing = tasks.find(item => item.id === taskId)
              if (existing === undefined) return
              const firstDay = existing.start ?? existing.due
              const dayNow = targetOffset - grabDays.current
              if (dayNow === firstDay) return
              if (existing.start !== null && existing.due !== null) {
                const span = Math.max(0, existing.due - existing.start)
                ops.patch(taskId, { start: dayNow, due: dayNow + span })
              } else if (existing.start !== null && existing.due === null) {
                ops.patch(taskId, { start: dayNow })
              } else {
                ops.patch(taskId, { due: dayNow })
              }
            }}
          >
            {columns.map((i) => {
              const weekday = dayDate(i).getUTCDay()
              const dayOffset = R0 + i
              return (
                <span
                  key={i}
                  className={css['pj-tl-col']}
                  data-day-offset={dayOffset}
                  data-wk={weekday === 0 || weekday === 6}
                  data-mon={weekday === 1}
                  data-drop={dropDay === dayOffset || undefined}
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
                    data-point={x.dueOnly || undefined}
                    data-peek={peekId === x.id}
                    data-blocked={x.blocked === true && x.status !== 'done' && x.status !== 'canceled'}
                    draggable={!work.readOnly}
                    onDragStart={(e) => {
                      const held = (e.clientX - e.currentTarget.getBoundingClientRect().left) / dayW
                      grabDays.current = Number.isFinite(held) ? Math.max(0, Math.floor(held)) : 0
                      setDraggingId(x.id)
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/task-id', x.id)
                      e.dataTransfer.setData('text/plain', x.id)
                    }}
                    onDragEnd={() => { setDraggingId(null); setDropDay(null) }}
                    style={{ ...hueStyle(hue), left: x0(x.start), width: w }}
                    aria-label={x.dueOnly ? `${x.title[0]}, ${fmt(x.due)}` : `${x.title[0]}, ${fmt(x.start)} - ${fmt(x.due)}`}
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
          <div className={css['pj-tl-foot']} data-testid="pj-tl-undated">
            <div className={cx(css['row'], css['gap2'], css['t-caption'], css['c3'])}>
              <CalendarOff size={14} />
              <span>{undated === 1 ? t('timeline.oneUndated') : t('p1TasksHaveNoDatesAnd', { p1: undated })}</span>
              {rows.length === 0 && onShowList !== undefined && (
                <Button variant="ghost" size="xs" onClick={onShowList}>{t('timeline.showList')}</Button>
              )}
            </div>
            <div className={css['pj-trayrow']}>
              {undatedTasks.map(u => (
                <button
                  key={u.id}
                  type="button"
                  className={css['pj-unc']}
                  data-testid={`tl-undated-${u.id}`}
                  draggable={!work.readOnly}
                  onDragStart={(e) => {
                    grabDays.current = 0
                    setDraggingId(u.id)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/task-id', u.id)
                    e.dataTransfer.setData('text/plain', u.id)
                  }}
                  onDragEnd={() => { setDraggingId(null); setDropDay(null) }}
                  onClick={() => { ops.open(u.id) }}
                >
                  <StatusIcon status={u.status} size={14} />
                  <span className={cx(css['t-caption-m'], css['c1'], css['trunc'])}>{u.title[0]}</span>
                  <Who id={u.assignee} size={16} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
