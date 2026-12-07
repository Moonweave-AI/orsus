/** Always-available Session Header `[☍ Swarm]` Split-Pane Toggle and Docked Right Split-Pane Drawer. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import { createPortal } from 'react-dom'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type {
  TeamMemberProjection,
  TeamProjection,
  TeamTaskView as TeamTask,
} from '@moonweaveai/cantilune-experimental-agent-team/client'
import type {} from '@moonweaveai/cantilune-api-session-controller/client'
import {
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconUserOutlineRegular,
  StateDot,
  Tag,
  useDismissOnOutsidePointer,
  type StateDotState,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import { EMPTY_ORG_SNAPSHOT, type OrgSnapshot } from './org-swarm-store.ts'
import { deriveUnifiedSwarmModel } from './swarm-data.ts'
import { SwarmWorkbench } from './SwarmWorkbench.tsx'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import css from './TeamPanel.module.css'
import workbenchCss from './SwarmWorkbench.module.css'

/** Active view tab inside the docked right Swarm split-pane drawer. */
export type TeamDrawerMode = 'summary' | 'workbench'

/** Business actions injected by the browser plugin. */
export interface TeamPanelInjected {
  /** Open a roster Session from the current conversation. */
  openTeammate: (sessionId: SessionId, childSessionId: SessionId) => void
  /** Open or close the docked split-pane drawer for the active conversation. */
  setOpen: (open: boolean) => void
  /** Optional setter for the active drawer tab so external entry points stay aligned with the header trigger. */
  setDrawerMode?: (mode: TeamDrawerMode) => void
  /** Optional navigation callback to expand into the full-screen Swarm Observatory page. */
  openSwarmPage?: () => void
  /** Optional callback to settle an inline Inbox approval item (`Approve` / `Deny`). */
  decideApproval?: (waitingId: string, decision: 'approved' | 'denied') => Promise<void>
  /** Private reactive sources bound to framework selector hooks. */
  hooks: {
    open: ObservableSnapshot<boolean>
    drawerMode?: ObservableSnapshot<TeamDrawerMode>
    org?: ObservableSnapshot<OrgSnapshot>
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
    useDrawerMode?: <T>(select: (mode: TeamDrawerMode) => T) => T
    useOrg?: <T>(select: (org: OrgSnapshot) => T) => T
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

function memberStatusKey(status: MemberStatus): TeamKey {
  switch (status) {
    case 'running': return 'memberStatus.running'
    case 'inactive': return 'memberStatus.inactive'
    case 'provisioning': return 'memberStatus.provisioning'
    case 'failed': return 'memberStatus.failed'
  }
}

function memberDotState(status: Exclude<MemberStatus, 'inactive'>): StateDotState {
  switch (status) {
    case 'running':
    case 'provisioning': return 'ongoing'
    case 'failed': return 'error'
  }
}

function taskDotState(task: TeamTask): StateDotState {
  switch (task.status) {
    case 'pending': return task.ready ? 'idle' : 'warning'
    case 'in_progress': return 'ongoing'
    case 'completed': return 'done'
    /* v8 ignore next -- Team views omit deleted task tombstones. */
    case 'deleted': return 'idle'
  }
}

type TeamMemberRowProps = Pick<TeamPanelProps,
  'sessionId' | 'useSessions' | 'useSessionStatus' | 'openTeammate' | 't'
> & {
  member: TeamMemberProjection
  memberCount: number
  onError: (message: string) => void
}

function TeamMemberRow({
  member, memberCount, sessionId, useSessions, useSessionStatus, openTeammate, onError, t,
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
  const highlightCurrent = isCurrent && memberCount > 1
  const inert = isCurrent || status === 'failed' || status === 'provisioning'
  const label = member.displayName ?? member.name

  return (
    <button
      type="button"
      className={highlightCurrent ? `${css.member} ${css.memberCurrent}` : css.member}
      disabled={inert}
      onClick={() => {
        try {
          openTeammate(sessionId, member.id)
        } catch (reason) {
          onError(String(reason))
        }
      }}
    >
      <span className={css.memberDot}>
        {status === 'inactive'
          ? <IconUserOutlineRegular size={14} className={css.inactiveIcon} />
          : <StateDot state={memberDotState(status)} />}
      </span>
      <span className={css.memberText}>
        <span className={css.memberName}>
          <span className={css.memberNameText}>{label}</span>
          {isCurrent && <Tag tone="info" className={css.currentTag}>{t('current')}</Tag>}
        </span>
        <small>
          {t(memberStatusKey(status))}
          {member.roleTitle !== undefined && <span>{` · ${member.roleTitle}`}</span>}
          {model !== undefined && (
            <span className={css.memberModel}>{` · ${t('model')}: ${model}`}</span>
          )}
        </small>
        {member.error !== undefined && <small className={css.diagnostic}>{member.error}</small>}
      </span>
    </button>
  )
}

/** Task card with a two-line description clamp expanded from a toggle in the meta row. */
function TaskCard({ task, t }: { task: TeamTask; t: TranslateNS<typeof NS> }) {
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  const textRef = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (expanded) return
    const paragraph = textRef.current
    /* v8 ignore next -- the paragraph mounts in the same commit as the effect. */
    if (paragraph === null) return
    const measure = (): void => { setClamped(paragraph.scrollHeight > paragraph.clientHeight + 1) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(paragraph)
    return () => { observer.disconnect() }
  }, [task.description, expanded])
  return (
    <article className={css.task}>
      <div className={css.taskTitle}>
        <strong>{task.subject}</strong>
        <span className={css.taskState}>
          <StateDot state={taskDotState(task)} />
          <span>{t(statusKey(task.status))}</span>
        </span>
      </div>
      <p ref={textRef} className={expanded ? undefined : css.clampedDescription}>{task.description}</p>
      <div className={css.meta}>
        {(clamped || expanded) && (
          <button
            type="button"
            className={css.expandToggle}
            aria-expanded={expanded}
            onClick={() => { setExpanded(current => !current) }}
          >
            {t(expanded ? 'task.collapse' : 'task.expand')}
            <IconChevronDownOutlineRegular size={12} className={expanded ? css.expandToggleOpen : undefined} />
          </button>
        )}
        <span>{task.id}</span>
        <span>{t('owner')}: {task.ownerName ?? t('unowned')}</span>
        {task.status === 'pending' && <span>{task.ready ? t('ready') : t('blocked')}</span>}
        {task.blockedBy.length > 0 && <span>{t('blockedBy')}: {task.blockedBy.join(', ')}</span>}
        {task.writeScopes.length > 0 && <span>{t('writeScopes')}: {task.writeScopes.join(', ')}</span>}
        {task.writeScopeWarnings.map(warning => <span key={warning} className={css.warning}>{warning}</span>)}
      </div>
    </article>
  )
}

/** Mounted only when the user opens the live Affect-UI Swarm Split-Pane mode inside the drawer. */
function SwarmDrawerWorkbench({
  team,
  sessionId,
  useSessions,
  useSessionStatus,
  useOrg,
  openTeammate,
  decideApproval,
  onError,
  t,
}: Pick<TeamPanelProps, 'sessionId' | 'useSessions' | 'useSessionStatus' | 'useOrg' | 'openTeammate' | 'decideApproval' | 't'> & {
  team: TeamProjection | undefined
  onError: (message: string) => void
}) {
  const memberIds = useMemo(
    () => team?.members.map(member => member.id) ?? [],
    [team],
  )
  const memberSummaryRunning = useSessions(
    (state) => {
      const out: Record<string, boolean> = {}
      for (const id of memberIds) {
        out[id] = state.byId[id]?.running ?? false
      }
      return out
    },
    shallowEqual,
  )
  const memberProjectedModels = useSessions(
    (state) => {
      const out: Record<string, string> = {}
      for (const id of memberIds) {
        const sel = state.projectionsBySession[id]?.values.modelSelection
        const selectedModel = (sel?.next ?? sel?.lastUsed)?.model
        if (selectedModel !== undefined) out[id] = selectedModel
      }
      return out
    },
    shallowEqual,
  )
  const memberLiveStatus = useSessionStatus(
    (state) => {
      const out: Record<string, boolean> = {}
      for (const id of memberIds) {
        const running = state.get(id)?.running
        if (running !== undefined) out[id] = running
      }
      return out
    },
    shallowEqual,
  )
  const org = useOrg?.(state => state) ?? EMPTY_ORG_SNAPSHOT

  const model = useMemo(() => {
    const liveRunning = new Map<SessionId, boolean>()
    const liveModels = new Map<SessionId, string>()
    if (team !== undefined) {
      for (const member of team.members) {
        const running = memberLiveStatus[member.id] ?? memberSummaryRunning[member.id] ?? false
        liveRunning.set(member.id, running)
        const selectedModel = memberProjectedModels[member.id]
        if (selectedModel !== undefined) liveModels.set(member.id, selectedModel)
      }
    }
    return deriveUnifiedSwarmModel({
      team,
      org,
      liveRunning,
      liveModels,
      isPreview: false,
      t,
    })
  }, [team, org, memberLiveStatus, memberSummaryRunning, memberProjectedModels, t])

  return (
    <SwarmWorkbench
      model={model}
      t={t}
      compact
      {...decideApproval === undefined ? {} : { onDecideApproval: decideApproval }}
      onOpenAgent={(agent) => {
        if (agent.sessionId === undefined) return
        try {
          openTeammate(sessionId, agent.sessionId)
        } catch (reason) {
          onError(String(reason))
        }
      }}
    />
  )
}

/**
 * Always-available Session Header `[☍ 集群 / Swarm]` trigger pill and Docked Right Split-Pane Drawer
 * rendering live Affect-UI Swarm views right beside the active Work Session.
 * @param props - session hooks, open state, navigation callbacks, and localized translator.
 * @returns quiet header trigger pill and optional docked right split-pane dialog portal.
 */
export function TeamPanel({
  sessionId,
  useSession,
  useSessions,
  useSessionStatus,
  useOpen,
  useDrawerMode,
  useOrg,
  setOpen,
  setDrawerMode: setDrawerModeProp,
  openTeammate,
  openSwarmPage,
  decideApproval,
  t,
}: TeamPanelProps) {
  const open = useOpen(value => value)
  const [error, setError] = useState<string | null>(null)
  const [localDrawerMode, setLocalDrawerMode] = useState<TeamDrawerMode>('summary')
  const injectedDrawerMode = useDrawerMode?.(value => value)
  const drawerMode: TeamDrawerMode = injectedDrawerMode ?? localDrawerMode
  const setDrawerModeRef = useRef(setDrawerModeProp)
  setDrawerModeRef.current = setDrawerModeProp
  const selectDrawerMode = (next: TeamDrawerMode): void => {
    setLocalDrawerMode(next)
    setDrawerModeRef.current?.(next)
  }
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
    setLocalDrawerMode('summary')
    setDrawerModeRef.current?.('summary')
  }, [sessionId, setOpen])

