/**
 * Projects & tasks (C4, C6 reference screen): filterable list / board, task composer (/work/new),
 * task peek (/work/task/:id) and trash (/work/trash). Pattern for domain builders: Page + FilterBar + StateGate +
 * peek Sheet driven by the route, every mutation through `actions.*`, errors through `reportError`, deletes through `toastUndo`.
 */
import { useMemo } from 'react'
import { Button, EmptyState, FilterBar, IconPlus, IconRestore, IconTrash, ListRow, Select, SkeletonRows, Tabs, confirm, toast, type FilterChip } from '../../ds/index.ts'
import { ViewSwitch } from './parts.tsx'
import { actions, usePeople, useStore } from '../../store/index.ts'
import { loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { useInSidePeek } from '../../app/sidePanelCoordinator.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { effStatus, reportError, useWorkTasks, workHref } from './model.ts'
import { BoardView } from './BoardView.tsx'
import { CalendarView } from './CalendarView.tsx'
import { ListView, type GroupBy } from './ListView.tsx'
import { TimelineView } from './TimelineView.tsx'
import { WorkloadView } from './WorkloadView.tsx'
import { TaskComposer } from './TaskComposer.tsx'
import { TaskPeek, TaskPeekInline } from './TaskPeek.tsx'
import './i18n.ts'
import './i18n2.ts'
import './i18n3.ts'
import css from './work.module.css'

type FilterId = 'all' | 'mine' | 'review' | 'active' | 'done'

function TrashView() {
  const t = useT()
  const lang = useLang()
  const { trashed } = useWorkTasks()
  const act = async (fn: () => Promise<unknown>, ok: string): Promise<void> => { try { await fn(); toast({ title: ok, tone: 'success' }) } catch (e) { reportError(e) } }
  if (trashed.length === 0) return <EmptyState illustration="inbox-zero" title={t('work.empty.trash')} body={t('work.empty.trashBody')} primary={<Button onClick={() => { navigate(ROUTES.work) }}>{t('work.backToList')}</Button>} />
  return (
    <div className={css.trashCard}>
      {trashed.map((x) => (
        <ListRow key={x.id} title={<span className={css.rowTitle}>{loc(x.title, lang)}</span>} subtitle={<span className={css.rowSub}><code>{x.key}</code> · {t('work.deletedAgo', { when: relativeTime(x.deletedAt ?? Date.now()) })}</span>}
          trailing={<span className={css.rowTrail}>
            <Button size="sm" variant="ghost" icon={<IconRestore size={14} />} onClick={() => { void act(() => actions.space.untrashTask(x.id), t('work.restoredTask', { key: x.key })) }}>{t('work.restore')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { void confirm({ title: t('work.delete.title'), body: t('work.delete.body', { title: loc(x.title, lang) }), confirmLabel: t('work.delete.confirm'), tone: 'danger', holdToConfirm: true }).then((ok) => { if (ok) void act(() => actions.space.purgeTask(x.id), t('work.purged')) }) }}>{t('work.purge')}</Button>
          </span>} />
      ))}
    </div>
  )
}

export type WorkTab = 'tasks' | 'projects'
/** Tasks / Projects switch shown under the page title of both work pages. */
export function WorkTabs({ value }: { value: WorkTab }) {
  const t = useT()
  return <Tabs value={value} label={t('work.title')} onChange={(v) => { navigate(v === 'tasks' ? ROUTES.work : ROUTES.work + '/projects') }} items={[{ value: 'tasks', label: t('work.tab.tasks') }, { value: 'projects', label: t('work.tab.projects') }]} />
}

type View = 'list' | 'board' | 'timeline' | 'workload' | 'calendar'
const VIEWS: View[] = ['list', 'board', 'timeline', 'workload', 'calendar']

export function WorkScreen({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const inPeek = useInSidePeek()
  const mode: 'list' | 'new' | 'peek' | 'trash' = params['id'] ? 'peek' : location.hash.includes('/work/new') ? 'new' : location.hash.includes('/work/trash') ? 'trash' : 'list'
  if (inPeek && params['id']) {
    return <TaskPeekInline taskId={params['id']} />
  }
  const { live, trashed } = useWorkTasks()
  const meId = useStore((s) => s.meId)
  const people = usePeople()
  const projects = useStore((s) => s.c.projects.filter((p) => !p.deletedAt))
  const search = query.get('q') ?? ''
  const setSearch = (v: string): void => { setQuery('q', v || null, { replace: true }) }
  const filter = (query.get('filter') ?? 'all') as FilterId
  const qv = query.get('view') as View | null
  const view: View = qv && VIEWS.includes(qv) ? qv : 'list'
  const groupBy = (query.get('group') ?? 'status') as GroupBy
  const projectId = query.get('project') ?? ''
  const assignee = query.get('assignee') ?? ''
  const base = useMemo(
    () =>
      live.filter(
        (x) =>
          (!projectId || x.projectId === projectId) &&
          (!assignee || (assignee === 'none' ? !x.assigneeId : x.assigneeId === assignee)),
      ),
    [live, projectId, assignee],
  )
  const counts: Record<FilterId, number> = useMemo(() => ({ all: base.length, mine: base.filter((x) => x.assigneeId === meId).length, review: base.filter((x) => effStatus(x) === 'review').length, active: base.filter((x) => effStatus(x) === 'doing').length, done: base.filter((x) => effStatus(x) === 'done').length }), [base, meId])
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return base.filter((x) => (filter === 'all' || (filter === 'mine' && x.assigneeId === meId) || (filter === 'review' && effStatus(x) === 'review') || (filter === 'active' && effStatus(x) === 'doing') || (filter === 'done' && effStatus(x) === 'done')) && (!q || loc(x.title, lang).toLowerCase().includes(q) || x.key.toLowerCase().includes(q)))
  }, [base, filter, search, meId, lang])
  const open = live.filter((x) => { const s = effStatus(x); return s !== 'done' && s !== 'cancelled' }).length
  const filters: FilterChip[] = (['all', 'mine', 'review', 'active', 'done'] as const).map((id) => ({ id, label: t(`work.filter.${id}`), count: counts[id] }))
  const filtering = filter !== 'all' || search !== '' || projectId !== '' || assignee !== ''
  const clear = (): void => { navigate(ROUTES.work + (view !== 'list' ? `?view=${view}` : '')) }
  const inTrash = mode === 'trash'
  const projectOptions = [{ value: '', label: t('work.allProjects') }, ...projects.map((p) => ({ value: p.id, label: loc(p.name, lang) }))]
  const personOptions = [{ value: '', label: t('work.allPeople') }, { value: 'none', label: t('common.unassigned') }, ...people.map((p) => ({ value: p.id, label: loc(p.name, lang) }))]
  return (
    <Page
      title={inTrash ? t('work.title.trash') : t('work.title')}
      subtitle={inTrash ? (trashed.length > 0 ? t('work.empty.trashBody') : undefined) : t('work.subtitle', { tasks: open, projects: projects.filter((p) => !p.archivedAt).length })}
      breadcrumb={inTrash ? [{ label: t('work.title'), onClick: () => { navigate(ROUTES.work) } }, { label: t('work.title.trash') }] : undefined as never}
      tabs={inTrash ? undefined : <WorkTabs value="tasks" />}
      actions={inTrash ? undefined : <>
        <Button variant="ghost" icon={<IconTrash size={14} />} onClick={() => { navigate(ROUTES.work + '/trash') }}>{t('work.trashCount', { n: trashed.length })}</Button>
        <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(workHref(ROUTES.work + '/new')) }}>{t('work.newTask')}</Button>
      </>}>
      {inTrash ? <StateGate empty={<EmptyState illustration="inbox-zero" title={t('work.empty.trash')} body={t('work.empty.trashBody')} />} isEmpty={trashed.length === 0} onRetry={() => { void 0 }}><TrashView /></StateGate> : (
        <>
          <FilterBar filters={filters} value={filter} onChange={(id) => { setQuery('filter', id === 'all' ? null : id, { replace: true }) }}
            search={{ value: search, onChange: setSearch, placeholder: t('work.search') }}
            primary={<ViewSwitch label={t('work.viewLabel')} value={view} onChange={(v) => { setQuery('view', v === 'list' ? null : v, { replace: true }) }} options={VIEWS.map((v) => ({ value: v, label: t(`work.view.${v}`) }))} />} />
          <div className={css.scopeRow}>
            <Select className={css.filterMenu} aria-label={t('work.project')} value={projectId} onChange={(v) => { setQuery('project', v || null, { replace: true }) }} options={projectOptions} />
            <Select className={css.filterMenu} aria-label={t('work.composer.assignee')} value={assignee} onChange={(v) => { setQuery('assignee', v || null, { replace: true }) }} options={personOptions} />
            {view === 'list' && <Select className={css.filterMenu} aria-label={t('work.groupBy')} value={groupBy} onChange={(v) => { setQuery('group', v === 'status' ? null : v, { replace: true }) }} options={(['status', 'project', 'assignee', 'priority'] as const).map((g) => ({ value: g, label: t('work.groupBy.' + g) }))} />}
          </div>
          <StateGate isEmpty={live.length === 0}
            skeleton={<div className={css.listCard}><SkeletonRows rows={8} avatar label={t('common.loading')} /></div>}
            empty={<EmptyState illustration="tasks" title={t('work.empty.title')} body={t('work.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(workHref(ROUTES.work + '/new')) }}>{t('work.newTask')}</Button>} />}
            onRetry={() => { clearForcedState() }} onReload={clearForcedState} onKeepMine={clearForcedState}>
            {filtered.length === 0 ? (
              <EmptyState compact illustration="search-none" title={t('work.empty.filtered')} body={t('work.empty.filteredBody')} primary={filtering ? <Button onClick={clear}>{t('work.clearFilters')}</Button> : undefined} />
            ) : view === 'board' ? <BoardView tasks={filtered} selectedId={params['id']} onAdd={() => { navigate(workHref(ROUTES.work + '/new')) }} />
              : view === 'timeline' ? <TimelineView tasks={filtered} />
              : view === 'workload' ? <WorkloadView tasks={filtered} />
              : view === 'calendar' ? <CalendarView tasks={filtered} />
              : <ListView tasks={filtered} selectedId={params['id']} groupBy={groupBy} />}
          </StateGate>
        </>
      )}
      <TaskComposer open={mode === 'new'} {...(projectId || query.get('into') ? { defaultProject: projectId || (query.get('into') ?? '') } : {})} />
      <TaskPeek taskId={mode === 'peek' ? params['id'] : undefined} />
    </Page>
  )
}
