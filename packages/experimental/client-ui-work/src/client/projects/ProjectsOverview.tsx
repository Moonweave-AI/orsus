/**
 * Projects tab overview (`#/projects/overview`):
 * `Table | Timeline | Board` switcher, health/lead/goal filters, late-project status summary,
 * weeks/months zoom, search, loading skeleton, error notice with retry, and empty states.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListFilter, Plus, Search, X } from 'lucide-react'
import { ErrorBar,
  Button,
  EmptyState,
  ErrorState,
  isComposingKey,
  kit,
  modalSelector,
} from '@moonweaveai/orsus-client-ui-primitives'
import { G } from './icons.tsx'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Project, type Task } from './model.tsx'
import { summarizeProject } from './project-helpers.ts'
import { ProjectsBoard, ProjectsTable } from './ProjectsTableBoard.tsx'
import { ProjectTimeline } from './ProjectTimeline.tsx'
import { useProjectWorkspace, type ProjectViewMode } from './Workspace.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Props of {@link ProjectsOverview}. */
export interface ProjectsOverviewProps {
  /** Load state of the workspace kinds. */
  readonly state: 'loading' | 'error' | 'ready'
  /** Retries loading workspace kinds after a failure. */
  readonly onRetry: () => void
  /** Visible non-archived/non-trashed tasks. */
  readonly tasks: readonly Task[]
  /** Opens a project's full page. */
  readonly onOpenProject: (project: Project) => void
  /** Switches to the Tasks tab filtered to this project. */
  readonly onViewTasks: (project: Project) => void
  /** Opens the project settings dialog. */
  readonly onEditProject: (project: Project) => void
  /** Opens the milestones dialog for a project. */
  readonly onMilestones: (project: Project) => void
  /** Opens a task detail peek. */
  readonly onOpenTask: (taskId: string) => void
  /** Opens the new project dialog when editing is permitted. */
  readonly onNewProject?: (() => void) | undefined
  /** Workspace More menu node rendered at the trailing end of the view bar. */
  readonly moreMenu: ReactNode
}

/**
 * Render the Projects tab with Table, Timeline, and Board views.
 * @param props - store state, tasks, action handlers, and shared More menu.
 * @returns the Projects tab body.
 */
