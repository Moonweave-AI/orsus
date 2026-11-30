/** Projects & tasks page: Tasks and Projects tabs, saved views, filters, list, board and timeline layouts, and the create dialogs. */

import { useEffect, useMemo, useState } from 'react'
import { Bookmark, CalendarDays, Search, TriangleAlert } from 'lucide-react'
import { Dialog, QuietField, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { BoardView } from './BoardView.tsx'
import { FilterChips, applyFilters, emptyFilters, filterCount, type FKey, type Filters } from './Filters.tsx'
import { DeleteTaskDialog, NewProjectDialog, NewTaskDialog, taskMenuItems } from './Flows.tsx'
import { ListView, type GroupBy, type Ops } from './ListView.tsx'
import { ProjectCards } from './ProjectCards.tsx'
import { TimelineView } from './TimelineView.tsx'
import { actions, useDo, useName, usePersonOf, useT, useWork, type SavedView, type Task } from './model.tsx'
import { useFmtDate } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = lab
type View = 'list' | 'board' | 'timeline'
type Phase = 'ok' | 'loading' | 'empty' | 'error'

interface Layout { view: View; by: string; filters: Record<string, string[]>; q: string }

const layoutOf = (v: SavedView): Layout => ({ view: v.layout === 'board' || v.layout === 'timeline' ? v.layout : 'list', by: v.group ?? 'status', filters: v.filters ?? {}, q: v.q ?? '' })

/**
 * The page.
 * @param props.state - load state of the store kinds the page reads.
 * @param props.onRetry - reloads the kinds.
 * @returns the page element.
 */
export function ProjectsPage({ state, onRetry }: { state: 'loading' | 'error' | 'ready'; onRetry: () => void }) {
  const t = useT(); const work = useWork(); const d = useDo(); const name = useName(); const personOf = usePersonOf(); const fmt =
    useFmtDate()
  const tasks = useMemo(() => work.tasks.filter(x => x.archived !== true && x.trashed !== true), [work.tasks])
  const projects = work.projects.filter(p => p.status !== 'trashed')
  const [tab, setTab] = useState<'tasks' | 'projects'>('tasks')
  const [view, setView] = useState<View>('list')
  const [zoom, setZoom] = useState<'week' | 'month'>('week')
  const [by, setBy] = useState<GroupBy>('status')
  const [activeView, setActiveView] = useState<string | null>(null)
  const [filters, setFilters] = useState<Filters>(emptyFilters)
  const [q, setQ] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [peekId, setPeekId] = useState<string | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [composing, setComposing] = useState<string | null>(null)
  const [dlg, setDlg] = useState<'task' | 'project' | 'saveview' | null>(null)
  const [del, setDel] = useState<string[] | null>(null)
  const empty = tasks.length === 0
  const phase: Phase = state === 'loading' ? 'loading' : state === 'error' ? 'error' : empty ? 'empty' : 'ok'
  const visible = useMemo(() => applyFilters(tasks, filters, q), [tasks, filters, q])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,[contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() === 'c' && tab === 'tasks' && view === 'board') { e.preventDefault(); setComposing('todo') }
    }
    window.addEventListener('keydown', on)
    return () => { window.removeEventListener('keydown', on) }
  }, [tab, view])

  const ops: Ops = useMemo(() => ({
    patch: (id, p) => { void d.patch(id, p) },
    patchMany: (ids, p) => { d.patchMany(ids, p) },
    remove: (ids) => { void d.remove(ids); setPeekId(p => (p !== null && ids.includes(p) ? null : p)) },
    add: (title, def) => { void d.create(title, def, { quiet: true }) },
    open: (id) => { setPeekId(id) },
    askDelete: (ids) => { setDel(ids) },
  }), [d])

  const toRecord = (f: Filters) => Object.fromEntries((Object.keys(f) as FKey[]).filter(k => f[k].size > 0).map(k => [k, [...f[k]]]))
  const cur: Layout = { view, by, filters: toRecord(filters), q }
  const applyView = (v: SavedView) => {
    const layout = layoutOf(v)
    setView(layout.view); setBy(layout.by as GroupBy)
    const next = emptyFilters()
    for (const key of Object.keys(layout.filters) as FKey[]) for (const id of layout.filters[key] ?? []) next[key]?.add(id)
    setFilters(next); setQ(layout.q); setActiveView(v.id); setSel(new Set())
  }
  const current = work.views.find(v => v.id === activeView)
  const modified = current !== undefined && JSON.stringify(layoutOf(current)) !== JSON.stringify(cur)
  const menuCtx = { t, fmt, people: work.people, projects: work.projects.filter(p => p.status === 'active'), name, labels: work.labels, personOf }
  const taskMenu = (x: Task): lab.MenuEntry[] => taskMenuItems(x, {
    patch: (p) => { ops.patch(x.id, p) }, open: () => { setPeekId(x.id) }, run: () => { setPeekId(x.id) }, del: () => { setDel([x.id]) },
    dup: () => { ops.add(t('p1Copy', { p1: x.title[0] }), { project: x.project, status: x.status, assignee: x.assignee, labels: x.labels, prio: x.prio, due: x.due, start: x.start }) },
    archive: () => { void d.act(() => actions.archiveTask({ id: x.id }), { ok: t('taskArchived') }) },
  }, menuCtx)
  const rowMenu = (target: HTMLElement): lab.MenuEntry[] => {
    const id = target.closest('[data-row]')?.getAttribute('data-row')
    const x = id === null || id === undefined ? undefined : tasks.find(y => y.id === id)
    if (x === undefined) return [{ id: 'new', label: t('newTask'), icon: G.plus, shortcut: 'C', onSelect: () => { setDlg('task') } }]
    return taskMenu(x)
  }
  const layouts = [
    { id: 'list' as const, label: t('list'), icon: G.list }, { id: 'board' as const, label: t('board'), icon: G.columns }, { id: 'timeline' as const, label: t('timeline'), icon: G.gantt },
  ]
  const groupOpts = [{ id: 'status', label: t('status') }, { id: 'assignee', label: t('assignee') }, { id: 'project', label: t('project') }, { id: 'priority', label: t('priority') }]
  const open = tasks.filter(x => x.status !== 'done' && x.status !== 'canceled').length

  const viewsMenu = (
    <lab.Menu label={t('views')} width={260}
      trigger={({ ref, onClick, open: isOpen }) => (
        <button ref={ref} type="button" className={css['pj-chipadd']} aria-expanded={isOpen} onClick={onClick}><Bookmark size={14} />{current === undefined ? t('views') : current.name[0]}{modified && <span className={css['c3']}>· {t('modified')}</span>}</button>
      )}
      items={[
        ...work.views.map((v):
        lab.MenuEntry => ({ id: v.id, label: v.name[0], checked: v.id === activeView, onSelect: () => { applyView(v) } })),
        ...(work.views.length > 0 ? [{ type: 'sep' } as const] : []),
        ...(modified && current !== undefined ? [
          { id: 'update', label: t('updateViewWithCurrentSettings'), onSelect: () => { void d.act(() => actions.updateView({ id: current.id, patch: { layout: cur.view, group: cur.by, filters: cur.filters, q: cur.q } }), { ok: t('viewUpdated') }) } },
          { id: 'reset', label: t('resetToSavedView'), onSelect: () => { applyView(current) } },
        ] : []),
        ...(view === 'list' ? [{ type: 'sep' } as const, ...groupOpts.map((g): lab.MenuEntry => ({ id: `g-${g.id}`, label: t('groupByP1', { p1: g.label }), checked: by === g.id, onSelect: () => { setBy(g.id as GroupBy); setSel(new Set()) } })), { type: 'sep' } as const] : []),
        { id: 'save', label: t('saveCurrentView'), onSelect: () => { setDlg('saveview') } },
        ...(activeView === null ? [] : [{ id: 'none', label: t('leaveView'), onSelect: () => { setActiveView(null); setFilters(emptyFilters()); setQ('') } }]),
      ]} />
  )

  return (
    <div className={css['pj-frame']}>
      <div className={css['pj']}>
        <div className={css['pj-main']}>
          <div className={css['pj-head']}>
            <div role="tablist" style={{ display: 'flex', alignItems: 'stretch' }}>
              <button type="button" className={css['pj-tabbtn']} role="tab" aria-selected={tab === 'tasks'} onClick={() => { setTab('tasks') }}>{t('tab.tasks')}<span className={css['pj-tabcount']}>{open}</span></button>
              <button type="button" className={css['pj-tabbtn']} data-testid="pj-tab-projects" role="tab" aria-selected={tab === 'projects'} onClick={() => { setTab('projects') }}>{t('projects')}<span className={css['pj-tabcount']}>{projects.length}</span></button>
            </div>
            <span className={css['grow']} />
            {tab === 'tasks' ? (
              <>
                <a className={css['pj-plain']} href="#/calendar" style={{ alignSelf: 'center', textDecoration: 'none' }}><CalendarDays size={14} />{t('openInCalendar')}</a>
                <div style={{ alignSelf: 'center' }}><lab.Segmented collapse items={layouts} value={view} onChange={(v) => { setView(v); setComposing(null) }} /></div>
                <div style={{ alignSelf: 'center' }}><lab.Button v={empty ? 'secondary' : 'primary'} size="sm" icon={G.plus} kbd="C" onClick={() => { setDlg('task') }}>{t('newTask')}</lab.Button></div>
              </>
            ) : <div style={{ alignSelf: 'center' }}><lab.Button v="primary" size="sm" icon={G.plus} onClick={() => { setDlg('project') }}>{t('newProject')}</lab.Button></div>}
          </div>
          {tab === 'tasks' && !empty && phase !== 'loading' && (
            <div className={css['pj-bar']}>
              {viewsMenu}<FilterChips tasks={tasks} filters={filters} setFilters={setFilters} />
              <span className={css['grow']} />
              {searchOpen || q !== ''
                ? <label className={css['pj-search']}><Search size={14} /><input autoFocus value={q} onChange={(e) => { setQ(e.target.value) }} onBlur={() => { if (q === '') setSearchOpen(false) }} placeholder={t('searchTasks')} aria-label={t('searchTasks')} /></label>
                : <lab.IconButton icon={G.search} size="md" label={t('searchTasks')} onClick={() => { setSearchOpen(true) }} />}
              {view === 'timeline' && <lab.Segmented collapse value={zoom} onChange={setZoom} items={[{ id: 'week', label: t('weeks') }, { id: 'month', label: t('months') }]} />}
            </div>
          )}
          <lab.ContextMenu width={240} items={rowMenu}>
            <div className={css['pj-body']}>
              {tab === 'projects' ? <div className={css['pj-scroll']}><ProjectCards tasks={tasks} onEdit={() => { /* project settings dialog is not part of this page yet */ }} onMilestones={() => { /* milestones dialog is not part of this page yet */ }} onOpen={(p) => { setTab('tasks'); setFilters({ ...emptyFilters(), project: new Set([p.id]) }) }} /></div>
                : phase === 'loading' ? <SkeletonRows />
                  : phase === 'error' ? (
                    <div className={css['pj-pad']}><div className={css['banner']} data-v="danger" role="alert"><TriangleAlert size={16} />{t('tasksDidNotLoadThe')}<span className={css['grow']} /><lab.Button size="xs" v="ghost" icon={G.refresh} onClick={onRetry}>{t('retry')}</lab.Button></div></div>
                  ) : empty ? (
                    <lab.EmptyState icon={G.listChecks} title={t('noTasksYet')} desc={t('writeDownOneThingTo')} action={<lab.Button v="primary" icon={G.plus} onClick={() => { setDlg('task') }}>{t('newTask')}</lab.Button>} />
                  ) : visible.length === 0 ? (
                    <lab.EmptyState icon={G.search} title={t('noTasksMatch')} desc={t('loosenTheFiltersOrClear')} action={<lab.Button onClick={() => { setFilters(emptyFilters()); setQ('') }}>{t('clearFilters')}</lab.Button>} />
                  ) : view === 'list' ? <ListView tasks={visible} by={by} ops={ops} peekId={peekId} sel={sel} setSel={setSel} composing={composing} setComposing={setComposing} total={tasks.length} />
                    : view === 'board' ? <div className={cx(css['pj-scroll'], css['pj-scroll-x'])}><BoardView tasks={visible} ops={ops} peekId={peekId} composing={composing} setComposing={setComposing} /></div>
                      : <TimelineView tasks={visible} ops={ops} peekId={peekId} zoom={zoom} />}
            </div>
          </lab.ContextMenu>
        </div>
        {dlg === 'task' && <NewTaskDialog onClose={() => { setDlg(null) }} onCreate={(title, def) => { void d.create(title, def, { onId: setPeekId }) }} />}
        {dlg === 'project' && <NewProjectDialog onClose={() => { setDlg(null) }} onCreate={(p) => { void d.act(() => actions.createProject({ ...p }), { ok: t('createdProjectP1', { p1: p.name }) }).then((r) => { if (r.ok) setTab('projects') }) }} />}
        {dlg === 'saveview' && <SaveViewDialog draft={cur} onClose={() => { setDlg(null) }} onSaved={setActiveView} />}
        {del !== null && <DeleteTaskDialog tasks={tasks.filter(x => del.includes(x.id))} onClose={() => { setDel(null) }}
          onConfirm={() => { void d.remove(del); setPeekId(p => (p !== null && del.includes(p) ? null : p)) }} />}
        {d.node}
        <span hidden>{filterCount(filters)}</span>
      </div>
    </div>
  )
}

