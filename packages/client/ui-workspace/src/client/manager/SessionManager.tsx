/** Catalog-backed Session management page and work-status summary. */
import { useMemo } from 'react'
import clsx from 'clsx'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceSnapshot } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import {
  Button,
  IconBranchOutlineRegular,
  IconCheckCircleOutlineRegular,
  IconNewChatOutlineRegular,
  IconPinOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  relativeTime,
  EmptyState, ErrorState, SkeletonRows, Spark, StatCard, StatRow,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { type ConversationSessionMenuInjected, SessionActionsMenu } from '../session-actions/ConversationNavigation.tsx'
import { workKind } from '../tree.ts'
import type { SessionHierarchyState } from '../session-hierarchy.ts'
import {
  filterSessionsForSpace,
  filterWorkspacesForSpace,
  formatSessionDisplayLabel,
  formatWorkspaceDisplayLabel,
  type WorkspaceSpaceScope,
} from '../space-scope.ts'
import css from './SessionManager.module.css'

type Scope = 'all' | 'pinned' | 'archived' | 'attention'
interface ManagerFilter {
  readonly scope: Scope
  readonly query: string
}

/** Catalog and local filter controls shared across page and Session navigation. */
export interface SessionManagerInjected extends ConversationSessionMenuInjected {
  hooks: ConversationSessionMenuInjected['hooks'] & {
    managerFilter: HostObservable<ManagerFilter>
    sessionHierarchy: HostObservable<SessionHierarchyState>
    spaceScope: HostObservable<WorkspaceSpaceScope>
  }
  setManagerScope: (scope: Scope) => void
  setManagerQuery: (query: string) => void
  openManagedSession: (id: SessionId) => void
  createManagedSession: () => void
  retrySessionHierarchy: () => void
}

/** Runtime facts consumed by the Session manager. */
export type SessionManagerProps = PropsRuntime<'main'> & PropsLocale<'workspace'> & InjectFace<SessionManagerInjected>
  & Partial<PropsRenderSlots<'workspace.manager.related'>>

type Translate = SessionManagerProps['t']

const scopes = ['all', 'pinned', 'archived'] as const
const day = 86_400_000

function rowsOf(
  list: SessionListState,
  workspace: WorkspaceSnapshot,
  statuses: SessionStatusSnapshot,
  hierarchy: SessionHierarchyState,
  spaceScope: WorkspaceSpaceScope,
  defaultWorkspace: string,
  untitledLabel: string,
) {
  const scopedList = { ...filterSessionsForSpace(list, workspace.items, spaceScope), hierarchy }
  const scopedWorkspaces = filterWorkspacesForSpace(workspace.items, spaceScope)
  const pinned = new Set(workspace.pinnedSessionIds)
  const archived = new Set(workspace.archivedSessionIds)
  const group = new Map(scopedWorkspaces.flatMap(item => item.sessionIds
    .map(id => [id, item.title] as const)))
  const byPath = new Map(scopedWorkspaces.map(item => [item.path, item.title]))
  return scopedList.ids.flatMap((id) => {
    const item = scopedList.byId[id]
    if (item === undefined || item.blank || hierarchy.hidden.has(id)
      || (item.origin === 'subagent' && !hierarchy.executions.has(id))) return []
    const status = statuses.get(id)
    const values = item.projectionValues
    const workspaceTitle = group.get(id) ?? (item.cwd === undefined ? undefined : byPath.get(item.cwd))
    return [{
      id,
      kind: workKind(scopedList, id),
      title: formatSessionDisplayLabel(item.displayTitle) || untitledLabel,
      workspace: workspaceTitle === undefined
        ? undefined
        : formatWorkspaceDisplayLabel(workspaceTitle, defaultWorkspace, spaceScope.activeSpaceTitle),
      model: (values?.modelSelection?.next ?? values?.modelSelection?.lastUsed)?.model,
      updatedAt: item.updatedAt,
      pinned: pinned.has(id),
      archived: archived.has(id),
      status: status?.pendingInteraction !== undefined ? 'attention' as const
        : (status?.running ?? item.running) ? 'running' as const : 'idle' as const,
    }]
  }).sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt)
}