export function ProjectsOverview({
  state,
  onRetry,
  tasks,
  onOpenProject,
  onViewTasks,
  onEditProject,
  onMilestones,
  onOpenTask,
  onNewProject,
  moreMenu,
}: ProjectsOverviewProps) {
  const t = useT()
  const fmt = useFmtDate()
  const personName = useName()
  const personOf = usePersonOf()
  const work = useWork()
  const ws = useProjectWorkspace()

  const [localView, setLocalView] = useState<ProjectViewMode>('timeline')
  const [localZoom, setLocalZoom] = useState<'week' | 'month'>('month')
  const projectView = ws?.projectView ?? localView
  const setProjectView = ws?.setProjectView ?? setLocalView
  const projectZoom = ws?.projectZoom ?? localZoom
  const setProjectZoom = ws?.setProjectZoom ?? setLocalZoom

  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [healthFilter, setHealthFilter] = useState<ReadonlySet<string>>(() => new Set())
  const [leadFilter, setLeadFilter] = useState<ReadonlySet<string>>(() => new Set())
  const [goalFilter, setGoalFilter] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const el = event.target instanceof Element ? event.target : null
      const htmlEl = event.target instanceof HTMLElement ? event.target : null
      if (
        event.defaultPrevented
        || isComposingKey(event)
        || event.repeat
        || event.key !== '/'
        || event.metaKey
        || event.ctrlKey
        || event.altKey
        || document.querySelector(modalSelector) !== null
        || (htmlEl !== null && htmlEl.isContentEditable)
        || (el !== null && el.closest('input,textarea,select,[contenteditable],[role="dialog"]') !== null)
      ) return
      event.preventDefault()
      setSearchOpen(true)
      requestAnimationFrame(() => { searchInputRef.current?.focus() })
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])

  const allProjects = useMemo(
    () => work.projects.filter(item => item.status !== 'trashed'),
    [work.projects],
  )

  const allSummaries = useMemo(
    () => allProjects.map(project => summarizeProject(project, {
      tasks,
      milestones: work.milestones,
      runs: work.runs,
      approvals: work.approvals,
      personOf,
      personName,
      fmt,
      today: work.today,
      t,
    })),
    [allProjects, tasks, work.milestones, work.runs, work.approvals, personOf, personName, fmt, work.today, t],
  )

  const activeSummaries = useMemo(
    () => allSummaries.filter(item => item.group === 'active'),
    [allSummaries],
  )
  const lateCount = useMemo(
    () => activeSummaries.filter(item => item.isLate).length,
    [activeSummaries],
  )

  const selectedFilterValues = useMemo(() => [
    ...[...healthFilter].map(v => `health:${v}`),
    ...[...leadFilter].map(v => `lead:${v}`),
    ...[...goalFilter].map(v => `goal:${v}`),
  ], [healthFilter, leadFilter, goalFilter])

  const filterOptions = useMemo(() => {
    const healthOpts = (['on', 'risk', 'off'] as const).map(h => ({
      id: `health:${h}`,
      label: t(`health.${h}`),
      group: t('health'),
      hint: String(allSummaries.filter(s => s.project.health === h).length),
    }))
    const leadIds = [...new Set(allProjects.map(p => p.lead ?? 'none'))]
    const leadOpts = leadIds.map(id => ({
      id: `lead:${id}`,
      label: id === 'none' ? t('noLead') : personName(personOf(id)),
      group: t('lead'),
      hint: String(allSummaries.filter(s => (s.project.lead ?? 'none') === id).length),
    }))
    const goalOpts = work.goals
      .filter(g => g.archived !== true)
      .map(g => ({
        id: `goal:${g.id}`,
        label: g.title,
        group: t('linkedGoal'),
        hint: String(allSummaries.filter(s => s.project.goalId === g.id).length),
      }))
    return [...healthOpts, ...leadOpts, ...goalOpts]
  }, [allProjects, allSummaries, personName, personOf, t, work.goals])

  const applyFilterSelection = (values: readonly string[]): void => {
    const nextHealth = new Set<string>()
    const nextLead = new Set<string>()
    const nextGoal = new Set<string>()
    for (const raw of values) {
      const [prefix, ...rest] = raw.split(':')
      const val = rest.join(':')
      if (prefix === 'health') nextHealth.add(val)
      else if (prefix === 'lead') nextLead.add(val)
      else if (prefix === 'goal') nextGoal.add(val)
    }
    setHealthFilter(nextHealth)
    setLeadFilter(nextLead)
    setGoalFilter(nextGoal)
  }

  const clearFilters = (): void => {
    setHealthFilter(new Set())
    setLeadFilter(new Set())
    setGoalFilter(new Set())
    setQuery('')
  }

  const filteredSummaries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return allSummaries.filter((s) => {
      const p = s.project
      if (healthFilter.size > 0 && !healthFilter.has(p.health)) return false
      if (leadFilter.size > 0 && !leadFilter.has(p.lead ?? 'none')) return false
      if (goalFilter.size > 0 && (p.goalId === null || p.goalId === undefined || !goalFilter.has(p.goalId))) return false
      if (needle !== '') {
        const hay = [
          p.name[0],
          p.description ?? '',
          p.goal?.[0] ?? '',
          s.statusLine,
          ...s.activeTasks.map(task => task.title[0]),
        ].join(' ').toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [allSummaries, healthFilter, leadFilter, goalFilter, query])

  const activeFilterCount = healthFilter.size + leadFilter.size + goalFilter.size
  const hasFilters = activeFilterCount > 0 || query.trim() !== ''

  return (
    <div className={css['pj-pr-root']}>
      <div className={css['pj-pr-bar']}>
        <kit.Segmented<ProjectViewMode>
          aria-label={t('proj.view.label')}
          value={projectView}
          onChange={setProjectView}
          items={[
            { id: 'table', label: t('proj.view.table') },
            { id: 'timeline', label: t('proj.view.timeline') },
            { id: 'board', label: t('proj.view.board') },
          ]}
        />

        <kit.Picker<string>
          multiple
          searchable
          width={280}
          ariaLabel={t('filter')}
          searchPlaceholder={t('filterBy')}
          clearLabel={t('clearAll')}
          options={filterOptions}
          value={selectedFilterValues}
          onChange={applyFilterSelection}
          trigger={({ ref, onClick, open }) => (
            <Button ref={ref} variant="ghost" size="sm" aria-expanded={open} onClick={onClick}>
              <ListFilter size={14} />
              {t('filter')}
              {activeFilterCount > 0 && <span className={cx(css['c3'], css['tnum'])}>· {activeFilterCount}</span>}
            </Button>
          )}
        />

        {activeFilterCount > 0 && filteredSummaries.length > 0 && (
          <Button variant="ghost" size="xs" onClick={clearFilters}>
            <X size={12} />
            {t('clearFilters')}
          </Button>
        )}

        <span className={css['grow']} />

        {state === 'ready' && activeSummaries.length > 0 && (
          <span className={cx(css['pj-pr-latechip'], css['tnum'])}>
            <span className={css['pj-sdot']} data-tone={lateCount > 0 ? 'warn' : 'ok'} aria-hidden="true" />
            <span>
              {lateCount > 0
                ? t(lateCount === 1 ? 'proj.lateSummary.one' : 'proj.lateSummary', { late: lateCount, total: activeSummaries.length })
                : t('proj.allOnTrack', { total: activeSummaries.length })}
            </span>
          </span>
        )}

        {projectView === 'timeline' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => { setProjectZoom(projectZoom === 'month' ? 'week' : 'month') }}
          >
            {projectZoom === 'month' ? t('months') : t('weeks')}
          </Button>
        )}

        {searchOpen || query !== '' ? (
          <label className={css['pj-search']}>
            <Search size={14} />
            <input
              ref={searchInputRef}
              autoFocus
              value={query}
              onChange={(event) => { setQuery(event.target.value) }}
              onBlur={() => { if (query === '') setSearchOpen(false) }}
              placeholder={t('proj.search')}
              aria-label={t('proj.search')}
            />
          </label>
        ) : (
          <kit.IconButton icon={G.search} label={t('proj.search')} onClick={() => { setSearchOpen(true) }} />
        )}

        {moreMenu}
      </div>

      {state === 'error' && allProjects.length > 0 && <ProjectsErrorBanner onRetry={onRetry} />}

      {state === 'loading' && allProjects.length === 0 ? (
        <ProjectsSkeleton />
      ) : state === 'error' && allProjects.length === 0 ? (
        <ErrorState title={t('proj.loadFailed')} desc={t('error.safeDesc')} retryLabel={t('retry')} onRetry={onRetry} />
      ) : allProjects.length === 0 ? (
        <EmptyState
          illustration="folder"
          title={t('empty.projects.title')}
          body={t('empty.projects.desc')}
          action={work.readOnly || onNewProject === undefined ? undefined : (
            <Button variant="primary" size="md" icon={<Plus size={16} />} onClick={onNewProject}>
              {t('project.new')}
            </Button>
          )}
        />
      ) : filteredSummaries.length === 0 && hasFilters ? (
        <EmptyState
          illustration="search-none"
          title={t('proj.noMatch')}
          filtered={{
            count: t(allProjects.length === 1 ? 'proj.count.one' : 'proj.count', { n: allProjects.length }),
            text: t('hiddenByFiltersText'),
            action: t('clearFilters'),
            onAction: clearFilters,
          }}
        />
      ) : projectView === 'timeline' ? (
        <ProjectTimeline
          summaries={filteredSummaries}
          zoom={projectZoom}
          onOpen={onOpenProject}
          onViewTasks={onViewTasks}
          onEdit={onEditProject}
          onMilestones={onMilestones}
          onOpenTask={onOpenTask}
          ro={work.readOnly}
        />
      ) : projectView === 'table' ? (
        <ProjectsTable
          summaries={filteredSummaries}
          onOpen={onOpenProject}
          onViewTasks={onViewTasks}
          onEdit={onEditProject}
          onMilestones={onMilestones}
          ro={work.readOnly}
        />
      ) : (
        <ProjectsBoard
          summaries={filteredSummaries}
          onOpen={onOpenProject}
          onViewTasks={onViewTasks}
          onEdit={onEditProject}
          onMilestones={onMilestones}
          ro={work.readOnly}
        />
      )}
    </div>
  )
}

