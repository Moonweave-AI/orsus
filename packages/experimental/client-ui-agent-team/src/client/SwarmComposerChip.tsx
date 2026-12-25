/** Composer `[☍ Swarm]` toggle pill registered on `conversation.input.left` for every Work Session & Hero Composer. */

import { useEffect, useRef, useState } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Button, kit, useDismissOnOutsidePointer, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { NS } from './locales.ts'
import {
  DEFAULT_SWARM_SESSION_MODE,
  resolveBoundLeadResidentId,
  type OrgSnapshot,
  type SwarmSessionMode,
} from './org-swarm-store.ts'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import css from './SwarmComposerChip.module.css'

/** Services injected into {@link SwarmComposerChip}. */
export interface SwarmComposerChipInjected {
  /** Toggle Swarm Mode on/off for the active Session. */
  readonly setSwarmEnabled: (sessionId: SessionId, enabled: boolean) => void
  /** Choose Auto Org Crew (empty) or explicit Org Resident agent ids. */
  readonly setSwarmCrew: (sessionId: SessionId, agentIds: readonly string[], teamId?: string) => void
  /** Toggle one Org Resident agent id in the active Session's Swarm crew. */
  readonly toggleSwarmAgent: (sessionId: SessionId, agentId: string) => void
  /** Open the docked live Session Swarm Split-Pane drawer. */
  readonly openSplitPane: () => void
  /** Navigate to the `组织与智能体` management page. */
  readonly openOrgPage: () => void
  /** Reactive stores bound by the renderer into selector hooks. */
  readonly hooks: {
    readonly swarmModes: ObservableSnapshot<Readonly<Record<string, SwarmSessionMode>>>
    readonly org: ObservableSnapshot<OrgSnapshot>
  }
}

/** Complete props of {@link SwarmComposerChip}. */
export type SwarmComposerChipProps =
  Pick<PropsRuntime<'conversation.input.left'>, 'sessionId' | 'useWorkspaces'>
  & Omit<SwarmComposerChipInjected, 'hooks'>
  & {
    readonly useSwarmModes: <T>(select: (modes: Readonly<Record<string, SwarmSessionMode>>) => T) => T
    readonly useOrg: <T>(select: (org: OrgSnapshot) => T) => T
  }
  & PropsLocale<typeof NS>

/**
 * Affect-UI `[☍ 集群 / Swarm]` composer toggle pill with an inline popover to select
 * canonical Org agents or Auto Org Crew and open the live Session Swarm split view.
 * @param props - active Session id, reactive Org/mode hooks, actions, and localized copy.
 * @returns compact composer toggle button and optional popover.
 */
