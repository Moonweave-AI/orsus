/** The chat header's team button and its panel: who is on this chat's team, what waits, and the team's steps. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  TeamMemberProjection,
  TeamProjection,
  TeamTaskView as TeamTask,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import {
  Button, EmptyState,
  IconButton,
  IconCloseOutlineRegular,
  Skeleton,
  StateDot,
  Tag,
  TaskStatusIcon,
  type TaskStatusIconStatus,
  conceptIcons,
  isComposingKey,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import { withLocalizedTeamNames } from './org-swarm-store.ts'
import { deriveUnifiedSwarmModel, mergeSwarmHistoryIntoModel } from './swarm-data.ts'
import { deriveClusterView, sameClusterSessionProjections, selectClusterSessionProjections } from './cluster-model.ts'
import { buildMissionGraph } from './cluster-graph-queue.ts'
import { categoryHueOf } from './cluster-format.ts'
import type { ClusterAgentItem, ClusterMissionGroup, ClusterPageActions, ClusterPageState } from './cluster-types.ts'
import { ClusterInlineQuestionBox } from './ClusterDetailPanel.tsx'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import css from './TeamPanel.module.css'

/** Business actions injected by the browser plugin. */
export interface TeamPanelInjected {
  /** Open a roster Session from the current conversation. */
  openTeammate: (sessionId: SessionId, childSessionId: SessionId) => void
  /** Open or close the team panel for the active conversation. */
  setOpen: (open: boolean) => void
  /** Show this chat's team on the Agent cluster page. */
  openClusterPage: (leadSessionId: SessionId, tab: 'live' | 'map') => void
  /** The Agent cluster page's own actions, which also answer requests and load its records. */
  clusterActions: ClusterPageActions
  /** Private reactive sources bound to framework selector hooks. */
  hooks: {
    open: ObservableSnapshot<boolean>
    cluster: ObservableSnapshot<ClusterPageState>
  }
}

/** Durable lifecycle overlaid with the member Session's live turn activity. */
type MemberStatus = 'running' | 'inactive' | 'provisioning' | 'failed'

/** Full props of the Team panel host. */
export type TeamPanelProps =
  PropsRuntime<'conversation.session.header.actions'>
  & Omit<TeamPanelInjected, 'hooks'>
  & {
    useOpen: <T>(select: (open: boolean) => T) => T
    useCluster: <T>(select: (state: ClusterPageState) => T) => T
  }
  & PropsLocale<typeof NS>

function statusKey(status: TeamTask['status']): TeamKey {
  switch (status) {
    case 'pending': return 'status.pending'
    case 'in_progress': return 'status.in_progress'
    case 'completed': return 'status.completed'
    /* v8 ignore next -- Team views omit deleted task tombstones. */
    case 'deleted': return 'status.completed'
  }
}

function stepIcon(status: TeamTask['status']): TaskStatusIconStatus {
  switch (status) {
    case 'pending': return 'todo'
    case 'in_progress': return 'progress'
    case 'completed': return 'done'
    /* v8 ignore next -- Team views omit deleted task tombstones. */
    case 'deleted': return 'done'
  }
}

/** Steps after every step they wait for, otherwise in their recorded order. */
function stepsInOrder(tasks: readonly TeamTask[]): readonly TeamTask[] {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const placed = new Set<TeamTask>()
  const place = (task: TeamTask, path: ReadonlySet<TeamTask>): void => {
    if (placed.has(task) || path.has(task)) return
    for (const id of task.blockedBy) {
      const before = byId.get(id)
      if (before !== undefined) place(before, new Set([...path, task]))
    }
    placed.add(task)
  }
  for (const task of tasks) place(task, new Set())
  return [...placed]
}

function memberStatusKey(status: MemberStatus): TeamKey {
  switch (status) {
    case 'running': return 'memberStatus.running'
    case 'inactive': return 'memberStatus.inactive'
    case 'provisioning': return 'memberStatus.provisioning'
    case 'failed': return 'memberStatus.failed'
  }
}

type TeamMemberRowProps = Pick<TeamPanelProps,
  'sessionId' | 'useSessions' | 'useSessionStatus' | 'openTeammate' | 't'
> & {
  member: TeamMemberProjection
  agent: ClusterAgentItem | undefined
  onError: (message: string) => void
}

