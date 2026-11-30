/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Calendar page: due dates, time blocks, agent runs and milestones with layer, project and person filters. */

import { useMemo, useRef, useState } from 'react'
import { CalendarClock, CalendarRange, ChevronDown, Diamond, ListChecks, ListFilter, MoreHorizontal, Plus, RefreshCw, TriangleAlert } from 'lucide-react'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import { CalendarView, type CalMode } from '../projects/CalendarView.tsx'
import { NewTaskDialog } from '../projects/Flows.tsx'
import type { Ops } from '../projects/ListView.tsx'
import { G } from '../projects/icons.tsx'
import { Who } from '../projects/parts.tsx'
import { useDo, useL, useName, useT, useWork, type Id } from '../projects/model.tsx'
import css from '../projects/projects.module.css'
import { IcsDialog } from './Ics.tsx'

const { Button, EmptyState, IconButton, Menu, Popover, Switch, cx } = lab
type Layer = 'due' | 'milestone' | 'own' | 'run'
const LAYERS: readonly Layer[] = ['due', 'milestone', 'own', 'run']

/**
 * The page.
 * @param props.state - load state of the store kinds the page reads.
 * @param props.onRetry - reloads the kinds.
 * @returns the page element.
 */
export function CalendarPage({ state, onRetry }: { state: 'loading' | 'error' | 'ready'; onRetry: () => void }) {
  const t = useT(); const l = useL(); const d = useDo(); const nm = useName(); const work = useWork()
  const tasks = useMemo(() => work.tasks.filter(x => x.archived !== true && x.trashed !== true), [work.tasks])
  const projects = work.projects.filter(p => p.status === 'active')
  const [mode, setMode] = useState<CalMode>('month')
  const [layers, setLayers] = useState<Set<Layer>>(() => new Set(LAYERS))
  const [proj, setProj] = useState<Set<Id>>(() => new Set())
  const [who, setWho] = useState<Set<Id>>(() => new Set())
  const [peekId, setPeekId] = useState<string | null>(null)
  const [more, setMore] = useState<null | 'ics' | 'task'>(null)
  const [newBlock, setNewBlock] = useState(0)
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLButtonElement>(null)
  const visible = useMemo(() => tasks.filter(x => (proj.size === 0 || proj.has(x.project)) && (who.size === 0 || (x.assignee !== null && who.has(x.assignee)))), [tasks, proj, who])
  const ops: Ops = useMemo(() => ({
    patch: (id, p) => { void d.patch(id, p) }, patchMany: (ids, p) => { d.patchMany(ids, p) },
    remove: (ids) => { void d.remove(ids) }, add: (title, def) => { void d.create(title, def) }, open: (id) => { setPeekId(id) },
    askDelete: (ids) => { void d.remove(ids) },
  }), [d])
  const nOff = LAYERS.filter(k => !layers.has(k)).length
  const n = proj.size + who.size + nOff
  const flip = (k: Layer): void => { const c = new Set(layers); if (c.has(k)) c.delete(k); else c.add(k); setLayers(c) }
  const toggle = <T,>(s: Set<T>, set: (s: Set<T>) => void, v: T): void => { const c = new Set(s); if (c.has(v)) c.delete(v); else c.add(v); set(c) }
  const layerL: Record<Layer, string> = { due: t('cal.dueTasks'), milestone: t('cal.milestones'), own: t('cal.focusAndEvents'), run: t('cal.agentRuns') }
  const emptyAll = tasks.length === 0 && work.blocks.length === 0
  const newDialog = (run: boolean): void => { setMode(m => (m === 'month' ? 'week' : m)); setNewBlock(x => (run ? -(Math.abs(x) + 1) : Math.abs(x) + 1)) }
  const clear = (): void => { setProj(new Set()); setWho(new Set()); setLayers(new Set(LAYERS)) }

  return (
    <div className={css['pj-frame']}>
      <div className={css['pj']}>
        <div className={css['pj-main']}>
          <div className={css['pj-head']} style={{ minHeight: 48, alignItems: 'center' }}>
            <h1 className={css['pj-sr']}>{t('cal.calendar')}</h1>
            <span className={css['grow']} />
            <button ref={filterRef} type="button" data-testid="cal-filter" className={css['pj-plain']} aria-expanded={filterOpen} aria-label={t('cal.filterPeopleProjectAndLayers')} onClick={() => { setFilterOpen(o => !o) }}><ListFilter size={14} />{t('cal.filter')}{n > 0 && <span className={cx(css['c3'], css['tnum'])}>· {n}</span>}</button>
            <Popover anchor={filterRef} open={filterOpen} onClose={() => { setFilterOpen(false) }} role="listbox" width={280} align="end" label={t('cal.filter')}>
              <div className={css['pj-fpanel']}>
                <span className={cx(css['t-caption-m'], css['c3'])}>{t('cal.project')}</span>
                {projects.map(p => <label key={p.id} className={css['pj-fcheck']}><input type="checkbox" checked={proj.has(p.id)} onChange={() => { toggle(proj, setProj, p.id) }} /><G.folder size={14} />{l(p.name)}</label>)}
                <span className={cx(css['t-caption-m'], css['c3'])} style={{ paddingTop: 6 }}>{t('cal.people')}</span>
                {work.people.map(p => <label key={p.id} className={css['pj-fcheck']}><input type="checkbox" checked={who.has(p.id)} onChange={() => { toggle(who, setWho, p.id) }} /><Who id={p.id} size={16} />{nm(p)}</label>)}
                <span className={cx(css['t-caption-m'], css['c3'])} style={{ paddingTop: 6 }}>{t('cal.layers')}</span>
                {LAYERS.map(k => <label key={k} className={css['pj-fcheck']}><Switch checked={layers.has(k)} onChange={() => { flip(k) }} label={layerL[k]} />{layerL[k]}</label>)}
                {n > 0 && <Button v="ghost" size="xs" onClick={clear}>{t('cal.clear')}</Button>}
              </div>
            </Popover>
            <Menu align="end" label={t('cal.more2')} trigger={({ ref, onClick }) => <IconButton ref={ref} icon={MoreHorizontal} size="md" label={t('cal.more2')} onClick={onClick} />}
              items={[{ id: 'ics', label: t('cal.importAndExport'), icon: CalendarRange, onSelect: () => { setMore('ics') } }]} />
            <a className={css['pj-plain']} href="#/projects" style={{ textDecoration: 'none' }}>{t('cal.openInProjects')}</a>
            <Menu align="end" width={240} trigger={({ ref, onClick }) => <Button ref={ref} v="secondary" size="sm" icon={Plus} onClick={onClick}>{t('cal.new')}<ChevronDown size={12} /></Button>}
              items={[
                { id: 'block', label: t('cal.timeBlock'), icon: CalendarClock, onSelect: () => { newDialog(false) } },
                { id: 'run', label: t('cal.scheduleAnAgentRun'), icon: CalendarClock, onSelect: () => { newDialog(true) } },
                { id: 'task', label: t('cal.task2'), icon: ListChecks, onSelect: () => { setMore('task') } },
                { id: 'ms', label: t('cal.milestone'), icon: Diamond, onSelect: () => { /* milestone dialog lands with the projects dialogs */ } },
              ]} />
          </div>
          <div className={css['pj-body']}>
            {state === 'loading' ? (
              <div className={css['pj-pad']} role="status" aria-busy="true" aria-label={t('cal.loading')}>
                {Array.from({ length: 6 }, (_, i) => <div key={i} className={cx(css['row'], css['gap3'])} style={{ height: 52 }}><div className={css['sk']} style={{ width: 56, height: 12 }} /><div className={css['sk']} style={{ width: `${30 + ((i * 23) % 50)}%`, height: 32, borderRadius: 8 }} /></div>)}
              </div>
            ) : state === 'error' ? (
              <div className={css['pj-pad']}><div className={css['banner']} data-v="danger" role="alert"><TriangleAlert size={16} />{t('cal.theCalendarDidNotLoad')}<span className={css['grow']} /><Button size="xs" v="ghost" icon={RefreshCw} onClick={onRetry}>{t('cal.retry')}</Button></div></div>
            ) : emptyAll && newBlock === 0 ? (
              <EmptyState icon={CalendarClock} title={t('cal.nothingOnTheCalendar')} desc={t('cal.tasksWithDueDatesAnd')} action={<Button v="primary" icon={Plus} onClick={() => { newDialog(false) }}>{t('cal.newTimeBlock3')}</Button>} />
            ) : (
              <CalendarView key={`${newBlock}`} tasks={visible} ops={ops} peekId={peekId} mode={mode} setMode={setMode} showTray={peekId === null}
                {...(newBlock === 0 ? {} : { initialDialog: newBlock > 0 ? 'new' as const : 'run' as const })}
                milestones={layers.has('milestone')} dueLayer={layers.has('due')}
                blockFilter={b => (b.kind === 'run' ? layers.has('run') : layers.has('own')) && (who.size === 0 || (b.who !== null && who.has(b.who)) || (b.by !== undefined && who.has(b.by)))}
                projectFilter={p => proj.size === 0 || proj.has(p)} />
            )}
          </div>
        </div>
        {more === 'ics' && <IcsDialog onClose={() => { setMore(null) }} />}
        {more === 'task' && <NewTaskDialog preset={{ due: 1 }} onClose={() => { setMore(null) }} onCreate={(title, def) => { void d.create(title, def, { onId: setPeekId }) }} />}
        {d.node}
      </div>
    </div>
  )
}
