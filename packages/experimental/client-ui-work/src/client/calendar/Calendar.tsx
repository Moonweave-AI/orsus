/**
 * Redesigned Calendar page (Day, Week, Month): seven-day week and single-day grids with own blocks + separate
 * narrow agent lane, multi-day project phase/milestone bands, month short lines with agent figures at the foot,
 * right rail (mini-month, layer switches, "To plan" tray with "Find times"), and anchored EventPopover.
 */

import { useEffect, useMemo, useState, useLayoutEffect, useRef, type RefObject } from 'react'
import { Plus } from 'lucide-react'
import { Button, EmptyState, ErrorState, Skeleton, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { shiftMonth, weekStartOf } from '../model.ts'
import { StateBanners } from '../projects/Activity.tsx'
import {
  actions, useDo, useFmtDate, useName, usePersonOf, useT, useWork,
  type Block, type Id, type Task,
} from '../projects/model.tsx'
import { ALL_CALENDAR_LAYERS, useProjectWorkspace, type CalendarLayer } from '../projects/Workspace.tsx'
import sharedCss from '../projects/projects.module.css'
import { CalendarOverlays } from './CalendarDialogs.tsx'
import { CalendarChrome } from './CalendarHeader.tsx'
import { CalendarRail } from './CalendarRail.tsx'
import type { PopoverTarget } from './EventPopover.tsx'
import { MonthGridView } from './MonthGridView.tsx'
import { projectScheduleOccurrences, type CalendarScheduleInput } from './schedules.ts'
import { type CalMode, nextFreeStart, blockOccursOn, findFreeSlots, fmtHour, slotDurationOf, type SlotProposal } from './slots.ts'
import { TimeGridView } from './TimeGridView.tsx'
import css from './calendar.module.css'

const UNASSIGNED = 'none'
const DAY_MS = 86_400_000

function readLocalClockHour(): number {
  const now = new Date()
  return now.getHours() + now.getMinutes() / 60
}

function readShortTimeZone(locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { timeZoneName: 'short' })
  return format.formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value ?? format.resolvedOptions().timeZone
}

/** Width of the calendar, in CSS pixels, up to which the side column stands over the days; the style sheet uses the same number. */
const COVERING_RAIL_WIDTH = 960

/**
 * Whether the calendar is so narrow that its side column stands over the days.
 * @param root - root element of the calendar.
 * @returns the present state; changes with the width.
 */
