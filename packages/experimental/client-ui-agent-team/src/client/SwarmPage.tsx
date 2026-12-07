/** Unified Org & Swarm Observatory registered as a first-class primary sidebar destination. */

import { useEffect, useMemo, useState } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import {
  formatReadableSessionTitle,
  type SessionListState,
} from '@moonweaveai/orsus-api-session-controller/client'
import type { TeamProjection } from '@moonweaveai/orsus-experimental-agent-team/client'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type { NS } from './locales.ts'
import {
  DEFAULT_OBSERVATORY_SCOPE,
  EMPTY_ORG_SNAPSHOT,
  EMPTY_SWARM_SPACE_SCOPE,
  type OrgSnapshot,
  type SwarmObservatoryScope,
  type SwarmSpaceScope,
} from './org-swarm-store.ts'
import {
  buildPreviewSwarmModel,
  deriveUnifiedSwarmModel,
  mergeSwarmHistoryIntoModel,
  type SwarmViewId,
} from './swarm-data.ts'
import type { SwarmTimelineActions, SwarmTimelineState } from './swarm-timeline-store.ts'
import {
  EMPTY_HARNESS_FLEET_STATE,
  type HarnessFleetActions,
  type HarnessFleetState,
} from './harness-fleet-store.ts'
import { HarnessFleetView } from './views/HarnessFleetView.tsx'
import { SwarmWorkbench } from './SwarmWorkbench.tsx'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import css from './SwarmWorkbench.module.css'

/** Persistent UI selections for the Swarm Observatory surviving re-renders and tab switches. */
export interface SwarmObservatoryUiState {
  /** User-selected Affect-UI view id, or null before explicit choice. */
  readonly activeView: SwarmViewId | null
  /** User-selected top-level workbench mode (`'swarm'` or `'harnessFleet'`). */
  readonly activeMode?: 'swarm' | 'harnessFleet' | undefined
  /** User-selected cross-surface wave/run entry id, or null for the default entry. */
  readonly activeEntryId: string | null
  /** Pinned Swarm run session id so live updates to other runs never hijack inspection. */
  readonly selectedRunId: SessionId | null
}

/** Baseline persistent UI state for {@link SwarmPage}. */
export const DEFAULT_OBSERVATORY_UI_STATE: SwarmObservatoryUiState = Object.freeze({
  activeView: null,
  activeEntryId: null,
  selectedRunId: null,
})

interface SwarmSessionRunSlice {
  readonly id: SessionId
  readonly title: string
  readonly cwd?: string
  readonly summaryRunning: boolean
  readonly updatedAt: number
  readonly team: TeamProjection
}

interface SwarmSessionsSlice {
  readonly runs: readonly SwarmSessionRunSlice[]
  readonly memberRunning: Readonly<Record<string, boolean>>
  readonly memberModels: Readonly<Record<string, string>>
}

function normalizePathRoot(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= 1) return trimmed
  const stripped = trimmed.replace(/[/\\]+$/u, '')
  return stripped.length > 0 ? stripped : trimmed
}

function pathInsideRoot(candidatePath: string, rootPath: string): boolean {
  const target = normalizePathRoot(candidatePath)
  const root = normalizePathRoot(rootPath)
  if (target === '' || root === '') return false
  if (target === root) return true
  if (root === '/' || root === '\\') return target.startsWith(root)
  return target.startsWith(`${root}/`) || target.startsWith(`${root}\\`)
}

function isSwarmRunAdmittedInSpace(
  run: SwarmSessionRunSlice,
  org: OrgSnapshot,
  orgAgentIds: ReadonlySet<string>,
  spaceScope: SwarmSpaceScope,
): boolean {
  if (spaceScope.foreignSessionIds.has(run.id)) return false
  const runCwd = run.cwd
  if (runCwd !== undefined && spaceScope.foreignWorkspacePaths.some(root => pathInsideRoot(runCwd, root))) {
    return false
  }
  if (spaceScope.activeSpaceId === null) return true
  if (org.workSessions.some(row => row.sessionId === run.id || row.id === run.id)) return true
  if (spaceScope.boundSessionIds.has(run.id)) return true
  if (runCwd !== undefined && spaceScope.allowedWorkspacePaths.some(root => pathInsideRoot(runCwd, root))) {
    return true
  }
  if (run.team.members.some(member => member.residentId !== undefined && orgAgentIds.has(member.residentId))) {
    return true
  }
  return false
}

