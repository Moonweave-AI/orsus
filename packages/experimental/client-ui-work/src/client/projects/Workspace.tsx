/**
 * Unified 4-tab workspace shell (`Tasks | Projects | Goals | Calendar`) with shared filter state,
 * optional sub-page breadcrumb lead (for the full Project page), and one persistent toolbar portal
 * inside a single `.pj-head` header bar.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { ApprovalBanners } from './Activity.tsx'
import type { CalMode } from '../calendar/slots.ts'
import { emptyFilters, type Filters } from './Filters.tsx'
import type { GroupBy } from './ListView.tsx'
import { useT } from './model.tsx'
import css from './projects.module.css'

/** Workspace tab identifiers in display order. */
export type WorkTab = 'tasks' | 'projects' | 'goals' | 'calendar'

/** Exact visual order of the unified workspace tab identifiers. */
export const WORK_TAB_ORDER: readonly WorkTab[] = ['tasks', 'projects', 'goals', 'calendar']

/** Task layout modes inside the Tasks tab. */
export type TaskViewMode = 'list' | 'board' | 'timeline'

/** Project layout modes inside the Projects tab. */
export type ProjectViewMode = 'table' | 'timeline' | 'board'

/** Calendar visibility layers shared inside the workspace. */
export type CalendarLayer = 'due' | 'milestone' | 'own' | 'run'

/** All Calendar layers enabled by default. */
export const ALL_CALENDAR_LAYERS: readonly CalendarLayer[] = ['due', 'milestone', 'own', 'run']

/** Breadcrumb shown in `.pj-head` when a full Project page replaces the overview inside the Projects tab. */
export interface ProjectHeaderTrail {
  /** Localized root label, such as "Projects". */
  readonly rootLabel: string
  /** Current project title. */
  readonly currentLabel: string
  /** Returns from the Project page to the Projects overview. */
  readonly onBack: () => void
}

/** Shared cross-tab view state owned by {@link ProjectWorkspace}. */
export interface ProjectWorkspaceContextValue {
  readonly tab: WorkTab
  readonly setTab: (tab: WorkTab) => void
  readonly view: TaskViewMode
  readonly setView: (view: TaskViewMode) => void
  readonly projectView: ProjectViewMode
  readonly setProjectView: (view: ProjectViewMode) => void
  readonly projectZoom: 'week' | 'month'
  readonly setProjectZoom: (zoom: 'week' | 'month') => void
  readonly by: GroupBy
  readonly setBy: (by: GroupBy) => void
  readonly zoom: 'week' | 'month'
  readonly setZoom: (zoom: 'week' | 'month') => void
  readonly filters: Filters
  readonly setFilters: (next: Filters | ((prev: Filters) => Filters)) => void
  readonly q: string
  readonly setQ: (q: string) => void
  readonly activeView: string | null
  readonly setActiveView: (id: string | null) => void
  readonly mode: CalMode
  readonly setMode: (mode: CalMode | ((prev: CalMode) => CalMode)) => void
  readonly layers: Set<CalendarLayer>
  readonly setLayers: (next: Set<CalendarLayer>) => void
  readonly toolbarHost: HTMLDivElement | null
  readonly peekHost: HTMLDivElement | null
}

const WorkspaceContext = createContext<ProjectWorkspaceContextValue | null>(null)

/**
 * Read shared workspace state from the nearest {@link ProjectWorkspace}.
 * @returns the context value, or `null` when rendered standalone.
 */
export function useProjectWorkspace(): ProjectWorkspaceContextValue | null {
  return useContext(WorkspaceContext)
}

/**
 * Portal active-tab actions into the persistent `.pj-tools` slot of {@link ProjectWorkspace}.
 * @param props.children - controls supplied by the active tab.
 * @returns the portal element, or `null` before the toolbar host mounts.
 */
export function ProjectToolbar({ children }: { readonly children: ReactNode }): ReactNode {
  const ctx = useProjectWorkspace()
  return ctx?.toolbarHost == null ? null : createPortal(children, ctx.toolbarHost)
}

/**
 * Portal the active tab's side-by-side Peek overlay beside `.pj-main` inside `.pj`.
 * @param props.children - `OverlayPanel` rendered next to the main workspace column.
 * @returns the portal element, or `null` before the peek host mounts.
 */