function TeamMemberRow({
  member, agent, sessionId, useSessions, useSessionStatus, openTeammate, onError, t,
}: TeamMemberRowProps) {
  const projectedModel = useSessions((state) => {
    const sel = state.projectionsBySession[member.id]?.values.modelSelection
    return (sel?.next ?? sel?.lastUsed)?.model
  })
  const model = projectedModel ?? member.model
  const running = useSessionStatus(state => state.get(member.id)?.running)
  const summaryRunning = useSessions(state => state.byId[member.id]?.running)
  const status: MemberStatus = member.phase === 'active'
    ? (running ?? summaryRunning) === true ? 'running' : 'inactive'
    : member.phase
  const isCurrent = member.id === sessionId
  const label = member.displayName ?? member.name
  const waiting = agent?.state === 'waiting'
  const doing = waiting || status === 'running' ? agent?.subtitle : member.roleTitle

  return (
    <button
      type="button"
      className={css.member}
      disabled={isCurrent || status === 'failed' || status === 'provisioning'}
      data-team-member={member.id}
      onClick={() => {
        try {
          openTeammate(sessionId, member.id)
        } catch (reason) {
          onError(String(reason))
        }
      }}
    >
      <kit.AgentAvatar agentId={agent?.avatarSeed ?? member.id} name={label} size={28} live={status === 'running'} presence={false} />
      <span className={css.memberText}>
        <span className={css.memberName}>
          <span className={css.line}>{label}</span>
          {isCurrent && <Tag tone="info">{t('current')}</Tag>}
        </span>
        <span className={css.line}>
          {[t(waiting ? 'state.waiting' : memberStatusKey(status)), doing].filter(Boolean).join(' · ')}
        </span>
        {model !== undefined && <span className={`${css.line} ${css.meta}`}>{model}</span>}
        {member.error !== undefined && <span className={css.error}>{member.error}</span>}
      </span>
    </button>
  )
}

type TeamBodyProps = Pick<TeamPanelProps,
  'sessionId' | 'useSessions' | 'useSessionStatus' | 'useCluster' | 'openTeammate' | 'openClusterPage' | 'clusterActions' | 't'
> & {
  team: TeamProjection
  leadSessionId: SessionId
  onError: (message: string) => void
}