function ProjectsErrorBanner({ onRetry }: { readonly onRetry: () => void }) {
  const t = useT()
  return (
    <div className={css['pj-pad']}>
      <ErrorBar action={{ label: t('retry'), onClick: onRetry }}>
        {t('proj.didNotLoad')}
      </ErrorBar>
    </div>
  )
}

function ProjectsSkeleton() {
  const t = useT()
  return (
    <div className={css['pj-pad']} role="status" aria-busy="true" aria-label={t('loading.label')}>
      {[3, 2].map((count, g) => (
        <div key={g} style={{ marginBottom: 16 }}>
          <div className={cx(css['row'], css['gap2'])} style={{ height: 36 }}>
            <div className={css['sk']} style={{ width: 14, height: 14 }} />
            <div className={css['sk']} style={{ width: 84 + g * 20, height: 12 }} />
          </div>
          {Array.from({ length: count }, (_, idx) => (
            <div key={idx} className={cx(css['row'], css['gap3'])} style={{ height: 56 }}>
              <div className={css['sk']} style={{ width: 20, height: 20 }} />
              <div className={cx(css['col'], css['gap1'])} style={{ width: '32%' }}>
                <div className={css['sk']} style={{ width: '70%', height: 13 }} />
                <div className={css['sk']} style={{ width: '92%', height: 11 }} />
              </div>
              <div className={css['sk']} style={{ width: 22, height: 22, borderRadius: 'var(--dsw-radius-full)' }} />
              <div className={css['sk']} style={{ width: 36, height: 12 }} />
              <div className={css['sk']} style={{ flex: 1, height: 32, borderRadius: 'var(--dsw-radius-8)' }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
