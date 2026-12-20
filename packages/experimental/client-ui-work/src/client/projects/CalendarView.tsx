/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Calendar layout: month grid and day or week time grid with due tasks, milestones, focus blocks, events and agent runs. */

import { useState, type CSSProperties, type ReactNode } from 'react'
import { Bot, ChevronLeft, ChevronRight, ExternalLink, ListTodo, Repeat } from 'lucide-react'
import { kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { weekStartOf } from '../model.ts'
import { BlockDialog } from './BlockDialog.tsx'
import type { Ops } from './ListView.tsx'
import { StatusIcon, Who } from './parts.tsx'
import { displayBlockTitle, useDo, useFmtDate, useL, useName, usePersonOf, useT, useWork, type Block, type Id, type Milestone, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { IconButton, Segmented, cx } = kit

/** Calendar zoom. */
export type CalMode = 'month' | 'week' | 'day'

/** First and last hour of the time grid and the height of one hour in px. */
const H0 = 8, H1 = 20, HH = 52
const KIND_COLOR = { run: 'var(--dsw-info-fg)', focus: 'var(--dsw-accent-text)', meeting: 'var(--dsw-cat-teal, #00bebf)' } as const
const DAY_MS = 86_400_000

/**
 * Format an hour of the day.
 * @param hour - fractional hour.
 * @returns `HH:MM`.
 */
export const fmtHour = (hour: number): string => {
  const hh = Math.floor(hour)
  const mm = Math.round((hour - hh) * 60)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/**
 * Whether a block is an editable plan: any focus block or event, or an agent run that has not started.
 * @param block - the block.
 * @returns true for plans; started or finished runs are history.
 */
export const isOwn = (block: Block): boolean => block.kind !== 'run' || block.state === undefined || block.state === 'planned'

/**
 * Assign side-by-side lanes to blocks that overlap in time.
 * @param blocks - blocks of one day.
 * @returns lane index and lane count per block id.
 */
export function layoutLanes(blocks: readonly Block[]): Map<string, { lane: number; n: number }> {
  const out = new Map<string, { lane: number; n: number }>()
  const sorted = [...blocks].sort((a, b) => a.from - b.from || b.to - a.to)
  let cluster: Block[] = []
  let end = -1
  const flush = (): void => {
    const ends: number[] = []
    const lanes = new Map<string, number>()
    for (const block of cluster) {
      let lane = ends.findIndex(e => e <= block.from)
      if (lane < 0) { lane = ends.length; ends.push(0) }
      ends[lane] = block.to
      lanes.set(block.id, lane)
    }
    for (const block of cluster) out.set(block.id, { lane: lanes.get(block.id) as number, n: ends.length })
    cluster = []
  }
  for (const block of sorted) {
    if (cluster.length > 0 && block.from >= end) flush()
    cluster.push(block)
    end = cluster.length === 1 ? block.to : Math.max(end, block.to)
  }
  flush()
  return out
}

/** Props of {@link CalendarView}. */
export interface CalendarViewProps {
  tasks: readonly Task[]
  ops: Pick<Ops, 'open' | 'patch'>
  peekId: string | null
  mode: CalMode
  setMode: (mode: CalMode) => void
  blockFilter?: (block: Block) => boolean
  projectFilter?: (project: Id) => boolean
  showTray?: boolean
  initialTray?: boolean
  /** First cursor offset from today. */
  start?: number
  /** Opens a dialog on mount: a new block or a new agent run. */
  initialDialog?: 'new' | 'run'
  onMilestone?: (milestone: Milestone) => void
  milestones?: boolean
  dueLayer?: boolean
}

/**
 * The calendar body.
 * @param props - tasks to show, handlers and layer switches.
 * @returns the calendar element.
 */
export function CalendarView({ tasks, ops, peekId, mode, setMode, blockFilter, projectFilter, showTray = true, initialTray = false, start = 0, initialDialog, onMilestone, milestones = true, dueLayer = true }: CalendarViewProps) {
  const t = useT(); const l = useL(); const work = useWork(); const fmtDate = useFmtDate()
  const dx = useDo(); const nm = useName(); const personOf = usePersonOf()
  const me = work.actor
  const { today, locale } = work
  const blocks = work.blocks.filter(b => b.state !== 'canceled')
  const allMs = work.milestones
  const [cur, setCur] = useState(start)
  const [trayOpen, setTrayOpen] = kit.useRemembered('calendar.tray', initialTray)
  const [dropDay, setDropDay] = useState<number | null>(null)
  const [selDay, setSelDay] = useState<number | null>(null)
  const [dropSlot, setDropSlot] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const fresh = (patch: Partial<Block>): Block => ({ id: 'n-new', title: ['', ''], day: 1, from: 14, to: 15, who: me, kind: 'focus', ...patch })
  const [dlg, setDlg] = useState<Block | null>(() => initialDialog === 'new' ? fresh({}) : initialDialog === 'run' ? fresh({ day: 1, from: 11, to: 12, who: work.people.find(p => p.kind === 'agent')?.id ?? null, kind: 'run', state: 'planned' }) : null)
  const monthFlip = kit.useFlip<HTMLDivElement>(tasks.map(x => `${x.id}:${x.due}`).join(','))

  const dateOf = (off: number): Date => new Date((today + off) * DAY_MS)
  const weekday = (off: number): number => dateOf(off).getUTCDay()
  const startsOnSunday = work.weekStartsOnSunday === true
  const weekStart = (off: number): number => weekStartOf(today + off, startsOnSunday) - today
  const fmt = (off: number, options: Intl.DateTimeFormatOptions): string => fmtDate(off, options)
  const curDate = dateOf(cur)
  const monthOff = (year: number, month: number): number => Math.floor(Date.UTC(year, month, 1) / DAY_MS) - today
  const step = (dir: 1 | -1): void => {
    if (mode === 'month') { setCur(monthOff(curDate.getUTCFullYear(), curDate.getUTCMonth() + dir)); setSelDay(null) }
    else setCur(cur + dir * (mode === 'week' ? 7 : 1))
  }
  const title = mode === 'month' ? fmt(cur, { month: 'long', year: 'numeric' })
    : mode === 'week' ? `${fmt(weekStart(cur), { month: 'short', day: 'numeric' })} – ${fmt(weekStart(cur) + 6, { month: 'short', day: 'numeric', year: 'numeric' })}`
      : fmt(cur, { weekday: 'long', month: 'long', day: 'numeric' })
  const zh = locale.startsWith('zh')
  const wdNames = Array.from({ length: 7 }, (_, i) => fmt(weekStart(0) + i, { weekday: zh ? 'narrow' : 'short' }))
  const occurs = (b: Block, off: number): boolean => b.day === off || (b.repeat !== undefined && off > b.day && (b.repeat === 'weekly' ? (off - b.day) % 7 === 0 : weekday(off) >= 1 && weekday(off) <= 5))
  const dueOn = (off: number): Task[] => (dueLayer ? tasks.filter(x => x.due === off && x.status !== 'canceled') : [])
  const blocksOn = (off: number): Block[] => blocks.filter(b => occurs(b, off) && (blockFilter === undefined || blockFilter(b)))
  const msOn = (off: number): Milestone[] => (!milestones ? [] : allMs.filter(m => m.at === off && (projectFilter === undefined || projectFilter(m.project))))
  const hue = (task: Task): string => work.projects.find(p => p.id === task.project)?.hue ?? 'var(--dsw-accent-text)'

  const addBlock = (day: number, from: number, task: Task): void => {
    const agent = personOf(task.assignee)
    const run = agent?.kind === 'agent'
    const who = nm(agent)
    const text = run ? t('cal.run', { who, p2: task.title[0] }) : t('cal.focus', { p1: task.title[0] })
    void dx.act(() => ({ action: 'createBlock', input: { title: text, day, from, to: from + 1, who: task.assignee ?? me, kind: run ? 'run' : 'focus', task: task.id } }),
      { ok: run ? t('cal.runScheduledFor', { who }) : t('cal.timeReservedForTheTask') })
  }
  const scheduled = new Set(blocks.map(b => b.task))
  const open = (x: Task): boolean => x.status === 'todo' || x.status === 'progress' || x.status === 'backlog'
  const inScope = (x: Task): boolean => x.due !== null && (mode === 'day' ? x.due === cur : x.due >= weekStart(cur) && x.due <= weekStart(cur) + 6)
  const dueSoon = mode === 'month' ? [] : tasks.filter(x => inScope(x) && open(x) && !scheduled.has(x.id))
  const unscheduled = tasks.filter(x => open(x) && !scheduled.has(x.id) && x.due === null).slice(0, 20)
  const nTray = dueSoon.length + unscheduled.length

  const trayRow = (x: Task): ReactNode => (
    <button key={x.id} type="button" className={cx(css['pj-un'], css['drag-lift'])} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', x.id) }} onClick={() => { ops.open(x.id) }}>
      <StatusIcon status={x.status} size={14} /><span className={cx(css['t-ui-reg'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>{l(x.title)}</span><Who id={x.assignee} size={18} />
    </button>
  )
  const closeTray = (): void => { setTrayOpen(false) }
  const panel = showTray && (
    <kit.OverlayPanel open={trayOpen} onClose={closeTray} dockKey="calendar.tray" width={300} label={t('cal.toSchedule')}>
      <kit.PeekFrame variant="panel" title={t('cal.toSchedule')} onClose={closeTray}
        footer={<kit.KeyHintBar hints={[{ keys: ['Esc'], label: t('close') }]} />}>
        <div className={css['pj-tray']}>
          {mode !== 'month' && (
            <>
              <div className={cx(css['t-caption-m'], css['c3'])}>{mode === 'day' ? t('cal.dueTodayNoTimeReserved') : t('cal.dueThisWeekNoTime')}<span className={css['tnum']} style={{ marginLeft: 6 }}>{dueSoon.length}</span></div>
              {dueSoon.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('cal.everyDueTaskHasTime')}</p>}
              {dueSoon.map(trayRow)}
            </>
          )}
          <div className={cx(css['t-caption-m'], css['c3'])} style={{ paddingTop: 12 }}>{t('cal.unscheduled')}<span className={css['tnum']} style={{ marginLeft: 6 }}>{unscheduled.length}</span></div>
          <p className={cx(css['t-caption'], css['c3'])}>{t('cal.dragOntoTheGridTo')}</p>
          {unscheduled.map(trayRow)}
        </div>
      </kit.PeekFrame>
    </kit.OverlayPanel>
  )
  const exists = (id: string): boolean => blocks.some(x => x.id === id)
  const dlgEl = dlg !== null && (
    <BlockDialog block={dlg} isNew={!exists(dlg.id)} others={blocks} tasks={tasks} onClose={() => { setDlg(null) }}
      onSave={(nb) => {
        if (exists(nb.id)) {
          const patch = { title: nb.title[0], day: nb.day, from: nb.from, to: nb.to, who: nb.who, task: nb.task ?? null, kind: nb.kind, repeat: nb.repeat ?? null }
          return dx.act(() => ({ action: 'updateBlock', input: { id: nb.id, patch } }), { ok: t('cal.timeBlockSaved') })
        }
        const createInput = {
          title: nb.title[0], day: nb.day, from: nb.from, to: nb.to, who: nb.who, kind: nb.kind,
          ...(nb.state === undefined ? {} : { state: nb.state }),
          ...(nb.task === undefined ? {} : { task: nb.task }),
          ...(nb.session === undefined ? {} : { session: nb.session }),
          ...(nb.repeat === undefined ? {} : { repeat: nb.repeat }),
        }
        return dx.act(() => ({ action: 'createBlock', input: createInput }), { ok: nb.kind === 'run' ? t('cal.runScheduledFor2', { p1: nm(personOf(nb.who)) }) : t('cal.timeBlockCreated') })
      }}
      {...(exists(dlg.id) ? { onDelete: () => { const gone = dlg; void dx.act(() => ({ action: 'deleteBlock', input: { id: gone.id } }), { ok: gone.repeat === undefined ? t('cal.timeBlockDeleted') : t('cal.seriesDeleted') }) } } : {})}
      onDuplicate={(b) => { void dx.act(() => ({ action: 'createBlock', input: { title: b.title[0], day: b.day + 1, from: b.from, to: b.to, who: b.who, kind: b.kind, ...(b.task === undefined ? {} : { task: b.task }) } }), { ok: t('cal.duplicatedToTheNextDay') }) }}
      {...(dlg.task === undefined ? {} : { onOpenTask: () => { ops.open(dlg.task as string) } })} />
  )
  const header = (
    <div className={css['pj-calbar']}>
      <span className={css['t-heading']} style={{ minWidth: 0 }}>{title}</span>
      <span className={css['row']} style={{ gap: 2 }}>
        <IconButton icon={ChevronLeft} size="xs" label={t('cal.previous')} onClick={() => { step(-1) }} />
        <Button variant="ghost" size="xs" onClick={() => { setCur(0); setSelDay(null) }}>{t('cal.today')}</Button>
        <IconButton icon={ChevronRight} size="xs" label={t('cal.next')} onClick={() => { step(1) }} />
      </span>
      <span className={css['grow']} />
      <span className={cx(css['pj-legend'], css['t-caption'], css['c3'])}>
        <span><i style={{ background: KIND_COLOR.run }} />{t('cal.agentRun')}</span><span><i style={{ background: KIND_COLOR.focus }} />{t('cal.focus2')}</span><span><i style={{ background: KIND_COLOR.meeting }} />{t('cal.event')}</span>
      </span>
      <Segmented collapse value={mode} onChange={setMode} items={[{ id: 'day', label: t('cal.day') }, { id: 'week', label: t('cal.week') }, { id: 'month', label: t('cal.month') }]} />
      {showTray && <button type="button" className={css['pj-chipb']} aria-pressed={trayOpen} data-on={trayOpen || undefined} onClick={() => { setTrayOpen(!trayOpen) }}><ListTodo size={14} />{t('cal.toSchedule')}<span className={cx(css['tnum'], css['c3'])}>{nTray}</span></button>}
    </div>
  )
  const msButton = (m: Milestone, stop: boolean): ReactNode => (
    <button key={m.id} type="button" className={cx(css['ev'], css['trunc'], css['pj-msev'])} style={{ '--ev': 'var(--dsw-accent-text)' } as CSSProperties} onClick={(e) => { if (stop) e.stopPropagation(); onMilestone?.(m) }}><span className={css['pj-diamond']} />{l(m.title)}</button>
  )

  if (mode === 'month') {
    const firstOff = monthOff(curDate.getUTCFullYear(), curDate.getUTCMonth())
    const startOff = weekStart(firstOff)
    const lastOff = monthOff(curDate.getUTCFullYear(), curDate.getUTCMonth() + 1) - 1
    const weeks = Math.ceil((lastOff - startOff + 1) / 7)
    const activeDay = selDay ?? cur
    const agendaItems: { key: string; node: ReactNode }[] = []
    for (const m of msOn(activeDay)) agendaItems.push({ key: m.id, node: msButton(m, false) })
    for (const b of blocksOn(activeDay)) {
      const blockLabel = displayBlockTitle(b)
      agendaItems.push({ key: b.id, node: <button type="button" className={cx(css['ev'], css['trunc'])} style={{ '--ev': KIND_COLOR[b.kind] } as CSSProperties} onClick={() => { if (b.task !== undefined) ops.open(b.task); else setDlg(b) }}><span className={cx(css['tnum'], css['c3'])}>{fmtHour(b.from)}</span><span className={css['trunc']}>{blockLabel}</span></button> })
    }
    for (const x of dueOn(activeDay)) agendaItems.push({ key: x.id, node: <button type="button" className={cx(css['ev'], css['trunc'])} data-done={x.status === 'done'} data-peek={peekId === x.id} style={{ '--ev': hue(x) } as CSSProperties} onClick={() => { ops.open(x.id) }}><span className={css['trunc']}>{l(x.title)}</span></button> })
    return (
      <div className={css['pj-calrow']}>
        <div className={css['pj-cal']}>
          {header}
          <div className={cx(css['pj-calwrap'], css['pj-monthwrap'])}>
            <div ref={monthFlip} className={cx(css['cal'], css['pj-month'])} style={{ '--weeks': weeks } as CSSProperties}>
              {wdNames.map((d, i) => <div key={i} className={css['cal-h']}>{d}</div>)}
              {Array.from({ length: weeks * 7 }, (_, i) => {
                const off = startOff + i; const out = dateOf(off).getUTCMonth() !== curDate.getUTCMonth()
                const items: { key: string; node: ReactNode }[] = []
                for (const m of msOn(off)) items.push({ key: m.id, node: msButton(m, true) })
                for (const b of blocksOn(off)) {
                  const blockLabel = displayBlockTitle(b)
                  items.push({ key: b.id, node: <button type="button" className={cx(css['ev'], css['trunc'])} style={{ '--ev': KIND_COLOR[b.kind] } as CSSProperties} onClick={(e) => { e.stopPropagation(); if (b.task !== undefined) ops.open(b.task); else setDlg(b) }}><span className={cx(css['tnum'], css['c3'])}>{fmtHour(b.from)}</span><span className={css['trunc']}>{blockLabel}</span></button> })
                }
                for (const x of dueOn(off)) items.push({ key: x.id, node: <button type="button" className={cx(css['ev'], css['trunc'], css['drag-lift'])} data-flip-key={x.id} draggable data-done={x.status === 'done'} data-peek={peekId === x.id} style={{ '--ev': hue(x) } as CSSProperties} onDragStart={(e) => { e.dataTransfer.setData('text/plain', x.id) }} onClick={() => { ops.open(x.id) }}><span className={css['trunc']}>{l(x.title)}</span></button> })
                const moveBlock = (id: string): boolean => {
                  if (!exists(id)) return false
                  void dx.act(() => ({ action: 'updateBlock', input: { id, patch: { day: off } } }), { ok: t('cal.blockMovedToThisDay') })
                  return true
                }
                return (
                  <div key={off} className={css['pj-cal-c']} data-out={out} data-today={off === 0} data-wk={weekday(off) === 0 || weekday(off) === 6} data-s={dropDay === off ? 'drop' : activeDay === off ? 'selected' : undefined}
                    onClick={() => { setSelDay(off) }} onDragOver={(e) => { e.preventDefault(); setDropDay(off) }} onDragLeave={() => { setDropDay(x => (x === off ? null : x)) }}
                    onDrop={(e) => {
                      if (moveBlock(e.dataTransfer.getData('text/block'))) { setDropSlot(null); return }
                      const id = e.dataTransfer.getData('text/plain')
                      if (id !== '') ops.patch(id, { due: off })
                      setDropDay(null)
                    }}>
                    <button type="button" className={css['cal-d']} aria-pressed={activeDay === off} aria-label={fmt(off, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} onClick={(e) => { e.stopPropagation(); setSelDay(off) }}>{dateOf(off).getUTCDate()}</button>
                    {items.length > 0 && <span className={css['pj-markers']} aria-hidden="true">{items.slice(0, 3).map(it => <i key={it.key} />)}</span>}
                    <span className={css['cal-add']}><IconButton icon={G.plus} size="xs" label={t('cal.addOnThisDay')} onClick={() => { setCur(off); setMode('day') }} /></span>
                    {items.slice(0, 3).map(it => <span key={it.key} style={{ display: 'contents' }}>{it.node}</span>)}
                    {items.length > 3 && <button type="button" className={css['ev-more']} style={{ textAlign: 'left' }} onClick={(e) => { e.stopPropagation(); setCur(off); setMode('day') }}>{t('cal.more', { p1: items.length - 3 })}</button>}
                    {dropDay === off && <span className={css['t-caption']} style={{ color: 'var(--dsw-accent-text)', padding: '0 6px' }}>{t('cal.dropHere')}</span>}
                  </div>
                )
              })}
            </div>
            <div className={css['pj-agenda']} aria-live="polite">
              <h3>{fmt(activeDay, { weekday: 'short', month: 'short', day: 'numeric' })}</h3>
              {agendaItems.length === 0
                ? <span className={cx(css['t-caption'], css['c3'])}>{t('cal.nothingOnTheCalendar')}</span>
                : agendaItems.map(it => <div key={it.key}>{it.node}</div>)}
            </div>
          </div>
        </div>
        {panel}
        {dlgEl}
        {dx.node}
      </div>
    )
  }

  const cols = mode === 'week' ? Array.from({ length: 7 }, (_, i) => weekStart(cur) + i) : [cur]
  const hours = Array.from({ length: H1 - H0 }, (_, i) => H0 + i)
  const nowH = 10 + 40 / 60
  const grid = `56px repeat(${cols.length}, minmax(0, 1fr))`
  return (
    <div className={css['pj-calrow']}>
      <div className={css['pj-cal']}>
        {header}
        <div className={css['pj-calwrap']}>
          <div className={css['pj-tg']} data-mode={mode}>
            <div className={css['pj-tg-scroll']}>
              <div className={css['pj-tg-head']} style={{ gridTemplateColumns: grid }}>
                <span />
                {cols.map(off => (
                  <div key={off} className={css['pj-tg-dh']} data-today={off === 0}>
                    <span className={cx(css['t-caption'], css['c3'])}>{fmt(off, { weekday: 'short' })}</span><span className={css['cal-d']}>{dateOf(off).getUTCDate()}</span>
                    <span className={css['pj-allday']}>{msOn(off).map(m => msButton(m, false))}{dueOn(off).slice(0, mode === 'day' ? 6 : 2).map(x => <button key={x.id} type="button" className={cx(css['ev'], css['trunc'])} style={{ '--ev': hue(x) } as CSSProperties} data-done={x.status === 'done'} onClick={() => { ops.open(x.id) }}>{l(x.title)}</button>)}</span>
                  </div>
                ))}
              </div>
              <div className={css['pj-tg-body']} style={{ gridTemplateColumns: grid, height: (H1 - H0) * HH }}>
                <div className={css['pj-tg-hours']}>{hours.map(h => <span key={h} className={cx(css['t-caption'], css['c3'], css['tnum'])} style={{ top: (h - H0) * HH - 8 }}>{h === H0 ? '' : fmtHour(h)}</span>)}</div>
                {cols.map((off) => {
                  const lanes = layoutLanes(blocksOn(off))
                  return (
                    <div key={off} className={css['pj-tg-col']} data-today={off === 0} data-wk={weekday(off) % 6 === 0}>
                      {hours.map(h => (
                        <button key={h} type="button" className={css['pj-tg-slot']} style={{ top: (h - H0) * HH, height: HH }} data-drop={dropSlot === `${off}-${h}`} aria-label={`${fmtHour(h)} ${t('cal.newTimeBlock2')}`} onClick={() => { setDlg(fresh({ day: off, from: h, to: h + 1 })) }}
                          onDragOver={(e) => { e.preventDefault(); setDropSlot(`${off}-${h}`) }} onDragLeave={() => { setDropSlot(x => (x === `${off}-${h}` ? null : x)) }}
                          onDrop={(e) => {
                            const bid = e.dataTransfer.getData('text/block'); const moved = blocks.find(x => x.id === bid)
                            if (moved !== undefined) { void dx.act(() => ({ action: 'updateBlock', input: { id: bid, patch: { day: off, from: h, to: h + (moved.to - moved.from) } } }), { ok: t('cal.movedTo', { p1: fmtHour(h) }) }); setDropSlot(null); return }
                            const task = tasks.find(x => x.id === e.dataTransfer.getData('text/plain'))
                            if (task !== undefined) addBlock(off, h, task)
                            setDropSlot(null)
                          }}><span className={css['pj-tg-plus']}><G.plus size={12} /></span></button>
                      ))}
                      {blocksOn(off).map((b) => {
                        const p = personOf(b.who); const ln = lanes.get(b.id) as { lane: number; n: number }; const own = isOwn(b)
                        const blockLabel = displayBlockTitle(b)
                        const added = b.by !== undefined && b.by !== me ? ` · ${t('cal.addedBy')}${nm(personOf(b.by))}` : ''
                        const linkedTask = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)
                        const matchedRun = b.run === undefined ? undefined : work.runs.find(r => r.id === b.run)
                        const blockSessionId = b.session ?? matchedRun?.session ?? linkedTask?.sessionId
                        const canJumpSession = b.kind === 'run' && blockSessionId !== undefined && work.openTaskSession !== undefined
                        const boxStyle: CSSProperties = { top: (b.from - H0) * HH + 1, height: (b.to - b.from) * HH - 3, left: `calc(${(ln.lane / ln.n) * 100}% + 3px)`, width: `calc(${100 / ln.n}% - 9px)` }
                        const blockBtn = (
                          <button key={canJumpSession ? undefined : b.id} type="button" draggable={own && b.repeat === undefined} data-dragging={dragId === b.id} onDragStart={(e) => { setDragId(b.id); e.dataTransfer.setData('text/block', b.id) }} onDragEnd={() => { setDragId(null) }}
                            className={cx(css['pj-blk'], own && css['drag-lift'])} data-derived={!own || undefined} data-kind={b.kind} data-short={b.to - b.from <= 1} data-narrow={(cols.length > 3 && ln.n > 1) || undefined}
                            title={`${blockLabel} · ${fmtHour(b.from)}–${fmtHour(b.to)}${added}${own ? '' : ` · ${t('cal.runRecord')}`}`}
                            style={{ ...(canJumpSession ? { inset: 0, width: '100%', height: '100%', paddingRight: 26 } : boxStyle), '--ev': KIND_COLOR[b.kind] } as CSSProperties} onClick={() => { setDlg(b) }}>
                            <span className={cx(css['row'], css['gap1'])} style={{ minWidth: 0 }}>{b.kind === 'run' && cols.length <= 3 && ln.n === 1 ? <Bot size={12} strokeWidth={1.75} /> : null}{b.repeat !== undefined && <Repeat size={11} />}<span className={cx(css['t-caption-m'], css['c1'], css['trunc'])}>{blockLabel}</span></span>
                            <span className={cx(css['t-caption'], css['c3'], css['tnum'], css['row'], css['gap1'])} style={{ minWidth: 0 }}>{fmtHour(b.from)}–{fmtHour(b.to)}{p !== undefined && b.kind === 'run' && <><span>·</span><span className={css['trunc']}>{nm(p)}</span></>}</span>
                            {b.to - b.from > 1.2 && cols.length <= 3 && ln.n === 1 && <span style={{ marginTop: 'auto' }}><Who id={b.who} size={16} /></span>}
                          </button>
                        )
                        if (!canJumpSession) return blockBtn
                        const linkedTaskProject = linkedTask?.project ?? ''
                        return (
                          <div key={b.id} style={{ position: 'absolute', ...boxStyle }}>
                            {blockBtn}
                            <span style={{ position: 'absolute', top: 4, right: 4, zIndex: 3 }}>
                              <IconButton icon={ExternalLink} size="xs" label={t('cal.openSession')} onClick={() => {
                                void work.openTaskSession?.({
                                  ...(b.who === null ? {} : { agent: b.who }),
                                  task: b.task ?? '',
                                  project: b.project ?? linkedTaskProject,
                                  title: blockLabel,
                                  blockId: b.id,
                                  ...(b.run === undefined ? {} : { runId: b.run }),
                                  sessionId: blockSessionId,
                                })
                              }} />
                            </span>
                          </div>
                        )
                      })}
                      {off === 0 && <span className={css['pj-now']} style={{ top: (nowH - H0) * HH }}><i /></span>}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
      {panel}
      {dlgEl}
      {dx.node}
    </div>
  )
}