export function SwarmComposerChip({
  sessionId,
  useSwarmModes,
  useOrg,
  setSwarmEnabled,
  setSwarmCrew,
  toggleSwarmAgent,
  openSplitPane,
  openOrgPage,
  useWorkspaces,
  t,
}: SwarmComposerChipProps) {
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const mode = useSwarmModes(modes => modes[sessionId] ?? DEFAULT_SWARM_SESSION_MODE)
  const org = useOrg(state => state)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)

  useDismissOnOutsidePointer(wrapRef, popoverOpen, setPopoverOpen)

  useEffect(() => {
    if (!popoverOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isComposingKey(event)) {
        event.preventDefault()
        setPopoverOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [popoverOpen])

  // A read-only member or an archived Session cannot send, so the send mode is not offered.
  const viewer = org.people.some(person => person.self === true && person.spaceRole === 'guest')
  const leadResidentId = resolveBoundLeadResidentId(org, sessionId)
  const activeOrgAgents = org.people.filter(
    person => person.kind === 'agent'
      && person.status !== 'retired'
      && (leadResidentId === undefined || person.id !== leadResidentId),
  )
  const roleById = new Map(org.roles.map(role => [role.id, role]))
  const selectedWorkerIds = leadResidentId === undefined
    ? mode.selectedAgentIds
    : mode.selectedAgentIds.filter(id => id !== leadResidentId)
  const autoCrew = selectedWorkerIds.length === 0

  const handleTriggerClick = (): void => {
    if (!mode.enabled) {
      setSwarmEnabled(sessionId, true)
      setPopoverOpen(true)
      return
    }
    setPopoverOpen(current => !current)
  }

  if (viewer || archived) return null

  return (
    <span ref={wrapRef} className={css.wrap} data-swarm-composer-chip>
      <Button variant="ghost" size="sm"
        className={css.chip}
        aria-label={t('composer.chipAria')}
        aria-pressed={mode.enabled}
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={handleTriggerClick}
      >
        {mode.enabled && <span className={css.dot} aria-hidden="true" />}
        <SwarmSidebarIcon size={14} active={mode.enabled} />
        <span>{t('composer.chip')}</span>
        {mode.enabled && selectedWorkerIds.length > 0 && (
          <span className={css.badge}>{selectedWorkerIds.length}</span>
        )}
      </Button>

      {popoverOpen && (
        <div
          className={css.popover}
          role="dialog"
          aria-label={t('composer.title')}
          data-swarm-composer-popover
        >
          <div className={css.card}>
            <div className={css.head}>
              <span className={css.title}>
                <SwarmSidebarIcon size={14} active={mode.enabled} />
                {t('composer.title')}
              </span>
              <Button variant={mode.enabled ? 'secondary' : 'primary'} size="sm"
                onClick={() => { setSwarmEnabled(sessionId, !mode.enabled) }}
              >
                {t(mode.enabled ? 'composer.disable' : 'composer.enable')}
              </Button>
            </div>
            <p className={css.sub}>{t('composer.subtitle')}</p>

            <div className={css.crewList}>
              <button
                type="button"
                className={mode.enabled && autoCrew ? `${css.crewOption} ${css.crewOptionActive}` : css.crewOption}
                onClick={() => { setSwarmCrew(sessionId, []) }}
              >
                <SwarmSidebarIcon size={20} active={mode.enabled && autoCrew} />
                <span className={css.crewMeta}>
                  <span className={css.crewName}>{t('composer.autoCrew')}</span>
                  <span className={css.crewRole}>{t('composer.autoCrewDesc')}</span>
                </span>
                {mode.enabled && autoCrew && <span className={css.check} aria-hidden="true" />}
              </button>

              {activeOrgAgents.length > 0 && (
                <div className={css.sectionLabel}>{t('composer.orgAgents')}</div>
              )}
              {activeOrgAgents.length === 0 && (
                <p className={css.sub}>{t('composer.noOrgAgents')}</p>
              )}
              {activeOrgAgents.map((agent) => {
                const picked = mode.enabled && mode.selectedAgentIds.includes(agent.id)
                const role = agent.roleId === undefined ? undefined : roleById.get(agent.roleId)
                return (
                  <button
                    key={agent.id}
                    type="button"
                    className={picked ? `${css.crewOption} ${css.crewOptionActive}` : css.crewOption}
                    onClick={() => { toggleSwarmAgent(sessionId, agent.id) }}
                  >
                    <kit.AgentAvatar agentId={agent.id} name={agent.name} size={22} live={false} presence={false} />
                    <span className={css.crewMeta}>
                      <span className={css.crewName}>{agent.name}</span>
                      <span className={css.crewRole}>
                        {[role?.name, agent.model].filter(Boolean).join(' · ') || t('role.teammate')}
                      </span>
                    </span>
                    {picked && <span className={css.check} aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          </div>

          <div className={css.foot}>
            <Button variant="ghost" size="xs"

              onClick={() => {
                setPopoverOpen(false)
                openSplitPane()
              }}
            >
              {t('composer.openSplit')}
            </Button>
            <Button variant="ghost" size="xs"

              onClick={() => {
                setPopoverOpen(false)
                openOrgPage()
              }}
            >
              {t('composer.openOrg')} ↗
            </Button>
          </div>
        </div>
      )}
    </span>
  )
}