function useCoveringRail(root: RefObject<HTMLElement>): boolean {
  const [covers, setCovers] = useState(false)
  useLayoutEffect(() => {
    const element = root.current
    if (element === null) return
    const measure = (): void => { if (element.clientWidth > 0) setCovers(element.clientWidth <= COVERING_RAIL_WIDTH) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [root])
  return covers
}

/**
 * Render the unified Calendar page (Day, Week, and Month views with right rail, EventPopover, and dialogs).
 * @param props.state - load state of required calendar workspace kinds.
 * @param props.onRetry - reloads workspace kinds after an error or disconnect.
 * @param props.openDoc - optional workspace document opener forwarded to Task Peek.
 * @param props.embedded - render inside `ProjectWorkspace`, sharing filters and portaling toolbar controls.
 * @param props.schedules - optional schedule override (falls back to `work.schedules`).
 * @returns the Calendar page element.
 */
export function CalendarPage({ state, onRetry, openDoc, embedded = false, schedules: schedulesProp }: {
  readonly state: 'loading' | 'error' | 'ready'
  readonly onRetry: () => void
  readonly openDoc?: ((ref: string) => void) | undefined
  readonly embedded?: boolean | undefined
  readonly schedules?: readonly CalendarScheduleInput[] | undefined
}) {
  const t = useT(); const d = useDo(); const nm = useName(); const personOf = usePersonOf()
  const work = useWork(); const fmtDate = useFmtDate(); const ws = useProjectWorkspace()
  const tasks = useMemo(() => work.tasks.filter(x => x.archived !== true && x.trashed !== true), [work.tasks])
  const tasksById = useMemo(() => new Map(tasks.map(x => [x.id, x])), [tasks])
  const activeProjects = useMemo(() => work.projects.filter(p => p.status === 'active'), [work.projects])
  const [nowHour, setNowHour] = useState<number>(readLocalClockHour)
  // A run that is still going reaches at least to the present; its stored end is an estimate until it finishes.
  const allBlocks = useMemo(
    () => {
      const startedDays = Map.groupBy(work.blocks.filter(b => b.plan !== undefined), b => b.plan)
      return work.blocks.filter(b => b.state !== 'canceled').map((b) => {
        if (b.kind !== 'run') return b
        if (b.state === 'running' && b.day === 0 && b.to < nowHour) return { ...b, to: nowHour }
        const started = startedDays.get(b.id)
        return started === undefined ? b : { ...b, startedDays: started.map(run => run.day) }
      })
    },
    [work.blocks, nowHour],
  )
  const rawSchedules: readonly CalendarScheduleInput[] = schedulesProp ?? work.schedules ?? []

  const [localMode, setLocalMode] = useState<CalMode>('month')
  const [localLayers, setLocalLayers] = useState<Set<CalendarLayer>>(() => new Set(ALL_CALENDAR_LAYERS))
  const [localProj, setLocalProj] = useState<Set<Id>>(() => new Set())
  const [localWho, setLocalWho] = useState<Set<Id>>(() => new Set())
  const useShared = embedded && ws !== null
  const mode = useShared ? ws.mode : localMode
  const setMode = useShared ? ws.setMode : setLocalMode
  const layers = useShared ? ws.layers : localLayers
  const setLayers = useShared ? ws.setLayers : setLocalLayers
  const proj = useShared ? ws.filters.project : localProj
  const who = useShared ? ws.filters.assignee : localWho
  const setProj = (next: Set<Id>): void => { if (useShared) ws.setFilters(p => ({ ...p, project: next })); else setLocalProj(next) }
  const setWho = (next: Set<Id>): void => { if (useShared) ws.setFilters(p => ({ ...p, assignee: next })); else setLocalWho(next) }

  const [cursor, setCursor] = useState(0)
  const [todayRequests, setTodayRequests] = useState(0)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [railKept, setRailKept] = kit.useRemembered('calendar.rail', true)
  // Where the side column would cover the days, it opens only when asked and is not remembered.
  const rootRef = useRef<HTMLDivElement>(null)
  const covers = useCoveringRail(rootRef)
  const [railShown, setRailShown] = useState(false)
  const railOpen = covers ? railShown : railKept
  const toggleRail = (): void => { if (covers) setRailShown(!railShown); else setRailKept(!railKept) }
  const [peekId, setPeekId] = useState<string | null>(null)
  const [popover, setPopover] = useState<PopoverTarget | null>(null)
  const [editing, setEditing] = useState<{ readonly block: Block; readonly day?: number | undefined } | null>(null)
  const editBlock = editing?.block ?? null
  const setEditBlock = (block: Block | null, day?: number): void => { setEditing(block === null ? null : { block, day }) }
  const [del, setDel] = useState<string[] | null>(null)
  const [cancel, setCancel] = useState<string[] | null>(null)
  const [more, setMore] = useState<null | 'ics' | 'task' | 'milestones' | 'activity' | 'labels'>(null)
  const [msProject, setMsProject] = useState<Id>('')
  const [proposals, setProposals] = useState<Map<Id, SlotProposal>>(() => new Map())
  const [proposalsActive, setProposalsActive] = useState(false)
  const tzShort = useMemo(() => readShortTimeZone(work.locale), [work.locale])

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const start = (): void => {
      setNowHour(readLocalClockHour())
      if (timer === undefined) timer = setInterval(() => { setNowHour(readLocalClockHour()) }, 60_000)
    }
    const stop = (): void => { if (timer !== undefined) { clearInterval(timer); timer = undefined } }
    const onVis = (): void => { if (document.visibilityState === 'hidden') stop(); else start() }
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') start()
    document.addEventListener('visibilitychange', onVis)
    return () => { stop(); document.removeEventListener('visibilitychange', onVis) }
  }, [])

  const sunday = work.weekStartsOnSunday === true
  const weekStart = (off: number): number => weekStartOf(work.today + off, sunday) - work.today
  const stepPeriod = (dir: 1 | -1): void => {
    setPopover(null)
    if (mode === 'month') { setCursor(c => shiftMonth(work.today + c, dir) - work.today); setSelectedDay(null) }
    else setCursor(c => c + dir * (mode === 'week' ? 7 : 1))
  }

  const goToday = (): void => {
    setPopover(null)
    setCursor(0)
    setSelectedDay(null)
    setTodayRequests(n => n + 1)
  }

  const freshBlock = (patch: Partial<Block>): Block => {
    const next = nextFreeStart(nowHour)
    const time = cursor > 0 ? { day: cursor, from: 9, to: 10 } : next
    return { id: 'n-new', title: ['', ''], ...time, who: work.actor, kind: 'focus', ...patch }
  }
  const freshRunBlock = (): Block => {
    const agentIds = new Set(work.people.filter(p => p.kind === 'agent').map(p => p.id))
    const next = tasks.find(x => x.status === 'todo' && x.assignee !== null && agentIds.has(x.assignee))
    const whoId = next?.assignee ?? [...agentIds][0] ?? null
    return freshBlock({ who: whoId, kind: 'run', state: 'planned', ...(next === undefined ? {} : { task: next.id }) })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      const el = e.target instanceof Element ? e.target : null
      if ((el instanceof HTMLElement && el.isContentEditable)
        || el?.closest('input,textarea,select,[contenteditable],[role="dialog"]') != null) return
      const key = e.key.toLowerCase()
      if (key === 'd') { setPopover(null); setMode('day') }
      else if (key === 'w') { setPopover(null); setMode('week') }
      else if (key === 'm') { setPopover(null); setMode('month') }
      else if (key === 't') goToday()
      else if (key === 'n' && !work.readOnly) { e.preventDefault(); setEditBlock(freshBlock({})) }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  })

  const visibleTasks = useMemo(
    () => tasks.filter(x => (proj.size === 0 || proj.has(x.project)) && (who.size === 0 || who.has(x.assignee ?? UNASSIGNED))),
    [tasks, proj, who],
  )
  const projectFilter = (pid: Id): boolean => proj.size === 0 || proj.has(pid)
  const visibleBlocks = useMemo(() => allBlocks.filter((b) => {
    if (b.kind === 'run' ? !layers.has('run') : !layers.has('own')) return false
    if (proj.size > 0) {
      const bp = b.project ?? (b.task === undefined ? undefined : tasksById.get(b.task)?.project)
      if (bp === undefined || !proj.has(bp)) return false
    }
    if (who.size > 0 && !((b.who !== null && who.has(b.who)) || (b.by !== undefined && who.has(b.by)))) return false
    return true
  }), [allBlocks, layers, proj, who, tasksById])

  const rangeBounds = useMemo((): readonly [number, number] => {
    if (mode === 'day') return [cursor, cursor]
    if (mode === 'week') { const wsOff = weekStart(cursor); return [wsOff, wsOff + 6] }
    const d0 = new Date((work.today + cursor) * DAY_MS)
    const first = Math.floor(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), 1) / DAY_MS) - work.today
    return [first - 7, first + 42]
  }, [mode, cursor, work.today, sunday])

  const projectedSchedules = useMemo(
    () => projectScheduleOccurrences(rawSchedules, work.today, rangeBounds[0], rangeBounds[1], s =>
      layers.has('run') && (proj.size === 0 || (s.project !== undefined && proj.has(s.project))) && (who.size === 0 || who.has(s.owner))),
    [rawSchedules, work.today, rangeBounds, layers, proj, who],
  )

  const scheduledTaskIds = useMemo(() => new Set(allBlocks.flatMap(b => (b.task === undefined ? [] : [b.task]))), [allBlocks])
  const openTasks = useMemo(
    () => visibleTasks.filter(x => x.status === 'todo' || x.status === 'progress' || x.status === 'backlog'),
    [visibleTasks],
  )
  const planTasks = useMemo(
    () => [...openTasks.filter(x => !scheduledTaskIds.has(x.id))]
      .sort((a, b) => (a.due ?? 99_999) - (b.due ?? 99_999) || a.prio - b.prio)
      .slice(0, 20),
    [openTasks, scheduledTaskIds],
  )

  const busyDays = useMemo(() => {
    const set = new Set<number>()
    for (let off = rangeBounds[0] - 14; off <= rangeBounds[1] + 14; off += 1) {
      if (visibleBlocks.some(b => blockOccursOn(b, off, work.today))) set.add(off)
    }
    for (const task of visibleTasks) if (task.due !== null && task.status !== 'canceled') set.add(task.due)
    for (const ms of work.milestones) if (projectFilter(ms.project)) set.add(ms.at)
    for (const s of projectedSchedules) set.add(s.day)
    return set
  }, [rangeBounds, visibleBlocks, visibleTasks, work.milestones, work.today, projectedSchedules, proj])

  const createBlockForTask = (task: Task, day: number, from: number, to = from + slotDurationOf(task.est)): void => {
    const assignee = personOf(task.assignee)
    const isRun = assignee?.kind === 'agent'
    const whoName = nm(assignee)
    const title = isRun ? t('cal.run', { who: whoName, p2: task.title[0] }) : t('cal.focus', { p1: task.title[0] })
    void d.act(
      () => actions.createBlock({ title, day, from, to, who: task.assignee ?? work.actor, kind: isRun ? 'run' : 'focus', task: task.id }),
      { ok: isRun ? t('cal.runScheduledFor', { who: whoName }) : t('cal.timeReservedForTheTask') },
    )
  }

  const moveBlock = (blockId: Id, dayOff: number, from?: number, to?: number, resized = false): void => {
    if (!allBlocks.some(b => b.id === blockId)) return
    const okMsg = resized && from !== undefined && to !== undefined
      ? t('cal.resizedTo', { p1: fmtHour(from), p2: fmtHour(to) })
      : from !== undefined ? t('cal.movedTo', { p1: fmtHour(from) }) : t('cal.blockMovedToThisDay')
    void d.act(() => actions.moveBlock({
      id: blockId, day: dayOff, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }),
    }), { ok: okMsg })
  }

  const triggerFindTimes = (): void => {
    const anchor = mode === 'week' ? Math.max(0, weekStart(cursor)) : Math.max(0, cursor)
    const futureScheds = projectScheduleOccurrences(rawSchedules, work.today, anchor, anchor + 14)
    const found = findFreeSlots({
      tasks: planTasks, blocks: allBlocks, schedules: futureScheds, people: work.people,
      actor: work.actor, anchorOffset: anchor, today: work.today, nowHour,
    })
    setProposals(new Map(found.map(p => [p.taskId, p])))
    setProposalsActive(true)
  }

  const acceptProposal = (prop: SlotProposal): void => {
    const task = tasksById.get(prop.taskId)
    if (task !== undefined) createBlockForTask(task, prop.day, prop.from, prop.to)
    setProposals((prev) => { const next = new Map(prev); next.delete(prop.taskId); return next })
  }

  const flipLayer = (k: CalendarLayer): void => {
    const next = new Set(layers); if (next.has(k)) next.delete(k); else next.add(k); setLayers(next)
  }
  const toggleSet = <T,>(s: Set<T>, set: (v: Set<T>) => void, item: T): void => {
    const next = new Set(s); if (next.has(item)) next.delete(item); else next.add(item); set(next)
  }
  const soleProject = proj.size === 1 ? [...proj][0] : undefined
  const emptyWorkspace = tasks.length === 0 && allBlocks.length === 0
    && work.milestones.length === 0 && rawSchedules.filter(s => !s.paused).length === 0
  const periodTitle = mode === 'day'
    ? fmtDate(cursor, { weekday: 'long', month: 'long', day: 'numeric' })
    : fmtDate(cursor, { month: 'long', year: 'numeric' })
  const selectedKey = popover === null ? null : popover.kind === 'schedule'
    ? popover.schedule.id
    : `block:${popover.block.id}:${String(popover.dayOff)}`

  return (
    <div className={useShared ? sharedCss['pj-embed'] : sharedCss['pj-frame']}>
      <div className={sharedCss['pj']} data-ro={work.readOnly || undefined}>
        <div className={sharedCss['pj-main']}>
          <div className={css['calRoot']} ref={rootRef}>
            <CalendarChrome
              useShared={useShared} emptyWorkspace={emptyWorkspace} periodTitle={periodTitle} mode={mode} tzShort={tzShort}
              railOpen={railOpen} activeProjects={activeProjects} proj={proj} who={who} layers={layers}
              onSetMode={(next) => { setPopover(null); setMode(next) }} onStepPeriod={stepPeriod}
              onToday={goToday} onToggleRail={toggleRail}
              onToggleProj={(id) => { toggleSet(proj, setProj, id) }}
              onToggleWho={(id) => { toggleSet(who, setWho, id) }}
              onFlipLayer={flipLayer}
              onClearFilters={() => { setProj(new Set()); setWho(new Set()); setLayers(new Set(ALL_CALENDAR_LAYERS)) }}
              onNewTimeBlock={() => { setEditBlock(freshBlock({})) }} onNewAgentRun={() => { setEditBlock(freshRunBlock()) }}
              onNewTask={() => { setMore('task') }} onOpenMilestones={() => { setMsProject(activeProjects[0]?.id ?? ''); setMore('milestones') }}
              onOpenIcs={() => { setMore('ics') }} onOpenActivity={() => { setMore('activity') }}
            />
            <StateBanners viewer={work.readOnly} offline={work.offline} onRetry={onRetry} />

            {state === 'loading' ? (
              <div className={css['skeletonWrap']} role="status" aria-busy="true" aria-label={t('cal.loading')}>
                <div className={css['skeletonMain']}>
                  <Skeleton height={28} width="38%" />
                  <div className={css['skeletonGrid']}>{Array.from({ length: 7 }, (_, i) => <Skeleton key={i} height="100%" />)}</div>
                </div>
                <div className={css['skeletonRail']}><Skeleton height={168} /><Skeleton height={112} /><Skeleton height={180} /></div>
              </div>
            ) : state === 'error' ? (
              <ErrorState title={t('cal.loadFailed')} desc={t('error.safeDesc')} retryLabel={t('cal.retry')} onRetry={onRetry} />
            ) : (
              <div className={css['calLayout']} data-rail={railOpen ? 'open' : 'closed'}>
                <div className={css['calMain']}>
                  {emptyWorkspace && editBlock === null && (
                    <div className={css['emptyOverlay']}>
                      <div className={css['emptyCard']}>
                        <EmptyState
                          compact
                          illustration="calendar"
                          title={t('cal.nothingOnTheCalendar')}
                          body={t('cal.tasksWithDueDatesAnd')}
                          action={work.readOnly ? undefined : (
                            <Button
                              variant="primary" size="sm" icon={<Plus size={14} />}
                              onClick={() => { setMode('week'); setEditBlock(freshBlock({})) }}
                            >
                              {t('cal.newTimeBlock')}
                            </Button>
                          )}
                        />
                      </div>
                    </div>
                  )}

                  {mode === 'month' ? (
                    <MonthGridView
                      cursor={cursor} selectedDay={selectedDay} hideEmptyAgenda={emptyWorkspace}
                      onSelectDay={(off) => { setSelectedDay(off); setCursor(off) }}
                      onOpenDayView={(off) => { setPopover(null); setCursor(off); setMode('day') }}
                      onAddOnDay={(off) => { setPopover(null); setEditBlock(freshBlock({ day: off, from: 9, to: 10 })) }}
                      blocks={visibleBlocks} schedules={projectedSchedules} tasks={visibleTasks} peekId={peekId}
                      showMilestones={layers.has('milestone')} showDue={layers.has('due')} showRuns={layers.has('run')}
                      projectFilter={projectFilter} onSelectItem={setPopover} onOpenTask={setPeekId}
                      onOpenMilestone={(pid) => { setMsProject(pid); setMore('milestones') }}
                      onMoveTaskDue={(tid, off) => { void d.patch(tid, { due: off }) }}
                      onMoveBlockDay={(bid, off) => { moveBlock(bid, off) }}
                    />
                  ) : (
                    <TimeGridView
                      mode={mode} dayOffsets={mode === 'week' ? Array.from({ length: 7 }, (_, i) => weekStart(cursor) + i) : [cursor]}
                      blocks={visibleBlocks} allBlocks={allBlocks} tasks={visibleTasks} schedules={projectedSchedules}
                      proposals={proposalsActive ? [...proposals.values()] : []}
                      showMilestones={layers.has('milestone')} showDue={layers.has('due')} showRuns={layers.has('run')}
                      projectFilter={projectFilter} nowHour={nowHour} timeZoneShort={tzShort} selectedKey={selectedKey}
                      onSelectDayHeader={(off) => { setPopover(null); setCursor(off); if (mode === 'week') setMode('day') }}
                      onCreateAtSlot={(off, h) => { setPopover(null); setEditBlock(freshBlock({ day: off, from: h, to: h + 1 })) }}
                      onMoveBlock={moveBlock}
                      onDropTaskOnSlot={(tid, off, h) => {
                        const found = tasksById.get(tid)
                        if (found !== undefined) createBlockForTask(found, off, h)
                      }}
                      onAcceptProposal={acceptProposal} onSelectItem={setPopover} onEditBlock={setEditBlock}
                      onOpenTask={setPeekId} onOpenMilestone={(pid) => { setMsProject(pid); setMore('milestones') }}
                    />
                  )}
                </div>

                {railOpen && (
                  <CalendarRail
                    cursor={cursor} todayRequests={todayRequests} mode={mode}
                    onSelectDay={(off) => { setPopover(null); setCursor(off); setSelectedDay(off) }}
                    busyDays={busyDays} layers={layers} onToggleLayer={flipLayer}
                    planTasks={planTasks} totalOpenTasks={openTasks.length}
                    proposals={proposals} proposalsActive={proposalsActive}
                    onFindTimes={triggerFindTimes}
                    onClearProposals={() => { setProposalsActive(false); setProposals(new Map()) }}
                    onAcceptProposal={acceptProposal}
                    onAcceptAllProposals={() => { for (const p of proposals.values()) acceptProposal(p); setProposalsActive(false) }}
                    onDismissProposal={(tid) => { setProposals((prev) => { const next = new Map(prev); next.delete(tid); return next }) }}
                    onOpenTask={setPeekId} onNewTask={() => { setMore('task') }}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        <CalendarOverlays
          useShared={useShared} cursor={cursor} nowHour={nowHour} soleProject={soleProject}
          tasks={tasks} allBlocks={allBlocks} peekId={peekId} popover={popover} editBlock={editBlock} editDay={editing?.day}
          del={del} cancel={cancel} more={more} msProject={msProject} openDoc={openDoc}
          onSetPeekId={setPeekId} onSetPopover={setPopover} onSetEditBlock={setEditBlock}
          onSetDel={setDel} onSetCancel={setCancel} onSetMore={setMore} onSetMsProject={setMsProject}
        />
      </div>
    </div>
  )
}