export function ProjectPeekSlot({ children }: { readonly children: ReactNode }): ReactNode {
  const ctx = useProjectWorkspace()
  return ctx?.peekHost == null ? null : createPortal(children, ctx.peekHost)
}

/** Props of {@link ProjectWorkspace}. */
export interface ProjectWorkspaceProps {
  /** Initial tab when mounting the workspace (defaults to `'tasks'`). */
  readonly initialTab?: WorkTab | undefined
  /** Controlled active tab when parent tracks tab changes externally. */
  readonly tab?: WorkTab | undefined
  /** Callback invoked on tab selection. */
  readonly onTabChange?: ((tab: WorkTab) => void) | undefined
  /** Optional breadcrumb trail rendered in `.pj-head` when a full Project page is open. */
  readonly headerTrail?: ProjectHeaderTrail | null | undefined
  /** Optional side-by-side Peek overlay rendered beside `.pj-main` inside `.pj`. */
  readonly peek?: ReactNode
  /** Active tab content rendered inside `#pj-panel`. */
  readonly children: ReactNode
}

/** A display choice that this browser keeps, so that it is still there after a reload. */
function useKept<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (next: T | ((previous: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return allowed.find(x => x === raw) ?? fallback
    } catch (error) { void error /* storage unavailable: start with the default */ }
    return fallback
  })
  const keep = useCallback((next: T | ((previous: T) => T)): void => {
    setValue((previous) => {
      const chosen = typeof next === 'function' ? next(previous) : next
      try { localStorage.setItem(key, chosen) } catch (error) { void error /* the choice lasts for this page only */ }
      return chosen
    })
  }, [key])
  return [value, keep]
}

/** The calendar layers this browser last left switched on. */
function readLayers(): Set<CalendarLayer> {
  try {
    const raw = localStorage.getItem('orsus.work.calendarLayers')
    if (raw !== null) return new Set(ALL_CALENDAR_LAYERS.filter(x => raw.split(',').includes(x)))
  } catch (error) { void error /* storage unavailable: show every layer */ }
  return new Set(ALL_CALENDAR_LAYERS)
}

/**
 * Host the unified 4-tab `Tasks | Projects | Goals | Calendar` workspace shell.
 * @param props - active tab state, peek overlay, and tab content.
 * @returns the workspace root container (`container: pj-main / inline-size`).
 */
