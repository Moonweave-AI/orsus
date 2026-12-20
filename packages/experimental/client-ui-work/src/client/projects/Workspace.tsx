/**
 * Unified 4-tab workspace shell (`Tasks | Projects | Goals | Calendar`) with shared filter state
 * and one persistent toolbar portal inside a single `.pj-head` header bar.
 */

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ApprovalBanners } from './Activity.tsx'
import type { CalMode } from './CalendarView.tsx'
import { emptyFilters, type Filters } from './Filters.tsx'
import type { GroupBy } from './ListView.tsx'
import { useT } from './model.tsx'
import css from './projects.module.css'

/** Ordered workspace tab identifiers matching Design Lab v7 (`Tasks | Projects | Goals | Calendar`). */
export type WorkTab = 'tasks' | 'projects' | 'goals' | 'calendar'

/** Exact visual order of the unified workspace tab identifiers. */
export const WORK_TAB_ORDER: readonly WorkTab[] = ['tasks', 'projects', 'goals', 'calendar']

/** Task layout modes inside the Tasks tab. */
export type TaskViewMode = 'list' | 'board' | 'timeline'

/** Calendar visibility layers shared inside the workspace. */
export type CalendarLayer = 'due' | 'milestone' | 'own' | 'run'

/** All Calendar layers enabled by default. */
export const ALL_CALENDAR_LAYERS: readonly CalendarLayer[] = ['due', 'milestone', 'own', 'run']

/** Shared cross-tab view state owned by {@link ProjectWorkspace}. */
export interface ProjectWorkspaceContextValue {
  readonly tab: WorkTab
  readonly setTab: (tab: WorkTab) => void
  readonly view: TaskViewMode
  readonly setView: (view: TaskViewMode) => void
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
  /** Optional open task count shown on the Tasks tab. */
  readonly openCount?: number | undefined
  /** Optional active project count shown on the Projects tab. */
  readonly projectCount?: number | undefined
  /** Optional side-by-side Peek overlay rendered beside `.pj-main` inside `.pj`. */
  readonly peek?: ReactNode
  /** Active tab content rendered inside `#pj-panel`. */
  readonly children: ReactNode
}

/**
 * Host the unified 4-tab `Tasks | Projects | Goals | Calendar` workspace shell.
 * @param props - active tab state, optional tab counts, peek overlay, and tab content.
 * @returns the workspace root container (`container: project / inline-size`).
 */
export function ProjectWorkspace({
  initialTab = 'tasks',
  tab: controlledTab,
  onTabChange,
  openCount,
  projectCount,
  peek,
  children,
}: ProjectWorkspaceProps): ReactNode {
  const t = useT()
  const [innerTab, setInnerTab] = useState<WorkTab>(initialTab)
  const tab = controlledTab ?? innerTab
  const setTab = (next: WorkTab): void => {
    if (controlledTab === undefined) setInnerTab(next)
    onTabChange?.(next)
  }
  const [view, setView] = useState<TaskViewMode>('list')
  const [by, setBy] = useState<GroupBy>('status')
  const [zoom, setZoom] = useState<'week' | 'month'>('week')
  const [filters, setFilters] = useState<Filters>(emptyFilters)
  const [q, setQ] = useState('')
  const [activeView, setActiveView] = useState<string | null>(null)
  const [mode, setMode] = useState<CalMode>('month')
  const [layers, setLayers] = useState<Set<CalendarLayer>>(() => new Set(ALL_CALENDAR_LAYERS))
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const [peekHost, setPeekHost] = useState<HTMLDivElement | null>(null)

  const value = useMemo<ProjectWorkspaceContextValue>(() => ({
    tab, setTab, view, setView, by, setBy, zoom, setZoom,
    filters, setFilters, q, setQ, activeView, setActiveView,
    mode, setMode, layers, setLayers, toolbarHost, peekHost,
  }), [tab, view, by, zoom, filters, q, activeView, mode, layers, toolbarHost, peekHost])

  const tabMeta: readonly { readonly id: WorkTab; readonly label: string; readonly count?: number | undefined }[] = [
    { id: 'tasks', label: t('tab.tasks'), count: openCount },
    { id: 'projects', label: t('tab.projects'), count: projectCount },
    { id: 'goals', label: t('tab.goals') },
    { id: 'calendar', label: t('tab.calendar') },
  ]

  return (
    <WorkspaceContext.Provider value={value}>
      <div className={css['pj-frame']}>
        <div className={css['pj-area']} data-project-tab={tab}>
          <div className={css['pj']}>
            <div className={css['pj-main']}>
              <div className={css['pj-head']}>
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
                      {item.count !== undefined && <span className={css['pj-tabcount']}>{item.count}</span>}
                    </button>
                  ))}
                </div>
                <div className={css['pj-updates']}><ApprovalBanners /></div>
                <div className={css['pj-tools']} ref={setToolbarHost} />
              </div>
              <div id="pj-panel" role="tabpanel" aria-labelledby={`pj-${tab}`} className={css['pj-panel']}>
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