/** Mounted only while the panel is open, so the cluster records load only then. */
function TeamBody({
  team, leadSessionId, sessionId, useSessions, useSessionStatus, useCluster,
  openTeammate, openClusterPage, clusterActions, onError, t,
}: TeamBodyProps) {
  useEffect(() => {
    clusterActions.setPageVisible(true)
    return () => { clusterActions.setPageVisible(false) }
  }, [clusterActions])
  const cluster = useCluster(state => state)
  const memberIds = useMemo(() => new Set<string>(team.members.map(member => member.id)), [team])
  const projections = useSessions(state => selectClusterSessionProjections(state, memberIds), sameClusterSessionProjections)
  const liveRunning = useSessionStatus((map) => {
    const out: Record<string, boolean> = {}
    for (const member of team.members) {
      const running = map.get(member.id)?.running
      if (running !== undefined) out[member.id] = running
    }
    return out
  }, shallowEqual)
  const org = useMemo(() => withLocalizedTeamNames(cluster.org, t('team.default')), [cluster.org, t])

  const { derived, agentOf } = useMemo(() => {
    const running = new Map<SessionId, boolean>()
    const models = new Map<SessionId, string>()
    for (const member of team.members) {
      running.set(member.id, liveRunning[member.id] ?? projections[member.id]?.running ?? false)
      const model = projections[member.id]?.model
      if (model !== undefined) models.set(member.id, model)
    }
    const all = mergeSwarmHistoryIntoModel(
      deriveUnifiedSwarmModel({ team, org, liveRunning: running, liveModels: models, isPreview: false, t }),
      cluster.timeline, org, { sessionId: leadSessionId },
    )
    const model = { ...all, agents: all.agents.filter(agent => agent.sessionId !== undefined && memberIds.has(agent.sessionId)) }
    const view = deriveClusterView({
      model, org, sessionProjections: projections, statusRunningById: liveRunning,
      roster: cluster.roster, activities: cluster.activities, fleet: cluster.fleet,
      zoomWindow: cluster.zoomWindow, statusFilter: 'all', selectedAgentId: null, selectedMissionId: null, queueOrder: [],
      sessionScoped: true, activeLeadSessionId: leadSessionId, readOnly: cluster.readOnly, nowMs: Date.now(), t,
    })
    const mission: ClusterMissionGroup = {
      id: `team:${leadSessionId}`,
      title: t('trigger'),
      goalText: team.waves?.at(-1)?.label ?? t('cluster.teamWork'),
      hue: categoryHueOf(leadSessionId),
      iconKind: 'rocket',
      teamTasks: true,
      doneSteps: team.tasks.filter(task => task.status === 'completed').length,
      totalSteps: team.tasks.length,
      leadSessionId,
      agents: view.allAgents,
      dependencies: [],
    }
    const graph = buildMissionGraph(mission, view.allAgents, model, org, t)
    const agentIds = new Map<string, SessionId | undefined>(model.agents.map(agent => [agent.id, agent.sessionId]))
    return {
      derived: { ...view, selectedMission: mission, ...graph },
      agentOf: new Map(view.allAgents.map(agent => [agentIds.get(agent.id), agent])),
    }
  }, [team, org, memberIds, projections, liveRunning, cluster, leadSessionId, t])

  const asking = derived.allAgents.filter(agent => agent.prompt !== undefined)
  const warnings = team.tasks.flatMap(task => task.writeScopeWarnings.map(warning => ({ key: `${task.id}:${warning}`, warning })))

  return (
    <>
      {team.failure !== undefined && (
        <p className={css.error} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</p>
      )}
      {cluster.error !== null && <p className={css.error} role="alert"><StateDot state="error" />{cluster.error}</p>}
      {asking.length > 0 && (
        <section className={css.section}>
          <h3>{t('state.waiting')}</h3>
          {asking.map(agent => agent.prompt === undefined ? null : (
            <div key={agent.id} className={css.asks}>
              <span className={css.asker}>{agent.name}</span>
              <ClusterInlineQuestionBox
                key={agent.prompt.id} prompt={agent.prompt} readOnly={cluster.readOnly} onDecide={clusterActions.decidePrompt} t={t}
              />
            </div>
          ))}
        </section>
      )}
      <section className={css.section}>
        <h3>{t('roster')}</h3>
        {team.members.map(member => (
          <TeamMemberRow
            key={member.id}
            member={member}
            agent={agentOf.get(member.id)}
            sessionId={sessionId}
            useSessions={useSessions}
            useSessionStatus={useSessionStatus}
            openTeammate={openTeammate}
            onError={onError}
            t={t}
          />
        ))}
      </section>
      <section className={css.section}>
        <h3>{t('tasks')}</h3>
        {team.tasks.length === 0
          ? <p className={css.empty}>{t('empty')}</p>
          : (
            <ol className={css.steps}>
              {stepsInOrder(team.tasks).map((task) => {
                const before = task.blockedBy.flatMap(id => team.tasks.filter(item => item.id === id && item.status !== 'completed'))
                const owner = team.members.find(member => member.name === task.ownerName)
                const detail = [
                  t(statusKey(task.status)),
                  ...(task.ownerName === undefined ? [] : [owner?.displayName ?? task.ownerName]),
                  ...(before.length === 0 ? [] : [t('step.after', { steps: before.map(item => item.subject).join(', ') })]),
                ].join(' · ')
                return (
                  <li key={task.id} className={css.step} data-status={task.status}>
                    <TaskStatusIcon status={stepIcon(task.status)} size={16} />
                    <span className={css.memberText}>
                      <span className={css.line} title={task.description === '' ? task.subject : task.description}>{task.subject}</span>
                      <span className={`${css.line} ${css.meta}`} title={detail}>{detail}</span>
                    </span>
                  </li>
                )
              })}
            </ol>
          )}
        {warnings.map(item => <p key={item.key} className={css.error}>{item.warning}</p>)}
      </section>
      <Button variant="secondary" size="sm" className={css.open} onClick={() => { openClusterPage(leadSessionId, team.tasks.length >= 2 ? 'map' : 'live') }}>
        <conceptIcons.cluster size={16} />
        <span>{t('cluster.openPage')}</span>
      </Button>
    </>
  )
}

/**
 * Header button of a chat with a team, and the panel it opens beside the conversation.
 * @param props - session hooks, open state, cluster records and actions, and localized translator.
 * @returns header button and, while open, the panel portal.
 */