function SaveViewDialog({ draft, onClose, onSaved }: { draft: Layout; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useT(); const d = useDo()
  const [name, setName] = useState('')
  const save = () => {
    if (name.trim() === '') return
    void d.act(() => actions.createView({ name: name.trim(), layout: draft.view, group: draft.by, filters: draft.filters, q: draft.q, filter: { labels: [] } }), { ok: t('viewSaved'), onOk: (r) => { if (typeof r.value === 'string') onSaved(r.value) } })
    onClose()
  }
  return (
    <Dialog title={t('saveCurrentView2')} size="sm" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      footer={<><lab.Button v="ghost" onClick={onClose}>{t('cancel')}</lab.Button><lab.Button v="primary" disabled={name.trim() === ''} onClick={save}>{t('save')}</lab.Button></>}>
      <QuietField value={name} onChange={setName} label={t('viewName')} placeholder={t('viewName')} autoFocus />
    </Dialog>
  )
}

function SkeletonRows() {
  const t = useT()
  return (
    <div className={css['pj-pad']} role="status" aria-busy="true" aria-label={t('loading.label')}>
      {[5, 3, 4].map((n, g) => (
        <div key={g} style={{ marginBottom: 20 }}>
          <div className={cx(css['row'], css['gap2'])} style={{ height: 34 }}><div className={css['sk']} style={{ width: 16, height: 16, borderRadius: 8 }} /><div className={css['sk']} style={{ width: 90 + g * 20, height: 12 }} /></div>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className={cx(css['row'], css['gap3'])} style={{ height: 36 }}>
              <div className={css['sk']} style={{ width: 16, height: 16, borderRadius: 4 }} /><div className={css['sk']} style={{ width: 52, height: 10 }} /><div className={css['sk']} style={{ width: 16, height: 16, borderRadius: 8 }} />
              <div className={css['sk']} style={{ width: `${34 + ((i * 17 + g * 11) % 30)}%`, height: 12 }} /><span className={css['grow']} /><div className={css['sk']} style={{ width: 44, height: 10 }} /><div className={css['sk']} style={{ width: 20, height: 20, borderRadius: 10 }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