/** Short month and day of a moment in the reader's locale. */
function dayName(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function updateLabel(at: number, now: number, t: Translate): string {
  const { unit, n } = relativeTime(at, now)
  return unit === 'now' ? t('time.now') : t('time.ago', { t: t(`time.${unit}`, { n }) })
}

/**
 * Show attributed Sessions with direct access and the same native row operations.
 * @param props - Catalog projections, filters, navigation, and authorized actions.
 * @returns The Session management page.
 */
export function SessionManager(props: SessionManagerProps) {
  const {
    useSessions, useWorkspaces, useSessionStatus, useSessionHierarchy, useSpaceScope, useManagerFilter,
    setManagerScope, setManagerQuery, openManagedSession, createManagedSession, retrySessionHierarchy, t,
  } = props
  const list = useSessions(state => state)
  const workspace = useWorkspaces(state => state)
  const statuses = useSessionStatus(state => state)
  const hierarchy = useSessionHierarchy(state => state)
  const spaceScope = useSpaceScope(state => state)
  const filter = useManagerFilter(state => state)
  const defaultWorkspace = t('workspace.defaultName')
  const untitledLabel = t('session.untitled')
  const rows = useMemo(() => rowsOf(list, workspace, statuses, hierarchy, spaceScope, defaultWorkspace, untitledLabel),
    [list, workspace, statuses, hierarchy, spaceScope, defaultWorkspace, untitledLabel])
  const ready = list.phase === 'ready' && workspace.phase === 'ready' && !hierarchy.pending
    && hierarchy.error === null && workspace.state !== 'error'
  const active = rows.filter(row => !row.archived)
  const pinned = active.filter(row => row.pinned)
  const archived = rows.filter(row => row.archived)
  const attention = active.filter(row => row.status === 'attention')
  const running = active.filter(row => row.status === 'running')
  const now = Date.now()
  const days = Array.from({ length: 7 }, () => 0)
  for (const row of active) {
    const age = Math.max(0, Math.floor((now - row.updatedAt) / day))
    if (age < days.length) {
      const index = days.length - 1 - age
      days[index] = (days[index] ?? 0) + 1
    }
  }
  const count = days.reduce((total, value) => total + value, 0)
  const groups = { all: active, pinned, archived, attention }
  const query = filter.query.trim().toLocaleLowerCase()
  const visible = groups[filter.scope].filter(row =>
    [row.title, row.workspace, row.model, row.kind && t(`work.${row.kind}`)].some(value => value?.toLocaleLowerCase().includes(query)),
  )
  const hasFailure = hierarchy.error !== null || workspace.state === 'error'
  return (
    <section className={css.page} aria-label={t('section.sessions')}>
      <div className={css.header}>
        <div>
          <h1>{t('section.sessions')}</h1>
          {ready && <p>{t(rows.length === 1 ? 'sessions.count.one' : 'sessions.count.other', { n: rows.length })}</p>}
        </div>
        <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular />} onClick={createManagedSession}>{t('manager.new')}</Button>
      </div>
      {ready ? <>
        <StatRow className={css.metrics} label={t('manager.figures')}>
          <StatCard icon={<IconNewChatOutlineRegular size={16} />} label={t('manager.recent')}
            parts={[{ value: String(count) }]} note={t('manager.recentPeriod')}>
            {count > 0 ? (
              <Spark label={t('manager.recentPicture')} to={t('manager.today')}
                points={days.map((value, index) => ({ value, text: `${dayName(now - (days.length - 1 - index) * day)}: ${value}` }))}
                from={dayName(now - (days.length - 1) * day)} />
            ) : undefined}
          </StatCard>
          <StatCard icon={<IconBranchOutlineRegular size={16} />} label={t('manager.running')}
            parts={[{ value: String(running.length) }]} note={t('manager.runningHelp')} />
          <StatCard icon={<IconCheckCircleOutlineRegular size={16} />} label={t('manager.attention')}
            parts={[{ value: String(attention.length) }]} note={t('manager.attentionHelp')}
            {...attention.length > 0 ? { openLabel: t('manager.attentionLink'), onOpen: () => { setManagerScope('attention') } } : {}} />
        </StatRow>
        {spaceScope.activeSpaceId && filter.scope === 'all' && query === ''
          && props.renderSlot?.('workspace.manager.related', { spaceId: spaceScope.activeSpaceId })}
        <div className={css.toolbar}>
          <Input className={clsx(css.search)} type="search" value={filter.query} placeholder={t('manager.search')}
            aria-label={t('manager.search')} icon={<IconSearchOutlineRegular size={16} />}
            onChange={(event) => { setManagerQuery(event.currentTarget.value) }} />
          <div aria-label={t('filterBy.label')} className={css.scopes} role="group">
            {(filter.scope === 'attention' ? [...scopes, 'attention'] as const : scopes).map(scope => (
              <Button key={scope} size="sm" aria-pressed={filter.scope === scope} className={css.scope}
                onClick={() => { setManagerScope(scope) }}>
                {t(`manager.${scope}`)} <span>{groups[scope].length}</span>
              </Button>
            ))}
          </div>
        </div>
        <div className={css.tableClip}>
          <table className={css.table}>
            <thead><tr>
              <th scope="col">{t('manager.session')}</th>
              <th scope="col">{t('manager.status')}</th>
              <th scope="col">{t('manager.model')}</th>
              <th scope="col">{t('manager.updated')}</th>
              <th scope="col"><span className={css.visuallyHidden}>{t('manager.open')}</span></th>
            </tr></thead>
            <tbody>{visible.map(row => (
              <tr key={row.id} data-session-id={row.id}>
                <td>
                  {row.archived ? <span className={css.rowTitle}>{row.title}</span>
                    : <button type="button" className={css.rowTitle} onClick={() => { openManagedSession(row.id) }}>
                      {row.pinned && <IconPinOutlineRegular size={12} />}
                      <span>{row.title}</span>
                    </button>}
                  {row.kind && <span className={css.workspace}>{t(`work.${row.kind}`)}</span>}
                  {row.workspace !== undefined && <div className={css.workspace}>{row.workspace}</div>}
                </td>
                <td><span className={css.status} data-status={row.archived ? 'archived' : row.status}>
                  <i aria-hidden="true" />
                  {t(row.archived ? 'manager.archived'
                    : row.status === 'attention' ? 'manager.attention'
                      : row.status === 'running' ? 'manager.running' : 'status.idle')}
                </span></td>
                <td>{row.model === undefined ? <span className={css.unknown}>{t('manager.unknown')}</span>
                  : <code className={css.model} title={row.model}>{row.model}</code>}</td>
                <td>{updateLabel(row.updatedAt, now, t)}</td>
                <td><SessionActionsMenu {...props} sessionId={row.id} displayTitle={row.title} /></td>
              </tr>
            ))}</tbody>
          </table>
          {visible.length === 0 && (query
            ? <EmptyState compact illustration="search-none" title={t('search.noMatches')} body={t('manager.noMatchesBody')}
              action={<Button variant="secondary" onClick={() => { setManagerQuery('') }}>{t('search.clear')}</Button>} />
            : <EmptyState compact illustration="agents" title={t('manager.empty')} body={t('manager.emptyBody')} />)}
        </div>
      </> : !hasFailure ? <SkeletonRows rows={5} label={t('manager.loading')} />
        : <ErrorState title={t('manager.unavailable')} desc={t('manager.unavailableBody')} retryLabel={t('hierarchy.retry')}
          {...hierarchy.error === null ? {} : { onRetry: retrySessionHierarchy }} />}
    </section>
  )
}