export function ProjectWorkspace({
  initialTab = 'tasks',
  tab: controlledTab,
  onTabChange,
  headerTrail = null,
  peek,
  children,
}: ProjectWorkspaceProps): ReactNode {
  const t = useT()
  const [innerTab, setInnerTab] = useState<WorkTab>(initialTab)
  const tab = controlledTab ?? innerTab
  const controlled = controlledTab !== undefined
  const setTab = useCallback((next: WorkTab): void => {
    if (!controlled) setInnerTab(next)
    onTabChange?.(next)
  }, [controlled, onTabChange])
  const [view, setView] = useKept<TaskViewMode>('orsus.work.taskView', 'list', ['list', 'board', 'timeline'])
  const [projectView, setProjectView] = useKept<ProjectViewMode>('orsus.work.projectView', 'timeline', ['table', 'timeline', 'board'])
  const [projectZoom, setProjectZoom] = useKept<'week' | 'month'>('orsus.work.projectZoom', 'month', ['week', 'month'])
  const [by, setBy] = useKept<GroupBy>('orsus.work.group', 'status', ['status', 'assignee', 'project', 'priority'])
  const [zoom, setZoom] = useKept<'week' | 'month'>('orsus.work.taskZoom', 'week', ['week', 'month'])
  const [filters, setFilters] = useState<Filters>(emptyFilters)
  const [q, setQ] = useState('')
  const [activeView, setActiveView] = useState<string | null>(null)
  const [mode, setMode] = useKept<CalMode>('orsus.work.calendarMode', 'month', ['day', 'week', 'month'])
  const [layers, setLayersState] = useState<Set<CalendarLayer>>(readLayers)
  const setLayers = useCallback((next: Set<CalendarLayer>): void => {
    setLayersState(next)
    try { localStorage.setItem('orsus.work.calendarLayers', [...next].join(',')) } catch (error)
    { void error /* the choice lasts for this page only */ }
  }, [])
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const [peekHost, setPeekHost] = useState<HTMLDivElement | null>(null)
  const [peekCompact, setPeekCompact] = useState(false)

  useEffect(() => {
    if (peekHost === null || typeof MutationObserver === 'undefined') {
      setPeekCompact(false)
      return undefined
    }
    const sync = (): void => {
      setPeekCompact(peekHost.hasAttribute('data-ovp-stacked') || peekHost.querySelector('[data-compact="true"]') !== null)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(peekHost, {
      attributes: true,
      subtree: true,
      childList: true,
      attributeFilter: ['data-ovp-stacked', 'data-compact'],
    })
    return () => { observer.disconnect() }
  }, [peekHost])

  const value = useMemo<ProjectWorkspaceContextValue>(() => ({
    tab, setTab, view, setView, projectView, setProjectView, projectZoom, setProjectZoom,
    by, setBy, zoom, setZoom, filters, setFilters, q, setQ, activeView, setActiveView,
    mode, setMode, layers, setLayers, toolbarHost, peekHost,
  }), [
    tab, setTab, view, projectView, projectZoom, by, zoom, filters, q, activeView,
    mode, layers, toolbarHost, peekHost,
  ])

  const tabMeta: readonly { readonly id: WorkTab; readonly label: string }[] = [
    { id: 'tasks', label: t('tab.tasks') },
    { id: 'projects', label: t('tab.projects') },
    { id: 'goals', label: t('tab.goals') },
    { id: 'calendar', label: t('tab.calendar') },
  ]
  const showTrail = tab === 'projects' && headerTrail !== null

  return (
    <WorkspaceContext.Provider value={value}>
      <div className={css['pj-frame']}>
        <div className={css['pj-area']} data-project-tab={tab}>
          <div className={css['pj']} data-peek-compact={peekCompact || undefined}>
            <div className={css['pj-main']}>
              <div className={css['pj-head']} data-window-drag>
                {showTrail ? (
                  <nav className={css['pj-trail']} aria-label={headerTrail.rootLabel}>
                    <button type="button" className={css['pj-trail-root']} onClick={headerTrail.onBack}>
                      {headerTrail.rootLabel}
                    </button>
                    <ChevronRight size={14} aria-hidden="true" className={css['c3']} />
                    <span className={css['pj-trail-cur']}>{headerTrail.currentLabel}</span>
                  </nav>
                ) : (
                  <div
                    className={css['pj-tablist']}
                    role="tablist"
                    aria-label={t('panel.projects')}
                    onKeyDown={(event) => {
                      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                      event.preventDefault()
                      const currentIndex = WORK_TAB_ORDER.indexOf(tab)
                      const nextIndex = event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? WORK_TAB_ORDER.length - 1
                          : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + WORK_TAB_ORDER.length) % WORK_TAB_ORDER.length
                      const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')
                      const target = buttons[nextIndex]
                      target?.focus()
                      target?.click()
                    }}
                  >
                    {tabMeta.map(item => (
                      <button
                        key={item.id}
                        id={`pj-${item.id}`}
                        type="button"
                        role="tab"
                        className={css['pj-tabbtn']}
                        data-testid={`pj-tab-${item.id}`}
                        aria-selected={tab === item.id}
                        aria-controls="pj-panel"
                        tabIndex={tab === item.id ? 0 : -1}
                        onClick={() => { if (tab !== item.id) setTab(item.id) }}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
                <div className={css['pj-updates']}><ApprovalBanners /></div>
                <div className={css['pj-tools']} ref={setToolbarHost} />
              </div>
              <div
                id="pj-panel"
                role={showTrail ? 'region' : 'tabpanel'}
                aria-labelledby={showTrail ? undefined : `pj-${tab}`}
                aria-label={showTrail ? headerTrail.currentLabel : undefined}
                className={css['pj-panel']}
              >
                {children}
              </div>
            </div>
            {peek}
            <div ref={setPeekHost} className={css['pj-peekhost']} />
          </div>
        </div>
      </div>
    </WorkspaceContext.Provider>
  )
}