  useLayoutEffect(() => {
    if (open) panelRef.current?.focus()
  }, [open])

  useDismissOnOutsidePointer(triggerRef, open, setOpen, panelRef)

  useEffect(() => {
    if (!open) return
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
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
    <button
      ref={triggerRef}
      type="button"
      className={open || hasSwarm
        ? `${workbenchCss.auiRoot} ${workbenchCss.headerTrigger} ${workbenchCss.headerTriggerActive}`
        : `${workbenchCss.auiRoot} ${workbenchCss.headerTrigger}`}
      aria-expanded={open}
      aria-label={t('header.trigger')}
      data-swarm-header-trigger
      onClick={() => {
        if (!open) selectDrawerMode('workbench')
        setOpen(!open)
      }}
    >
      {(hasSwarm || hasRunning) && (
        <span
          className={hasRunning
            ? `${workbenchCss.statusDot} ${workbenchCss.statusDotRunning}`
            : `${workbenchCss.statusDot} ${workbenchCss.statusDotDone}`}
          aria-hidden="true"
        />
      )}
      <SwarmSidebarIcon size={14} active={open || hasSwarm} />
      <span>{t('header.trigger')}</span>
      {team !== undefined && team.members.length > 1 && (
        <span className={workbenchCss.headerCount}>{team.members.length}</span>
      )}
    </button>
  )

  if (!open) return headerTrigger

  const compact = drawerMode === 'summary' && team !== undefined && team.members.length === 1 && team.tasks.length === 0
  const panelClass = compact
    ? `${workbenchCss.auiRoot} ${css.panel} ${css.panelCompact}`
    : `${workbenchCss.auiRoot} ${css.panel}`

  return (
    <>
      {headerTrigger}
      {createPortal(
        <div
          ref={panelRef}
          className={panelClass}
          role="dialog"
          tabIndex={-1}
          aria-label={t('trigger')}
          data-team-panel
        >
          <div className={css.drawerHeader}>
            <div className={css.drawerSeg} role="tablist" aria-label={t('trigger')}>
              <button
                type="button"
                role="tab"
                aria-selected={drawerMode === 'summary'}
                className={drawerMode === 'summary' ? `${css.drawerSegBtn} ${css.drawerSegBtnActive}` : css.drawerSegBtn}
                onClick={() => { selectDrawerMode('summary') }}
              >
                {t('header.modeCompact')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerMode === 'workbench'}
                className={drawerMode === 'workbench' ? `${css.drawerSegBtn} ${css.drawerSegBtnActive}` : css.drawerSegBtn}
                onClick={() => { selectDrawerMode('workbench') }}
              >
                {t('header.modeWorkbench')}
              </button>
            </div>
            <div className={css.drawerActions}>
              {openSwarmPage !== undefined && (
                <button
                  type="button"
                  className={workbenchCss.btnQuiet}
                  onClick={() => {
                    setOpen(false)
                    openSwarmPage()
                  }}
                >
                  ↗ {t('header.openFull')}
                </button>
              )}
              <button
                type="button"
                className={css.drawerCloseBtn}
                aria-label={t('header.close')}
                onClick={() => { setOpen(false) }}
              >
                <IconCloseOutlineRegular size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className={css.body}>
            {error !== null && (
              <div className={css.error} role="alert"><StateDot state="error" />{error}</div>
            )}
            {drawerMode === 'workbench' && (
              <SwarmDrawerWorkbench
                team={team}
                sessionId={sessionId}
                useSessions={useSessions}
                useSessionStatus={useSessionStatus}
                {...useOrg === undefined ? {} : { useOrg }}
                openTeammate={openTeammate}
                {...decideApproval === undefined ? {} : { decideApproval }}
                onError={setError}
                t={t}
              />
            )}
            {drawerMode === 'summary' && team === undefined && (
              <div className={css.notice} role="status">
                <StateDot state={opening || listing ? 'ongoing' : 'warning'} />
                {t(opening || listing ? 'loading' : 'unavailable')}
              </div>
            )}
            {drawerMode === 'summary' && team !== undefined && (
              <>
                {team.failure !== undefined && (
                  <div className={css.error} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</div>
                )}
                <section>
                  <h3>
                    {t('roster')}
                    {team.members.length > 1 && <span className={css.count}>{team.members.length}</span>}
                  </h3>
                  <div className={css.roster}>
                    {team.members.map(member => (
                      <TeamMemberRow
                        key={member.id}
                        member={member}
                        memberCount={team.members.length}
                        sessionId={sessionId}
                        useSessions={useSessions}
                        useSessionStatus={useSessionStatus}
                        openTeammate={openTeammate}
                        onError={setError}
                        t={t}
                      />
                    ))}
                  </div>
                </section>
                <section>
                  {team.tasks.length === 0
                    ? <p className={css.emptyNotice}>{t('empty')}</p>
                    : (
                      <>
                        <h3>{t('tasks')}<span className={css.count}>{team.tasks.length}</span></h3>
                        <div className={css.tasks}>
                          {team.tasks.map(task => <TaskCard key={task.id} task={task} t={t} />)}
                        </div>
                      </>
                    )}
                </section>
              </>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