function hasSwarmTeamActivity(team: TeamProjection): boolean {
  return team.members.length > 1
    || team.tasks.length > 0
    || (team.waves?.length ?? 0) > 0
    || (team.handoffs?.length ?? 0) > 0
    || (team.insights?.length ?? 0) > 0
}

function selectSwarmSessionsSlice(state: SessionListState): SwarmSessionsSlice {
  const runs: SwarmSessionRunSlice[] = []
  const memberRunning: Record<string, boolean> = {}
  const memberModels: Record<string, string> = {}

  for (const [rawId, entry] of Object.entries(state.projectionsBySession)) {
    const team = entry.values.agentTeam
    if (team === undefined || !hasSwarmTeamActivity(team)) continue
    const id = rawId as SessionId
    const summary = state.byId[id]
    if (summary === undefined) continue
    runs.push({
      id,
      title: formatReadableSessionTitle(summary.displayTitle),
      ...summary.cwd === undefined ? {} : { cwd: summary.cwd },
      summaryRunning: summary.running,
      updatedAt: summary.updatedAt,
      team,
    })
    for (const member of team.members) {
      memberRunning[member.id] = state.byId[member.id]?.running ?? false
      const selection = state.projectionsBySession[member.id]?.values.modelSelection
      const model = (selection?.next ?? selection?.lastUsed)?.model
      if (model !== undefined) memberModels[member.id] = model
    }
  }

  runs.sort((left, right) => right.updatedAt - left.updatedAt)
  return { runs, memberRunning, memberModels }
}

function sameSwarmSessionsSlice(prev: SwarmSessionsSlice, next: SwarmSessionsSlice): boolean {
  if (prev === next) return true
  if (prev.runs.length !== next.runs.length) return false
  if (!shallowEqual(prev.memberRunning, next.memberRunning)) return false
  if (!shallowEqual(prev.memberModels, next.memberModels)) return false
  const nextById = new Map(next.runs.map(run => [run.id, run]))
  for (const prevRun of prev.runs) {
    const nextRun = nextById.get(prevRun.id)
    if (nextRun === undefined) return false
    if (prevRun.title !== nextRun.title) return false
    if (prevRun.cwd !== nextRun.cwd) return false
    if (prevRun.summaryRunning !== nextRun.summaryRunning) return false
    if (!Object.is(prevRun.team, nextRun.team)) return false
  }
  return true
}

