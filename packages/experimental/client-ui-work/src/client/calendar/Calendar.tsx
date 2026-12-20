/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Calendar page: due dates, time blocks, agent runs and milestones with layer, project and person filters. */

import { useMemo, useRef, useState } from 'react'
import { CalendarClock, CalendarRange, ChevronDown, Diamond, History, ListChecks, ListFilter, MoreHorizontal, Plus, RefreshCw, TriangleAlert } from 'lucide-react'
import { kit, Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import { ActivityDialog, ApprovalBanners } from '../projects/Activity.tsx'
import { CalendarView, type CalMode } from '../projects/CalendarView.tsx'
import { CancelTaskDialog, MilestonesDialog } from '../projects/Dialogs.tsx'
import { DeleteTaskDialog, NewTaskDialog, taskDrawerMenuItems } from '../projects/Flows.tsx'
import { ManageLabelsDialog } from '../projects/ManageLabels.tsx'
import { Peek } from '../projects/Peek.tsx'
import { projectIcon, Who } from '../projects/parts.tsx'
import { actions, useDo, useL, useName, usePersonOf, useT, useWork, type Id, type Task } from '../projects/model.tsx'
import { ALL_CALENDAR_LAYERS, ProjectToolbar, useProjectWorkspace, type CalendarLayer } from '../projects/Workspace.tsx'
import css from '../projects/projects.module.css'
import { IcsDialog } from './Ics.tsx'

const { IconButton, Menu, Popover, Switch, cx } = kit
type Layer = CalendarLayer
const LAYERS = ALL_CALENDAR_LAYERS

/**
 * The page.
 * @param props.state - load state of the store kinds the page reads.
 * @param props.onRetry - reloads the kinds.
 * @param props.embedded - render inside {@link ProjectWorkspace}, sharing project/assignee filters and portaling toolbar actions.
 * @returns the page element.
 */
export function CalendarPage({ state, onRetry, openDoc, embedded = false }: {
  state: 'loading' | 'error' | 'ready'
  onRetry: () => void
  openDoc?: ((ref: string) => void) | undefined
  embedded?: boolean | undefined
}) {
  const t = useT(); const l = useL(); const d = useDo(); const nm = useName(); const personOf = usePersonOf(); const work = useWork()
  const ws = useProjectWorkspace()
  const tasks = useMemo(() => work.tasks.filter(x => x.archived !== true && x.trashed !== true), [work.tasks])
  const projects = work.projects.filter(p => p.status === 'active')
  const [localMode, setLocalMode] = useState<CalMode>('month')
  const [localLayers, setLocalLayers] = useState<Set<Layer>>(() => new Set(LAYERS))
  const [localProj, setLocalProj] = useState<Set<Id>>(() => new Set())
  const [localWho, setLocalWho] = useState<Set<Id>>(() => new Set())
  const useShared = embedded && ws !== null
  const mode = useShared ? ws.mode : localMode
  const setMode = useShared ? ws.setMode : setLocalMode
  const layers = useShared ? ws.layers : localLayers
  const setLayers = useShared ? ws.setLayers : setLocalLayers
  const proj = useShared ? ws.filters.project : localProj
  const who = useShared ? ws.filters.assignee : localWho
  const setProj = (next: Set<Id>): void => {
    if (useShared) ws.setFilters(prev => ({ ...prev, project: next }))
    else setLocalProj(next)
  }
  const setWho = (next: Set<Id>): void => {
    if (useShared) ws.setFilters(prev => ({ ...prev, assignee: next }))
    else setLocalWho(next)
  }
  const [peekId, setPeekId] = useState<string | null>(null)
  const [del, setDel] = useState<string[] | null>(null)
  const [cancel, setCancel] = useState<string[] | null>(null)
  const [more, setMore] = useState<null | 'ics' | 'task' | 'milestones' | 'activity' | 'labels'>(null)
  const [msProject, setMsProject] = useState<Id>('')
  const [newBlock, setNewBlock] = useState(0)
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLButtonElement>(null)
  const visible = useMemo(() => tasks.filter(x => (proj.size === 0 || proj.has(x.project)) && (who.size === 0 || (x.assignee !== null && who.has(x.assignee)))), [tasks, proj, who])
  const peeked = tasks.find(x => x.id === peekId)
  const ops = useMemo(() => ({
    patch: (id: Id, p: Partial<Task>) => { void d.patch(id, p) },
    open: (id: Id) => { setPeekId(id) },
  }), [d])
  const nOff = LAYERS.filter(k => !layers.has(k)).length
  const n = proj.size + who.size + nOff
  const flip = (k: Layer): void => { const c = new Set(layers); if (c.has(k)) c.delete(k); else c.add(k); setLayers(c) }
  const toggle = <T,>(s: Set<T>, set: (s: Set<T>) => void, v: T): void => { const c = new Set(s); if (c.has(v)) c.delete(v); else c.add(v); set(c) }
  const layerL: Record<Layer, string> = { due: t('cal.dueTasks'), milestone: t('cal.milestones'), own: t('cal.focusAndEvents'), run: t('cal.agentRuns') }
  const emptyAll = tasks.length === 0 && work.blocks.length === 0
  const newDialog = (run: boolean): void => { setMode(m => (m === 'month' ? 'week' : m)); setNewBlock(x => (run ? -(Math.abs(x) + 1) : Math.abs(x) + 1)) }
  const clear = (): void => {
    if (useShared) ws.setFilters(prev => ({ ...prev, project: new Set(), assignee: new Set() }))
    else { setLocalProj(new Set()); setLocalWho(new Set()) }
    setLayers(new Set(LAYERS))
  }

  const controls = (
    <>
      <button ref={filterRef} type="button" data-testid="cal-filter" className={css['pj-plain']} aria-expanded={filterOpen} aria-label={t('cal.filterPeopleProjectAndLayers')} onClick={() => { setFilterOpen(o => !o) }}><ListFilter size={14} />{t('cal.filter')}{n > 0 && <span className={cx(css['c3'], css['tnum'])}>· {n}</span>}</button>
      <Popover anchor={filterRef} open={filterOpen} onClose={() => { setFilterOpen(false) }} role="listbox" width={280} align="end" label={t('cal.filter')}>
        <div className={css['pj-fpanel']}>
          <span className={cx(css['t-caption-m'], css['c3'])}>{t('cal.project')}</span>
          {projects.map(p => <label key={p.id} className={css['pj-fcheck']}><input type="checkbox" checked={proj.has(p.id)} onChange={() => { toggle(proj, setProj, p.id) }} /><kit.I icon={projectIcon(p.id)} size={14} />{l(p.name)}</label>)}
          <span className={cx(css['t-caption-m'], css['c3'])} style={{ paddingTop: 6 }}>{t('cal.people')}</span>
          {work.people.map(p => <label key={p.id} className={css['pj-fcheck']}><input type="checkbox" checked={who.has(p.id)} onChange={() => { toggle(who, setWho, p.id) }} /><Who id={p.id} size={16} />{nm(p)}</label>)}
          <span className={cx(css['t-caption-m'], css['c3'])} style={{ paddingTop: 6 }}>{t('cal.layers')}</span>
          {LAYERS.map(k => <label key={k} className={css['pj-fcheck']}><Switch checked={layers.has(k)} onChange={() => { flip(k) }} label={layerL[k]} />{layerL[k]}</label>)}
          {n > 0 && <Button variant="ghost" size="xs" onClick={clear}>{t('cal.clear')}</Button>}
        </div>
      </Popover>
      <Menu align="end" label={t('cal.more2')} trigger={({ ref, onClick }) => <IconButton ref={ref} icon={MoreHorizontal} size="md" label={t('cal.more2')} onClick={onClick} />}
        items={[
          { id: 'ics', label: t('cal.importAndExport'), icon: CalendarRange, onSelect: () => { setMore('ics') } },
          { id: 'activity', label: t('activityMenu'), icon: History, onSelect: () => { setMore('activity') } },
        ]} />
      {!useShared && <button type="button" className={css['pj-plain']} onClick={() => { work.openProjects?.() }}>{t('cal.openInProjects')}</button>}
      <Menu align="end" width={240} trigger={({ ref, onClick }) => <Button ref={ref} variant="secondary" size="sm" icon={<Plus size={16} />} onClick={onClick}>{t('cal.new')}<ChevronDown size={12} /></Button>}
        items={[
          { id: 'block', label: t('cal.timeBlock'), icon: CalendarClock, onSelect: () => { newDialog(false) } },
          { id: 'run', label: t('cal.scheduleAnAgentRun'), icon: CalendarClock, onSelect: () => { newDialog(true) } },
          { id: 'task', label: t('cal.task2'), icon: ListChecks, onSelect: () => { setMore('task') } },
          { id: 'ms', label: t('cal.milestone'), icon: Diamond, onSelect: () => { setMsProject(projects[0]?.id ?? ''); setMore('milestones') } },
        ]} />
    </>
  )

  return (
    <div className={useShared ? css['pj-embed'] : css['pj-frame']}>
      {useShared && <ProjectToolbar>{controls}</ProjectToolbar>}
      <div className={css['pj']}>
        <div className={css['pj-main']}>
          {!useShared && (
            <div className={css['pj-head']} style={{ minHeight: 48, alignItems: 'center' }}>
              <h1 className={css['pj-sr']}>{t('cal.calendar')}</h1>
              <ApprovalBanners />
              <span className={css['grow']} />
              {controls}
            </div>
          )}
          <div className={css['pj-body']}>
            {state === 'loading' ? (
              <div className={css['pj-pad']} role="status" aria-busy="true" aria-label={t('cal.loading')}>
                {Array.from({ length: 6 }, (_, i) => <div key={i} className={cx(css['row'], css['gap3'])} style={{ height: 52 }}><div className={css['sk']} style={{ width: 56, height: 12 }} /><div className={css['sk']} style={{ width: `${30 + ((i * 23) % 50)}%`, height: 32, borderRadius: 8 }} /></div>)}
              </div>
            ) : state === 'error' ? (
              <div className={css['pj-pad']}><div className={css['banner']} data-v="danger" role="alert"><TriangleAlert size={16} />{t('cal.theCalendarDidNotLoad')}<span className={css['grow']} /><Button size="xs" variant="ghost" icon={<RefreshCw size={14} />} onClick={onRetry}>{t('cal.retry')}</Button></div></div>
            ) : emptyAll && newBlock === 0 ? (
              <EmptyState icon={<CalendarClock size={20} />} title={t('cal.nothingOnTheCalendar')} body={t('cal.tasksWithDueDatesAnd')} />
            ) : (
              <CalendarView key={`${newBlock}`} tasks={visible} ops={ops} peekId={peekId} mode={mode} setMode={setMode} showTray={peekId === null}
                {...(newBlock === 0 ? {} : { initialDialog: newBlock > 0 ? 'new' as const : 'run' as const })}
                onMilestone={(m) => { setMsProject(m.project); setMore('milestones') }}
                milestones={layers.has('milestone')} dueLayer={layers.has('due')}
                blockFilter={b => (b.kind === 'run' ? layers.has('run') : layers.has('own')) && (who.size === 0 || (b.who !== null && who.has(b.who)) || (b.by !== undefined && who.has(b.by)))}
                projectFilter={p => proj.size === 0 || proj.has(p)} />
            )}
          </div>
        </div>
        <kit.OverlayPanel defaultDocked open={peeked !== undefined} onClose={() => { setPeekId(null) }} dockKey="peek.calendar" label={t('taskDetails')}>
          {peeked !== undefined && (
            <Peek key={peeked.id} task={peeked} all={tasks}
              onPatch={p => d.patch(peeked.id, p)} onClose={() => { setPeekId(null) }}
              onNav={() => {}} onOpen={setPeekId}
              menu={taskDrawerMenuItems(peeked, {
                run: () => {
                  const runTitle = `${peeked.id}: ${peeked.title[0]}`
                  void d.act(() => actions.startRun({ agent: peeked.assignee ?? undefined, task: peeked.id, project: peeked.project, title: runTitle }), { ok: t('runStarted') })
                  if (peeked.status === 'todo' || peeked.status === 'backlog') void d.patch(peeked.id, { status: 'progress' })
                },
                dup: () => { void d.create(t('p1Copy', { p1: peeked.title[0] }), { project: peeked.project, status: peeked.status, assignee: peeked.assignee, labels: peeked.labels, prio: peeked.prio, due: peeked.due, start: peeked.start }, { quiet: true }) },
                cancel: () => { setCancel([peeked.id]) },
                archive: () => { void d.act(() => actions.archiveTask({ id: peeked.id }), { ok: t('taskArchived') }) },
                del: () => { setDel([peeked.id]) },
              }, { t, personOf })}
              onManageLabels={() => { setMore('labels') }}
              onMilestones={() => { setMsProject(peeked.project); setMore('milestones') }}
              openDoc={openDoc} />
          )}
        </kit.OverlayPanel>
        {del !== null && <DeleteTaskDialog tasks={tasks.filter(x => del.includes(x.id))} onClose={() => { setDel(null) }}
          onConfirm={() => { void d.remove(del); setPeekId(p => (p !== null && del.includes(p) ? null : p)) }} />}
        {cancel !== null && <CancelTaskDialog tasks={tasks.filter(x => cancel.includes(x.id))} onClose={() => { setCancel(null) }} />}
        {more === 'ics' && <IcsDialog onClose={() => { setMore(null) }} />}
        {more === 'milestones' && <MilestonesDialog project={msProject} onClose={() => { setMore(null) }} />}
        {more === 'activity' && <ActivityDialog onClose={() => { setMore(null) }} onOpenTask={(id) => { setPeekId(id) }} />}
        {more === 'labels' && <ManageLabelsDialog onClose={() => { setMore(null) }} onShow={() => { work.openProjects?.() }} />}
        {more === 'task' && <NewTaskDialog preset={{ due: 1 }} onClose={() => { setMore(null) }} onCreate={(title, def) => { void d.create(title, def, { onId: setPeekId }) }} />}
        {d.node}
      </div>
    </div>
  )
}
