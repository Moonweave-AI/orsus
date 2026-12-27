/**
 * Agent cluster page (`#/cluster`, main panel `'swarm'`): one modern view tree with
 * `Live`, `Map`, and `Queue` tabs, right-hand agent detail panel, and one `Details` menu.
 */

import { useEffect, useMemo, useState } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { formatReadableSessionTitle, type SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { TeamProjection } from '@moonweaveai/orsus-experimental-agent-team/client'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { ErrorBar,
  Button,
  ErrorState,
  IconChevronDownOutlineMedium,
  IconLockOutlineRegular,
  IconPlusOutlineMedium,
  IconWifiOffOutlineRegular,
  Skeleton,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type { NS } from './locales.ts'
import {
  DEFAULT_OBSERVATORY_SCOPE,
  EMPTY_ORG_SNAPSHOT,
  EMPTY_SWARM_SPACE_SCOPE,
  withLocalizedTeamNames,
  type OrgSnapshot,
  type SwarmObservatoryScope,
  type SwarmSpaceScope,
} from './org-swarm-store.ts'
import { deriveUnifiedSwarmModel, mergeSwarmHistoryIntoModel } from './swarm-data.ts'
import type { SwarmTimelineActions, SwarmTimelineState } from './swarm-timeline-store.ts'
import { EMPTY_HARNESS_FLEET_STATE, type HarnessFleetReadActions, type HarnessFleetState } from './harness-fleet-store.ts'
import { INITIAL_CLUSTER_PAGE_STATE, resolveClusterTabTarget } from './cluster-store.ts'
import { scopeWork, withLiveSessions } from './work-set.ts'
import { deriveClusterView, sameClusterSessionProjections, selectClusterSessionProjections } from './cluster-model.ts'
import type {
  ClusterDetailsSection,
  ClusterPageActions,
  ClusterPageState,
  ClusterPrimaryTab,
  ClusterStatusFilter,
  ClusterTab,
  ClusterZoomWindow,
} from './cluster-types.ts'
import { ClusterSubbar } from './ClusterSubbar.tsx'
import {
  ClusterDetailsSheet,
  ClusterLiveView,
  useClusterDrafts,
  ClusterGraphView,
  ClusterQueueView,
} from './ClusterViews.tsx'
import { clusterFigures } from './cluster-figures.ts'
import { ClusterFigures } from './ClusterFigures.tsx'
import css from './ClusterPage.module.css'

export type { ClusterTab }

/** Persistent UI selections kept for public compatibility with `index.ts`. */
export interface SwarmObservatoryUiState {
  readonly activeMode?: 'swarm' | 'harnessFleet' | undefined
  readonly tab?: ClusterTab | undefined
  readonly selectedRunId: SessionId | null
}

/** Baseline persistent UI state for {@link SwarmPage}. */
export const DEFAULT_OBSERVATORY_UI_STATE: SwarmObservatoryUiState = Object.freeze({
  selectedRunId: null,
})

function tabFromHash(): ClusterTab | undefined {
  if (typeof window === 'undefined') return undefined
  const match = /^#\/(?:cluster|swarm)\/(live|map|queue|crew|lanes|org|state|memory|detail)\/?$/u.exec(window.location.hash)
  return match?.[1] as ClusterTab | undefined
}

function isWithinWorkspacePath(candidate: string | undefined, root: string): boolean {
  if (candidate === undefined || candidate === '' || root === '') return false
  const windows = candidate.includes('\\') || root.includes('\\') || /^[a-zA-Z]:/u.test(candidate) || /^[a-zA-Z]:/u.test(root)
  const normalize = (value: string): string => {
    const slashed = value.replaceAll('\\', '/').replace(/\/+$/u, '')
    return windows ? slashed.toLowerCase() : slashed
  }
  const normCandidate = normalize(candidate)
  const normRoot = normalize(root)
  if (normRoot === '') return normCandidate.startsWith('/')
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}/`)
}

interface SwarmRunSlice {
  readonly id: SessionId
  readonly title: string
  readonly cwd?: string
  readonly running: boolean
  readonly updatedAt: number
  readonly team: TeamProjection
}

function selectRuns(state: SessionListState): readonly SwarmRunSlice[] {
  const runs: SwarmRunSlice[] = []
  for (const [rawId, entry] of Object.entries(state.projectionsBySession)) {
    const team = entry.values.agentTeam
    if (team === undefined) continue
    if (!(team.members.length > 1 || team.tasks.length > 0 || (team.waves?.length ?? 0) > 0 || (team.handoffs?.length ?? 0) > 0)) continue
    const id = rawId as SessionId
    const summary = state.byId[id]
    if (summary === undefined) continue
    runs.push({
      id,
      title: formatReadableSessionTitle(summary.displayTitle),
      ...(summary.cwd === undefined ? {} : { cwd: summary.cwd }),
      running: summary.running,
      updatedAt: summary.updatedAt,
      team,
    })
  }
  return runs.toSorted((a, b) => b.updatedAt - a.updatedAt)
}

function sameRuns(a: readonly SwarmRunSlice[], b: readonly SwarmRunSlice[]): boolean {
  return a.length === b.length && a.every((r, i) => {
    const other: SwarmRunSlice | undefined = b[i]
    return other !== undefined && r.id === other.id && r.title === other.title && Object.is(r.team, other.team)
  })
}

/** Services and actions injected into {@link SwarmPage}. */
export interface SwarmPageInjected {
  readonly openOrgPage: () => void
  readonly openSession: (leadSessionId: SessionId, memberSessionId?: SessionId) => void
  readonly clusterActions?: ClusterPageActions
  readonly setScope?: (scope: SwarmObservatoryScope) => void
  readonly setTab?: (tab: ClusterTab) => void
  readonly setActiveMode?: (mode: 'swarm' | 'harnessFleet') => void
  readonly setSelectedRunId?: (runId: SessionId | null) => void
  readonly timelineActions?: SwarmTimelineActions
  readonly harnessFleetActions?: HarnessFleetReadActions
  readonly hooks?: {
    readonly cluster?: ObservableSnapshot<ClusterPageState>
    readonly org?: ObservableSnapshot<OrgSnapshot>
    readonly scope?: ObservableSnapshot<SwarmObservatoryScope>
    readonly ui?: ObservableSnapshot<SwarmObservatoryUiState>
    readonly spaceScope?: ObservableSnapshot<SwarmSpaceScope>
    readonly timeline?: ObservableSnapshot<SwarmTimelineState>
    readonly harnessFleet?: ObservableSnapshot<HarnessFleetState>
  }
}

/** Complete props of {@link SwarmPage}. */
export type SwarmPageProps =
  PropsRuntime<'main'>
  & Omit<SwarmPageInjected, 'hooks'>
  & {
    readonly useCluster?: <T>(select: (state: ClusterPageState) => T) => T
    readonly useOrg?: <T>(select: (org: OrgSnapshot) => T) => T
    readonly useScope?: <T>(select: (scope: SwarmObservatoryScope) => T) => T
    readonly useUi?: <T>(select: (ui: SwarmObservatoryUiState) => T) => T
    readonly useSpaceScope?: <T>(select: (spaceScope: SwarmSpaceScope) => T) => T
    readonly useTimeline?: <T>(select: (timeline: SwarmTimelineState) => T) => T
    readonly useHarnessFleet?: <T>(select: (fleet: HarnessFleetState) => T) => T
  }
  & PropsLocale<typeof NS>

/**
 * Render the Agent cluster page (`Live`, `Map`, and `Queue` tabs with shared visibility-scoped data).
 * @param props - Runtime session hooks, cluster store selector, actions, and translator.
 * @returns Full Agent cluster page element.
 */
export function SwarmPage({
  useSessions, useSessionStatus, useCluster, useOrg, useScope, useUi, useSpaceScope, useTimeline, useHarnessFleet,
  clusterActions, timelineActions, harnessFleetActions, openOrgPage, openSession,
  setScope: legacySetScope, setTab: legacySetTab, setSelectedRunId, t,
}: SwarmPageProps) {
  const [fallbackState, setFallbackState] = useState<ClusterPageState>(INITIAL_CLUSTER_PAGE_STATE)
  const drafts = useClusterDrafts()
  const clusterSnap = useCluster?.(s => s)
  const orgRaw = clusterSnap?.org ?? useOrg?.(s => s) ?? EMPTY_ORG_SNAPSHOT
  const org = useMemo(() => withLocalizedTeamNames(orgRaw, t('team.default')), [orgRaw, t])
  const spaceScope = clusterSnap?.spaceScope ?? useSpaceScope?.(s => s) ?? EMPTY_SWARM_SPACE_SCOPE
  const scope = clusterSnap?.scope ?? useScope?.(s => s) ?? fallbackState.scope
  const legacyUi = useUi?.(s => s)
  const timeline = clusterSnap?.timeline ?? useTimeline?.(s => s)
  const fleetSnapshot = clusterSnap?.fleet ?? useHarnessFleet?.(s => s) ?? EMPTY_HARNESS_FLEET_STATE

  const tab: ClusterPrimaryTab = clusterSnap?.tab
    ?? (legacyUi?.tab !== undefined ? resolveClusterTabTarget(legacyUi.tab).tab : fallbackState.tab)
  const zoomWindow: ClusterZoomWindow = clusterSnap?.zoomWindow ?? fallbackState.zoomWindow
  const statusFilter: ClusterStatusFilter = clusterSnap?.statusFilter ?? fallbackState.statusFilter
  const selectedAgentId = clusterSnap?.selectedAgentId ?? fallbackState.selectedAgentId
  const detailsSection = clusterSnap?.detailsSection ?? (legacyUi?.activeMode === 'harnessFleet' ? 'engines' : fallbackState.detailsSection)
  const showAllFinished = clusterSnap?.showAllFinished ?? fallbackState.showAllFinished
  const queueOrder = clusterSnap?.queueOrder ?? fallbackState.queueOrder
  const readOnly = clusterSnap?.readOnly ?? org.people.some(p => p.self === true && p.spaceRole === 'guest')

  const actions = useMemo<ClusterPageActions>(() => {
    if (clusterActions !== undefined) return clusterActions
    return {
      setPageVisible: () => undefined,
      setTab: (next) => {
        const res = resolveClusterTabTarget(next)
        legacySetTab?.(res.tab)
        setFallbackState(p => ({ ...p, tab: res.tab, ...(res.details === undefined ? {} : { detailsSection: res.details }) }))
      },
      setScope: (next) => { legacySetScope?.(next); setFallbackState(p => ({ ...p, scope: next })) },
      setZoomWindow: (z) => { setFallbackState(p => ({ ...p, zoomWindow: z })) },
      stepZoom: () => undefined,
      setStatusFilter: (f) => { setFallbackState(p => ({ ...p, statusFilter: p.statusFilter === f ? 'all' : f })) },
      selectAgent: (id) => { setFallbackState(p => ({ ...p, selectedAgentId: id })) },
      loadTrace: () => undefined,
      searchWork: () => undefined,
      sendPlanWish: () => Promise.resolve(false),
      setDetailsSection: (sec) => { setFallbackState(p => ({ ...p, detailsSection: sec })) },
      setShowAllFinished: (v) => { setFallbackState(p => ({ ...p, showAllFinished: v })) },
      reorderQueue: (ids) => { setFallbackState(p => ({ ...p, queueOrder: ids })); return Promise.resolve() },
      startNewMission: () => Promise.resolve(undefined), openOrgPage, navigateSource: () => undefined,
      configureAgent: () => undefined, adoptAgent: () => Promise.resolve(undefined),
      openAgentSession: (sid, leadSid) => { if (sid !== undefined) openSession(leadSid ?? sid, sid); return Promise.resolve() },
      decidePrompt: () => Promise.resolve(false),
      sendAgentMessage: () => Promise.resolve(false),
      stopAgentWork: () => Promise.resolve(undefined),
      toggleAgentPaused: () => Promise.resolve(undefined),
      assignQueueTask: () => Promise.resolve(undefined),
      setQueueTaskPriority: () => Promise.resolve(undefined),
      runQueueTaskNow: () => Promise.resolve(undefined),
      retry: () => Promise.resolve(undefined),
    }
  }, [clusterActions, legacySetTab, legacySetScope, openOrgPage, openSession])

  useEffect(() => { actions.setPageVisible(true); return () => { actions.setPageVisible(false) } }, [actions])
  useEffect(() => {
    const syncHash = (): void => { const target = tabFromHash(); if (target !== undefined) actions.setTab(target) }
    syncHash()
    window.addEventListener('hashchange', syncHash)
    return () => { window.removeEventListener('hashchange', syncHash) }
  }, [actions])

  const runs = useSessions(selectRuns, sameRuns)
  const sessionListing = useSessions(s => s.phase === 'pending')
  const admittedRuns = useMemo(() => runs.filter(r => !spaceScope.foreignSessionIds.has(r.id)), [runs, spaceScope.foreignSessionIds])
  const pinnedRunId = legacyUi?.selectedRunId ?? null
  const activeRun = scope.kind === 'session' && scope.sessionId !== undefined
    ? admittedRuns.find(r => r.id === scope.sessionId) ?? admittedRuns[0]
    : (pinnedRunId === null ? admittedRuns[0] : admittedRuns.find(r => r.id === pinnedRunId) ?? admittedRuns[0])

  const fleet = useMemo(() => {
    const members = new Set([activeRun?.id, ...(activeRun?.team.members.map(member => member.id) ?? [])])
    const visible = fleetSnapshot.runs.flatMap((run) => {
      if (run.conversation?.startsWith('messages:') === true
        && !run.conversation.startsWith(`messages:${JSON.stringify([spaceScope.activeSpaceId]).slice(0, -1)},`)) return []
      const sid = run.conversation?.startsWith('session:') === true ? run.conversation.slice('session:'.length) : run.sessionId
      if (sid !== undefined && spaceScope.foreignSessionIds.has(sid as SessionId)) return []
      if (scope.kind === 'session' && (sid === undefined || !members.has(sid as SessionId))) return []
      if (spaceScope.foreignWorkspacePaths.some(path => isWithinWorkspacePath(run.cwd, path))) return []
      return sid === undefined || sid === run.sessionId ? [run] : [{ ...run, sessionId: sid }]
    })
    const ids = new Set(visible.map(run => run.runId))
    return { ...fleetSnapshot, runs: visible, pendingApprovals: fleetSnapshot.pendingApprovals.filter(item => ids.has(item.runId)) }
  }, [fleetSnapshot, activeRun, spaceScope, scope.kind])

  const watchedIds = useMemo(() => {
    const ids = new Set<SessionId>()
    for (const r of admittedRuns) {
      ids.add(r.id)
      for (const m of r.team.members) ids.add(m.id)
    }
    for (const ws of org.workSessions) if (ws.sessionId !== undefined) ids.add(ws.sessionId as SessionId)
    for (const run of org.runs ?? []) if (run.session !== undefined) ids.add(run.session as SessionId)
    for (const act of clusterSnap?.activities ?? []) if (act.sessionId !== undefined) ids.add(act.sessionId)
    for (const fr of fleet.runs) if (fr.sessionId !== undefined) ids.add(fr.sessionId as SessionId)
    return [...ids]
  }, [admittedRuns, org.workSessions, org.runs, clusterSnap?.activities, fleet.runs])
  const watchedSet = useMemo(() => new Set<string>(watchedIds), [watchedIds])
  const sessionProjections = useSessions(s => selectClusterSessionProjections(s, watchedSet), sameClusterSessionProjections)

  const statusRunningById = useSessionStatus((map) => {
    const out: Record<string, boolean> = {}
    for (const id of watchedIds) {
      const running = map.get(id)?.running
      if (running !== undefined) out[id] = running
    }
    return out
  }, shallowEqual)

  useEffect(() => {
    timelineActions?.notifyLiveWaveActivity?.()
  }, [timelineActions, sessionProjections, statusRunningById])

  const swarmModel = useMemo(() => {
    const liveRunning = new Map<SessionId, boolean>()
    const liveModels = new Map<SessionId, string>()
    if (activeRun !== undefined) {
      for (const m of activeRun.team.members) {
        liveRunning.set(m.id, statusRunningById[m.id] ?? sessionProjections[m.id]?.running ?? false)
        const mod = sessionProjections[m.id]?.model
        if (mod !== undefined) liveModels.set(m.id, mod)
      }
    }
    return mergeSwarmHistoryIntoModel(deriveUnifiedSwarmModel({
      team: activeRun?.team, org, liveRunning, liveModels,
      filterTeamId: scope.kind === 'team' ? scope.teamId : undefined,
      filterAgentIds: scope.agentIds,
      activeRunCount: admittedRuns.filter(r => statusRunningById[r.id] ?? r.running).length,
      isPreview: false, t,
    }), timeline, org, {
      agentsOnly: scope.kind === 'team' || (scope.agentIds?.length ?? 0) > 0,
      teams: admittedRuns,
      ...activeRun === undefined ? {} : { openSessionId: activeRun.id, ...scope.kind === 'session' ? { sessionId: activeRun.id } : {} },
    })
  }, [activeRun, org, scope, admittedRuns, statusRunningById, sessionProjections, timeline, t])

  // The scoped work set: the live view, the queue, the graph, and every number read these items and no other.
  const live = kit.useLiveWork()?.sessions
  const liveTitles = useSessions(list => Object.fromEntries((live ?? []).flatMap(({ sessionId }) => {
    const title = list.byId[sessionId as SessionId]?.displayTitle
    return title === undefined ? [] : [[sessionId, title]]
  })), shallowEqual)
  const work = useMemo(() => scopeWork(withLiveSessions(clusterSnap?.work?.items ?? [], live, liveTitles), {
    foreignSessionIds: spaceScope.foreignSessionIds,
    ...(scope.kind === 'org' && scope.agentIds === undefined ? {} : {
      ...(scope.kind === 'session' ? {
        sessionIds: new Set<string>([activeRun?.id ?? '', ...(activeRun?.team.members.map(member => member.id) ?? [])]),
      } : {
        agentIds: new Set(swarmModel.agents.flatMap(agent => [agent.residentId ?? agent.id])),
      }),
    }),
  }), [clusterSnap?.work, live, liveTitles, spaceScope.foreignSessionIds, scope, activeRun, swarmModel.agents])

  const derived = useMemo(() => deriveClusterView({
    model: swarmModel, org, sessionProjections, statusRunningById,
    roster: clusterSnap?.roster ?? null, activities: clusterSnap?.activities ?? [],
    fleet, zoomWindow, statusFilter, selectedAgentId, queueOrder, work,
    sessionScoped: scope.kind === 'session', activeLeadSessionId: activeRun?.id ?? null,
    readOnly, nowMs: Date.now(), t,
  }), [
    swarmModel, org, sessionProjections, statusRunningById, clusterSnap?.roster, clusterSnap?.activities,
    fleet, zoomWindow, statusFilter, selectedAgentId, queueOrder, work, scope.kind, activeRun?.id, readOnly, t,
  ])

  const figures = useMemo(() => {
    const agentIds = new Set(derived.allAgents.flatMap(agent => [agent.id, ...agent.residentId === undefined ? [] : [agent.residentId]]))
    const runsInScope = derived.records.filter(run => scope.kind === 'org' || agentIds.has(run.agent))
    const names = new Map(org.people.map(person => [person.id, person.name]))
    for (const agent of derived.allAgents) names.set(agent.residentId ?? agent.id, agent.name)
    const now = Date.now()
    return { data: clusterFigures(runsInScope, now), names, now }
  }, [derived.allAgents, derived.records, org.people, scope.kind])

  const errorMsg = clusterSnap?.error ?? null
  const [dismissedError, dismissError] = useState<string | null>(null)
  useEffect(() => { dismissError(null) }, [errorMsg])
  const isLoading = clusterSnap !== undefined
    ? (clusterSnap.loading || (clusterSnap.work === null && !clusterSnap.workFailed)
      || (sessionListing && clusterSnap.sessionListSettled !== true && errorMsg === null))
    : (sessionListing && derived.allAgents.length === 0)

  useEffect(() => {
    if (isLoading || setSelectedRunId === undefined) return
    const nextId = activeRun?.id ?? null
    if (pinnedRunId !== nextId) setSelectedRunId(nextId)
  }, [activeRun?.id, isLoading, pinnedRunId, setSelectedRunId])

  const activeTeam = scope.kind === 'team' ? org.teams.find(tm => tm.id === scope.teamId) : undefined
  const activeScopeLabel = scope.kind === 'session'
    ? (activeRun?.title ?? t('page.runSessionFallback'))
    : (activeTeam?.name ?? t('cluster.allTeams'))

  const hasOrgSource = useOrg !== undefined || useCluster !== undefined
  const scopeMenuItems = [
    { id: 'org', label: t('cluster.allTeams'), checked: scope.kind === 'org', role: 'menuitemradio' as const, onSelect: () => { actions.setScope(DEFAULT_OBSERVATORY_SCOPE) } },
    ...org.teams.map(tm => ({
      id: tm.id, label: tm.name, checked: activeTeam?.id === tm.id, role: 'menuitemradio' as const,
      onSelect: () => { actions.setScope({ kind: 'team', teamId: tm.id }) },
    })),
    ...admittedRuns.map(run => ({
      id: run.id, label: formatReadableSessionTitle(run.title, t('page.runSessionFallback')),
      checked: scope.kind === 'session' && scope.sessionId === run.id,
      role: 'menuitemradio' as const,
      onSelect: () => { setSelectedRunId?.(run.id); actions.setScope({ kind: 'session', sessionId: run.id }) },
    })),
    ...(scope.kind === 'session' && activeRun !== undefined
      ? [{ type: 'sep' as const }, { id: 'open-run', label: t('page.openSession'), onSelect: () => { openSession(activeRun.id) } }]
      : []),
    ...(hasOrgSource ? [{ type: 'sep' as const }, { id: 'manage-org', label: t('page.manageOrg'), onSelect: openOrgPage }] : []),
  ]

  const detailsMenuItems: { readonly id: ClusterDetailsSection; readonly label: string; readonly onSelect: () => void }[] = [
    { id: 'trace', label: t('cluster.detailsTrace'), onSelect: () => { actions.setDetailsSection('trace') } },
    { id: 'context', label: t('cluster.detailsContext'), onSelect: () => { actions.setDetailsSection('context') } },
    { id: 'governance', label: t('cluster.detailsGovernance'), onSelect: () => { actions.setDetailsSection('governance') } },
    { id: 'engines', label: t('cluster.detailsEngines'), onSelect: () => { actions.setDetailsSection('engines') } },
  ]

  const agentStates = useMemo(() => new Map(derived.allAgents.map(agent => [agent.id, agent.state])), [derived.allAgents])

  return (
    <div className={css.page} data-swarm-page>
      <header className={css.head} data-page-bar-wraps="" data-window-drag>
        <h1 className={css.pageTitle}>{t('page.title')}</h1>
        <div className={css.headRight}>
          {clusterSnap?.offline === true && (
            <span className={css.inlineNotice} role="status"><IconWifiOffOutlineRegular size={14} /><span>{t('cluster.offlineNotice')}</span></span>
          )}
          {readOnly && (
            <span className={css.inlineNotice} role="status"><IconLockOutlineRegular size={14} /><span>{t('cluster.viewOnlyNotice')}</span></span>
          )}
          <kit.Menu
            label={t('cluster.detailsMenu')} align="end" width={220} items={detailsMenuItems}
            trigger={({ open: _open, ...btn }) => (
              <Button variant="ghost" size="sm" {...btn}><span>{t('cluster.detailsMenu')}</span><IconChevronDownOutlineMedium size={14} /></Button>
            )}
          />
          {!readOnly && (
            <Button variant="primary" size="sm" onClick={() => { void actions.startNewMission() }}>
              <IconPlusOutlineMedium size={14} /><span>{t('cluster.newMission')}</span>
            </Button>
          )}
        </div>
      </header>

      <ClusterSubbar
        tab={tab} zoomWindow={zoomWindow} statusFilter={statusFilter} activeScopeLabel={activeScopeLabel}
        scopeMenuItems={scopeMenuItems} derived={derived} actions={actions} loading={isLoading}
        t={t}
      />

      {!isLoading && errorMsg !== null && errorMsg !== dismissedError && derived.allAgents.length > 0 && (
        <ErrorBar onDismiss={() => { dismissError(errorMsg) }}>
          <span>{errorMsg}</span>
          <Button variant="secondary" size="xs" onClick={() => { void actions.retry() }}>{t('cluster.retry')}</Button>
        </ErrorBar>
      )}

      <div className={css.bodyArea} data-active-view={tab}>
        {isLoading ? (
          <div className={css.skeletonSplit} aria-busy="true">
            <div className={css.skeletonLanes}>
              <Skeleton width="100%" height={32} /><Skeleton width="100%" height={76} /><Skeleton width="100%" height={76} />
            </div>
            <div className={css.skeletonDetail}>
              <Skeleton width="100%" height={56} /><Skeleton width="100%" height={108} /><Skeleton width="100%" height={140} />
            </div>
          </div>
        ) : (errorMsg !== null && derived.allAgents.length === 0) || (clusterSnap?.workFailed === true && clusterSnap.work === null) ? (
          <ErrorState
            illustration={clusterSnap?.offline === true ? 'offline' : 'error'}
            title={t('cluster.loadErrorTitle')} desc={errorMsg ?? t('work.unanswered')} retryLabel={t('cluster.retry')} onRetry={() => { void actions.retry() }}
          />
        ) : tab === 'map' ? (
          <ClusterGraphView
            spaceName={activeScopeLabel} items={work} traces={clusterSnap?.traces ?? {}} onUnfold={actions.loadTrace}
            search={clusterSnap?.search} onSearch={actions.searchWork}
            onOpenSession={(sessionId) => { void actions.openAgentSession(sessionId) }} t={t}
          />
        ) : tab === 'queue' ? (
          <ClusterQueueView derived={derived} readOnly={readOnly} actions={actions} t={t} />
        ) : (
          <>
            <ClusterFigures figures={figures.data} names={figures.names} now={figures.now} t={t} />
            <ClusterLiveView
              derived={derived} statusFilter={statusFilter} showAllFinished={showAllFinished} readOnly={readOnly} actions={actions}
              t={t} drafts={drafts}
            />
          </>
        )}
      </div>

      <ClusterDetailsSheet
        loading={clusterSnap?.loading === true || timeline?.loading === true || fleet.loading}
        section={detailsSection} model={swarmModel} agentStates={agentStates} fleet={fleet}
        {...(harnessFleetActions === undefined ? {} : { fleetActions: harnessFleetActions })}
        {...(timeline === undefined ? {} : { timeline })}
        {...(timelineActions === undefined ? {} : { timelineActions })}
        actions={actions} t={t}
      />
    </div>
  )
}