/** Actions injected into the full-screen Swarm Observatory page. */
export interface SwarmPageInjected {
  /** Create and open a fresh Work Session with Composer Swarm Mode pre-enabled. */
  readonly createSwarmSession: (options?: { readonly teamId?: string; readonly agentIds?: readonly string[] }) => Promise<void>
  /** Navigate directly to the `组织与智能体` (`org-chart`) management page. */
  readonly openOrgPage: () => void
  /** Open one Lead or teammate session in the main Conversation view. */
  readonly openSession: (leadSessionId: SessionId, memberSessionId?: SessionId) => void
  /** Optional callback to settle an inline Inbox approval item (`Approve` / `Deny`). */
  readonly decideApproval?: (waitingId: string, decision: 'approved' | 'denied') => Promise<void>
  /** Optional setter for the shared Observatory scope filter. */
  readonly setScope?: (scope: SwarmObservatoryScope) => void
  /** Optional setter persisting the active Affect-UI view across re-renders and tab switches. */
  readonly setActiveView?: (view: SwarmViewId) => void
  /** Optional setter persisting the active workbench mode (`'swarm'` or `'harnessFleet'`). */
  readonly setActiveMode?: (mode: 'swarm' | 'harnessFleet') => void
  /** Optional setter persisting the selected cross-surface entry across re-renders and tab switches. */
  readonly setActiveEntryId?: (entryId: string | null) => void
  /** Optional setter pinning the selected Swarm run session id. */
  readonly setSelectedRunId?: (runId: SessionId | null) => void
  /** Optional interactive controls for the durable full-lifecycle timeline scrubber. */
  readonly timelineActions?: SwarmTimelineActions
  /** Optional interactive controls for the Orca-style Harness Fleet Console. */
  readonly harnessFleetActions?: HarnessFleetActions
  /** Optional reactive stores bound by the renderer into selector hooks. */
  readonly hooks?: {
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
    readonly useOrg?: <T>(select: (org: OrgSnapshot) => T) => T
    readonly useScope?: <T>(select: (scope: SwarmObservatoryScope) => T) => T
    readonly useUi?: <T>(select: (ui: SwarmObservatoryUiState) => T) => T
    readonly useSpaceScope?: <T>(select: (spaceScope: SwarmSpaceScope) => T) => T
    readonly useTimeline?: <T>(select: (timeline: SwarmTimelineState) => T) => T
    readonly useHarnessFleet?: <T>(select: (fleet: HarnessFleetState) => T) => T
  }
  & PropsLocale<typeof NS>

/**
 * Unified Org & Swarm Observatory page displaying live workspace Org members, teams, roles,
 * active/recent Swarm sessions, and all 15 Affect-UI views without trapping users in an isolated form.
 * @param props - session hooks, live Org hook, navigation actions, and localized translator.
 * @returns full-screen Affect-UI Observatory page.
 */
export function SwarmPage({
  useSessions,
  useSessionStatus,
  useOrg,
  useScope,
  useUi,
  useSpaceScope,
  useTimeline,
  useHarnessFleet,
  timelineActions,
  harnessFleetActions,
  createSwarmSession,
  openOrgPage,
  openSession,
  decideApproval,
  setScope,
  setActiveView,
  setActiveMode,
  setActiveEntryId,
  setSelectedRunId,
  t,
}: SwarmPageProps) {
  const [localScope, setLocalScope] = useState<SwarmObservatoryScope>(DEFAULT_OBSERVATORY_SCOPE)
  const [localUi, setLocalUi] = useState<SwarmObservatoryUiState>(DEFAULT_OBSERVATORY_UI_STATE)
  const [previewEnabled, setPreviewEnabled] = useState(false)
  const [creating, setCreating] = useState(false)

  const org = useOrg?.(state => state) ?? EMPTY_ORG_SNAPSHOT
  const spaceScope = useSpaceScope?.(state => state) ?? EMPTY_SWARM_SPACE_SCOPE
  const timeline = useTimeline?.(state => state)
  const harnessFleet = useHarnessFleet?.(state => state) ?? EMPTY_HARNESS_FLEET_STATE
  const sharedScope = useScope?.(state => state)
  const scope = sharedScope ?? localScope
  const sharedUi = useUi?.(state => state)
  const ui = sharedUi ?? localUi
  const activeMode = ui.activeMode ?? 'swarm'

  const updateActiveView = (view: SwarmViewId): void => {
    if (setActiveView !== undefined) setActiveView(view)
    else setLocalUi(prev => (prev.activeView === view ? prev : { ...prev, activeView: view }))
  }

  const updateActiveMode = (mode: 'swarm' | 'harnessFleet'): void => {
    if (setActiveMode !== undefined) setActiveMode(mode)
    else setLocalUi(prev => (prev.activeMode === mode ? prev : { ...prev, activeMode: mode }))
  }

  const updateActiveEntryId = (entryId: string | null): void => {
    if (setActiveEntryId !== undefined) setActiveEntryId(entryId)
    else setLocalUi(prev => (prev.activeEntryId === entryId ? prev : { ...prev, activeEntryId: entryId }))
  }

  const updateSelectedRunId = (runId: SessionId | null): void => {
    if (setSelectedRunId !== undefined) setSelectedRunId(runId)
    else setLocalUi(prev => (prev.selectedRunId === runId ? prev : { ...prev, selectedRunId: runId }))
  }

  const updateScope = (next: SwarmObservatoryScope): void => {
    setPreviewEnabled(false)
    updateActiveMode('swarm')
    if (next.kind === 'session' && next.sessionId !== undefined) {
      updateSelectedRunId(next.sessionId)
    }
    if (setScope !== undefined) setScope(next)
    else setLocalScope(next)
  }

  const sessionsSlice = useSessions(selectSwarmSessionsSlice, sameSwarmSessionsSlice)

  const admittedRuns = useMemo(() => {
    const orgAgentIds = new Set(
      org.people.filter(person => person.kind === 'agent').map(person => person.id),
    )
    return sessionsSlice.runs.filter(run => isSwarmRunAdmittedInSpace(run, org, orgAgentIds, spaceScope))
  }, [sessionsSlice.runs, org, spaceScope])

  const watchedStatusIds = useMemo(() => {
    const ids = new Set<SessionId>()
    for (const run of admittedRuns) {
      ids.add(run.id)
      for (const member of run.team.members) ids.add(member.id)
    }
    return [...ids]
  }, [admittedRuns])

  const statusRunningById = useSessionStatus(
    (state) => {
      const out: Record<string, boolean> = {}
      for (const id of watchedStatusIds) {
        const running = state.get(id)?.running
        if (running !== undefined) out[id] = running
      }
      return out
    },
    shallowEqual,
  )

  const swarmRuns = useMemo(() => admittedRuns.map(run => ({
    id: run.id,
    title: formatReadableSessionTitle(run.title, t('page.runSessionFallback')),
    running: statusRunningById[run.id] ?? run.summaryRunning,
    updatedAt: run.updatedAt,
    team: run.team,
  })), [admittedRuns, statusRunningById, t])

  const pinnedRunId = ui.selectedRunId
  const activeRunId: SessionId | null = scope.kind === 'session' && scope.sessionId !== undefined
    ? (swarmRuns.some(run => run.id === scope.sessionId)
      ? scope.sessionId
      : (pinnedRunId !== null && swarmRuns.some(run => run.id === pinnedRunId)
        ? pinnedRunId
        : (swarmRuns[0]?.id ?? null)))
    : (scope.kind === 'org'
      ? (pinnedRunId !== null && swarmRuns.some(run => run.id === pinnedRunId)
        ? pinnedRunId
        : (swarmRuns[0]?.id ?? null))
      : null)

  useEffect(() => {
    if (scope.kind === 'org' && activeRunId !== null && pinnedRunId !== activeRunId) {
      updateSelectedRunId(activeRunId)
    }
  }, [scope.kind, activeRunId, pinnedRunId])

  const liveModel = useMemo(() => {
    const activeRun = activeRunId === null
      ? undefined
      : swarmRuns.find(run => run.id === activeRunId)
    const team = activeRun?.team
    const liveRunning = new Map<SessionId, boolean>()
    const liveModels = new Map<SessionId, string>()
    if (team !== undefined) {
      for (const member of team.members) {
        const running = statusRunningById[member.id] ?? sessionsSlice.memberRunning[member.id] ?? false
        liveRunning.set(member.id, running)
        const model = sessionsSlice.memberModels[member.id]
        if (model !== undefined) liveModels.set(member.id, model)
      }
    }
    return deriveUnifiedSwarmModel({
      team,
      org,
      liveRunning,
      liveModels,
      filterTeamId: scope.kind === 'team' ? scope.teamId : undefined,
      filterAgentIds: scope.agentIds,
      activeRunCount: swarmRuns.filter(run => run.running).length,
      isPreview: false,
      t,
    })
  }, [activeRunId, swarmRuns, statusRunningById, sessionsSlice.memberRunning, sessionsSlice.memberModels, org, scope, t])

  const mergedLiveModel = useMemo(
    () => mergeSwarmHistoryIntoModel(liveModel, timeline, org),
    [liveModel, timeline, org],
  )

  const previewModel = useMemo(
    () => (previewEnabled ? buildPreviewSwarmModel(t, org) : null),
    [previewEnabled, t, org],
  )

  const displayedModel = previewEnabled && previewModel !== null ? previewModel : mergedLiveModel
  const hasHistory = timeline !== undefined && (timeline.totalSpans > 0 || timeline.totalWaves > 0)
  const hasAnyLiveData = displayedModel.agents.length > 0
    || displayedModel.owners.length > 0
    || displayedModel.orgTeams.length > 0
    || displayedModel.spans.length > 0
    || displayedModel.waves.length > 0
    || hasHistory

  const handleNewSwarmSession = async (): Promise<void> => {
    if (creating) return
    setCreating(true)
    try {
      await createSwarmSession({
        ...scope.teamId === undefined ? {} : { teamId: scope.teamId },
        ...scope.agentIds === undefined ? {} : { agentIds: scope.agentIds },
      })
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className={`${css.auiRoot} ${css.page}`} data-swarm-page>
      <header className={css.pageHeader}>
        <div className={css.pageHeading}>
          <div className={css.pageTitleRow}>
            <SwarmSidebarIcon size={18} active />
            <h1 className={css.pageTitle}>{t('page.title')}</h1>
          </div>
          <p className={css.pageSummary}>
            {t('page.summary', {
              members: String(liveModel.orgCounts.members),
              teams: String(liveModel.orgCounts.teams),
              agents: String(liveModel.orgCounts.agents),
              runs: String(liveModel.orgCounts.activeRuns),
            })}
          </p>
        </div>

        <div className={css.headerActions}>
          <button
            type="button"
            className={css.btn}
            onClick={() => { setPreviewEnabled(current => !current) }}
          >
            {t(previewEnabled ? 'page.previewExit' : 'page.previewToggle')}
          </button>
          <button
            type="button"
            className={css.btn}
            onClick={openOrgPage}
          >
            {t('page.manageOrg')} ↗
          </button>
          <button
            type="button"
            className={`${css.btn} ${css.btnPrimary}`}
            disabled={creating}
            onClick={() => { void handleNewSwarmSession() }}
          >
            + {t('page.newSwarmSession')}
          </button>
        </div>
      </header>

      <div className={css.scopeBar}>
        <div className={css.scopePills} role="tablist" aria-label={t('page.runsTitle')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'swarm' && !previewEnabled && scope.kind === 'org'}
            className={activeMode === 'swarm' && !previewEnabled && scope.kind === 'org'
              ? `${css.scopeTab} ${css.scopeTabActive}`
              : css.scopeTab}
            onClick={() => { updateScope({ kind: 'org' }) }}
          >
            {t('page.scopeOverview')}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'harnessFleet'}
            data-page-tab="harness-fleet"
            className={activeMode === 'harnessFleet' ? `${css.scopeTab} ${css.scopeTabActive}` : css.scopeTab}
            onClick={() => {
              setPreviewEnabled(false)
              updateActiveMode('harnessFleet')
            }}
          >
            {t('harness.tab')}
          </button>

          {org.teams.map((orgTeam) => {
            const active = !previewEnabled && scope.kind === 'team' && scope.teamId === orgTeam.id
            return (
              <button
                key={orgTeam.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? `${css.scopeTab} ${css.scopeTabActive}` : css.scopeTab}
                onClick={() => { updateScope({ kind: 'team', teamId: orgTeam.id }) }}
              >
                {t('page.scopeTeamPrefix', { name: orgTeam.name })}
              </button>
            )
          })}

          {swarmRuns.map((run) => {
            const active = !previewEnabled && scope.kind === 'session' && activeRunId === run.id
            return (
              <button
                key={run.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? `${css.scopeTab} ${css.scopeTabActive}` : css.scopeTab}
                onClick={() => { updateScope({ kind: 'session', sessionId: run.id }) }}
              >
                <span
                  className={run.running ? `${css.statusDot} ${css.statusDotRunning}` : `${css.statusDot} ${css.statusDotDone}`}
                  aria-hidden="true"
                />
                <span>{run.title}</span>
              </button>
            )
          })}
        </div>

        {activeRunId !== null && !previewEnabled && (
          <button
            type="button"
            className={css.btnQuiet}
            onClick={() => { openSession(activeRunId) }}
          >
            {t('page.openSession')} ↗
          </button>
        )}
      </div>

      {activeMode === 'harnessFleet' && !hasAnyLiveData
        ? (
          <HarnessFleetView
            state={harnessFleet}
            actions={harnessFleetActions}
            t={t}
          />
        )
        : hasAnyLiveData
          ? (
            <SwarmWorkbench
              model={displayedModel}
              t={t}
              activeView={ui.activeView ?? (swarmRuns.length === 0 && !hasHistory && !previewEnabled ? 'org' : 'lanes')}
              onViewChange={updateActiveView}
              activeMode={activeMode}
              onModeChange={updateActiveMode}
              harnessFleet={harnessFleet}
              {...harnessFleetActions === undefined ? {} : { harnessFleetActions }}
              {...ui.activeEntryId === null ? {} : { activeEntryId: ui.activeEntryId }}
              onSelectEntry={(entryId) => { updateActiveEntryId(entryId) }}
              onExitPreview={() => { setPreviewEnabled(false) }}
              {...!previewEnabled && timeline !== undefined ? { timeline } : {}}
              {...!previewEnabled && timelineActions !== undefined ? { timelineActions } : {}}
              {...decideApproval === undefined ? {} : { onDecideApproval: decideApproval }}
              onOpenAgent={(agent) => {
                if (activeRunId !== null && agent.sessionId !== undefined) {
                  openSession(activeRunId, agent.sessionId)
                } else if (agent.residentId !== undefined) {
                  void createSwarmSession({ agentIds: [agent.residentId] })
                }
              }}
            />
          )
          : (
            <div className={css.auiTray}>
              <div className={css.auiCard}>
                <div className={css.emptyNotice}>
                  <span>{t('page.noRuns')}</span>
                </div>
              </div>
            </div>
          )}
    </div>
  )
}
