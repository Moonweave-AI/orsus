/** Unified Org & Swarm Observatory registered as a first-class primary sidebar destination. */

import { useMemo, useState } from 'react'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-session/client'
import type { NS } from './locales.ts'
import {
  DEFAULT_OBSERVATORY_SCOPE,
  EMPTY_ORG_SNAPSHOT,
  type OrgSnapshot,
  type SwarmObservatoryScope,
} from './org-swarm-store.ts'
import { buildPreviewSwarmModel, deriveUnifiedSwarmModel } from './swarm-data.ts'
import { SwarmWorkbench } from './SwarmWorkbench.tsx'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import css from './SwarmWorkbench.module.css'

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
  /** Optional reactive stores bound by the renderer into selector hooks. */
  readonly hooks?: {
    readonly org?: ObservableSnapshot<OrgSnapshot>
    readonly scope?: ObservableSnapshot<SwarmObservatoryScope>
  }
}

/** Complete props of {@link SwarmPage}. */
export type SwarmPageProps =
  PropsRuntime<'main'>
  & Omit<SwarmPageInjected, 'hooks'>
  & {
    readonly useOrg?: <T>(select: (org: OrgSnapshot) => T) => T
    readonly useScope?: <T>(select: (scope: SwarmObservatoryScope) => T) => T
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
  createSwarmSession,
  openOrgPage,
  openSession,
  decideApproval,
  setScope,
  t,
}: SwarmPageProps) {
  const [localScope, setLocalScope] = useState<SwarmObservatoryScope>(DEFAULT_OBSERVATORY_SCOPE)
  const [previewEnabled, setPreviewEnabled] = useState(false)
  const [creating, setCreating] = useState(false)

  const org = useOrg?.(state => state) ?? EMPTY_ORG_SNAPSHOT
  const sharedScope = useScope?.(state => state)
  const scope = sharedScope ?? localScope
  const updateScope = (next: SwarmObservatoryScope): void => {
    setPreviewEnabled(false)
    if (setScope !== undefined) setScope(next)
    else setLocalScope(next)
  }

  const sessionsSnapshot = useSessions(state => state)
  const statuses = useSessionStatus(state => state)

  const swarmRuns = useMemo(() => {
    const runs: Array<{
      readonly id: SessionId
      readonly title: string
      readonly running: boolean
      readonly updatedAt: number
    }> = []
    for (const [rawId, entry] of Object.entries(sessionsSnapshot.projectionsBySession)) {
      const team = entry?.values.agentTeam
      if (team === undefined) continue
      const hasActivity = team.members.length > 1
        || team.tasks.length > 0
        || (team.waves?.length ?? 0) > 0
        || (team.handoffs?.length ?? 0) > 0
        || (team.insights?.length ?? 0) > 0
      if (!hasActivity) continue
      const id = rawId as SessionId
      const summary = sessionsSnapshot.byId[id]
      runs.push({
        id,
        title: summary?.displayTitle || t('page.runSessionFallback'),
        running: statuses.get(id)?.running ?? summary?.running ?? false,
        updatedAt: summary?.updatedAt ?? 0,
      })
    }
    return runs.toSorted((left, right) => right.updatedAt - left.updatedAt)
  }, [sessionsSnapshot, statuses, t])

  const activeRunId: SessionId | null = scope.kind === 'session' && scope.sessionId !== undefined
    ? (swarmRuns.some(run => run.id === scope.sessionId) ? scope.sessionId : (swarmRuns[0]?.id ?? null))
    : (scope.kind === 'org' ? (swarmRuns[0]?.id ?? null) : null)

  const liveModel = useMemo(() => {
    const team = activeRunId === null
      ? undefined
      : sessionsSnapshot.projectionsBySession[activeRunId]?.values.agentTeam
    const liveRunning = new Map<SessionId, boolean>()
    const liveModels = new Map<SessionId, string>()
    if (team !== undefined) {
      for (const member of team.members) {
        const running = statuses.get(member.id)?.running ?? sessionsSnapshot.byId[member.id]?.running ?? false
        liveRunning.set(member.id, running)
        const selection = sessionsSnapshot.projectionsBySession[member.id]?.values.modelSelection
        const model = (selection?.next ?? selection?.lastUsed)?.model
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
  }, [activeRunId, sessionsSnapshot, statuses, org, scope, swarmRuns, t])

  const previewModel = useMemo(
    () => (previewEnabled ? buildPreviewSwarmModel(t, org) : null),
    [previewEnabled, t, org],
  )

  const displayedModel = previewEnabled && previewModel !== null ? previewModel : liveModel
  const hasAnyLiveData = displayedModel.agents.length > 0 || displayedModel.owners.length > 0 || displayedModel.orgTeams.length > 0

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
            aria-selected={!previewEnabled && scope.kind === 'org'}
            className={!previewEnabled && scope.kind === 'org' ? `${css.scopeTab} ${css.scopeTabActive}` : css.scopeTab}
            onClick={() => { updateScope({ kind: 'org' }) }}
          >
            {t('page.scopeOverview')}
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

      {hasAnyLiveData
        ? (
          <SwarmWorkbench
            model={displayedModel}
            t={t}
            initialView={swarmRuns.length === 0 && !previewEnabled ? 'org' : 'lanes'}
            onExitPreview={() => { setPreviewEnabled(false) }}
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