export function TeamPanel({
  sessionId,
  useSession,
  useSessions,
  useSessionStatus,
  useOpen,
  useCluster,
  setOpen,
  openTeammate,
  openClusterPage,
  clusterActions,
  t,
}: TeamPanelProps) {
  const open = useOpen(value => value)
  const [error, setError] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const leadSessionId = useSession(snapshot => snapshot.subagent?.address.parentSessionId) ?? sessionId
  const team = useSessions(state => state.projectionsBySession[leadSessionId]?.values.agentTeam)
  const opening = useSession(snapshot => snapshot.openState === 'loading')
  const listing = useSessions(state => state.phase === 'pending')
  const hasStatusRunning = useSessionStatus(state =>
    team !== undefined && team.members.some(member => member.phase === 'provisioning' || state.get(member.id)?.running === true))
  const hasSummaryRunning = useSessions(state =>
    team !== undefined && team.members.some(member => state.byId[member.id]?.running === true))

  useEffect(() => {
    setOpen(false)
    setError(null)
  }, [sessionId, setOpen])

  useLayoutEffect(() => {
    if (!open) return
    const opener = document.activeElement
    const panel = panelRef.current
    panel?.focus()
    return () => {
      const active = document.activeElement
      const lost = active === null || active === document.body || panel?.contains(active) === true
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [open])

  // Menus opened from the panel are drawn outside it and count as inside.
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent): void => {
      const target = event.target as Element
      if (panelRef.current?.contains(target) === true || triggerRef.current?.contains(target) === true) return
      if (target.closest('[role="menu"]') === null) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => { document.removeEventListener('pointerdown', closeOutside) }
  }, [open, setOpen])

  useEffect(() => {
    if (!open) return
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isComposingKey(event)) return
      event.preventDefault()
      setOpen(false)
    }
    document.addEventListener('keydown', dismiss)
    return () => { document.removeEventListener('keydown', dismiss) }
  }, [open, setOpen])

  const teammateCount = team !== undefined ? Math.max(0, team.members.length - 1) : 0
  const hasRunning = hasStatusRunning || hasSummaryRunning
  const hasSwarm = teammateCount > 0 || (team?.tasks.length ?? 0) > 0 || (team?.waves?.length ?? 0) > 0

  const headerTrigger = (
    <Button variant="ghost" size="sm"
      ref={triggerRef}
      className={open || hasSwarm ? `${css.trigger} ${css.triggerActive}` : css.trigger}
      aria-expanded={open}
      aria-label={t('header.trigger')}
      data-swarm-header-trigger
      onClick={() => { setOpen(!open) }}
    >
      {(hasSwarm || hasRunning) && <span className={hasRunning ? `${css.dot} ${css.dotRunning}` : css.dot} aria-hidden="true" />}
      <SwarmSidebarIcon size={14} active={open || hasSwarm} />
      <span>{t('header.trigger')}</span>
      {team !== undefined && team.members.length > 1 && <span className={css.count}>{team.members.length}</span>}
    </Button>
  )

  // The header names a team only once one exists; the composer chip starts one.
  if (!open) return hasSwarm ? headerTrigger : null

  return (
    <>
      {headerTrigger}
      {createPortal(
        <div ref={panelRef} className={css.panel} role="dialog" tabIndex={-1} aria-label={t('trigger')} data-team-panel>
          <div className={css.header}>
            <h2>
              {t('trigger')}
              {team !== undefined && team.members.length > 1 && <span className={css.count}>{team.members.length}</span>}
            </h2>
            <IconButton icon={IconCloseOutlineRegular} label={t('header.close')} size="xs" onClick={() => { setOpen(false) }} />
          </div>
          <div className={css.body}>
            {error !== null && <p className={css.error} role="alert"><StateDot state="error" />{error}</p>}
            {team === undefined
              ? (
                <div className={css.section} role="status">
                  {opening || listing
                    ? (
                      <>
                        <span className={css.srOnly}>{t('loading')}</span>
                        <Skeleton width="100%" height={56} />
                        <Skeleton width="100%" height={56} />
                      </>
                    )
                    : (
                      <EmptyState
                        compact illustration="agents" title={t('unavailable')} body={t('unavailableBody')}
                        action={(
                          <Button variant="primary" size="sm" onClick={() => { openClusterPage(leadSessionId, 'live') }}>
                            {t('cluster.openPage')}
                          </Button>
                        )}
                      />
                    )}
                </div>
              )
              : (
                <TeamBody
                  team={team} leadSessionId={leadSessionId} sessionId={sessionId}
                  useSessions={useSessions} useSessionStatus={useSessionStatus} useCluster={useCluster}
                  openTeammate={openTeammate} openClusterPage={openClusterPage} clusterActions={clusterActions}
                  onError={setError} t={t}
                />
              )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
