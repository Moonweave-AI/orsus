/**
 * Unified permission control in the Messages header (`ThreadHeader`), reusing {@link GrantsPopover}
 * so DM agents and Group Chat members share the exact same 3-mode permission stance (`ask` / `auto` / `full`)
 * and per-plugin capability matrix as Work Sessions.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/messages/ChannelPermissionsMenu
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AllowanceEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { SessionPluginItem } from '../session/container.ts'
import { GrantsPopover, type PluginAccessLevel, type UnifiedPermissionMode } from '../session/GrantsPopover.tsx'
import type { SessionTranslate } from '../session/translate.ts'
import type { ActFn, MessagesT } from './types.ts'
import css from './Messages.module.css'

function KeyGlyph({ size = 14 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
      <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
    </svg>
  )
}

/** Enriched person shape carrying optional autonomy and plugin permissions projected by `workspace-people`. */
interface EnrichedChannelPerson extends PersonEntity {
  readonly autonomy?: UnifiedPermissionMode | null | undefined
  readonly perms?: Readonly<Record<string, PluginAccessLevel>> | undefined
}

/** Props of {@link ChannelPermissionsMenu}. */
export interface ChannelPermissionsMenuProps {
  /** Active agent members participating in the open DM or Group conversation. */
  readonly agents: readonly PersonEntity[]
  /** Live allowances across workspace agents. */
  readonly allowances: readonly AllowanceEntity[]
  /** Installed Customize plugins and connectors available to toggle. */
  readonly plugins: readonly SessionPluginItem[]
  /** Workspace action runner (`setAutonomy`, `setAccess`, `grantAllowance`, `revokeAllowance`). */
  readonly act: ActFn
  /** Translator for the `comms-messages` namespace. */
  readonly t: MessagesT
  /** Translator for the `comms-session` namespace (passed directly to {@link GrantsPopover}). */
  readonly sessionT: SessionTranslate
  /** Active Space default autonomy inherited when an agent has no individual override (`null`). */
  readonly defaultAutonomy?: UnifiedPermissionMode | undefined
  /** Active conversation id, used to derive a session scope for session-scoped allowances when no work session is open. */
  readonly channelId?: string | undefined
  /** Cached work sessions used to attach a session target to session-scoped allowances. */
  readonly workSessions?: readonly SessionEntity[] | undefined
  /** Optional navigation callback to open Org & Agents permissions for the selected agent. */
  readonly onOpenAgentPermissions?: ((agentId: string) => void) | undefined
}

/**
 * Build the workspace action name and payload for granting an agent capability allowance.
 * Attaches the owning session identifier whenever `scope === 'session'`.
 * @param agentId - target agent id.
 * @param capability - capability or tool identifier.
 * @param scope - allowance lifetime scope.
 * @param session - resolved work session or channel session scope when `scope === 'session'`.
 * @returns action name (`'grantAllowance'`) and payload.
 */
export function buildGrantAllowanceInput(
  agentId: string,
  capability: string,
  scope: 'session' | 'hour' | 'once' | 'always',
  session?: string  ,
): {
  readonly action: 'grantAllowance'
  readonly input: {
    readonly agent: string
    readonly capability: string
    readonly scope: 'session' | 'hour' | 'once' | 'always'
    readonly session?: string
  }
} {
  return {
    action: 'grantAllowance',
    input: {
      agent: agentId,
      capability,
      scope,
      ...(scope === 'session' && session !== undefined ? { session } : {}),
    },
  }
}

function readAutonomy(
  person: EnrichedChannelPerson | undefined,
  spaceDefaultAutonomy?: UnifiedPermissionMode  ,
): UnifiedPermissionMode {
  const raw = person?.autonomy
  if (raw === 'ask' || raw === 'auto' || raw === 'full') return raw
  if (spaceDefaultAutonomy === 'ask' || spaceDefaultAutonomy === 'auto' || spaceDefaultAutonomy === 'full') {
    return spaceDefaultAutonomy
  }
  return 'auto'
}

function modeBadgeLabel(mode: UnifiedPermissionMode, t: SessionTranslate): string {
  switch (mode) {
    case 'ask': return t('modeAsk')
    case 'auto': return t('modeAuto')
    case 'full': return t('modeFull')
  }
}

/**
 * Render the unified permission mode chip and {@link GrantsPopover} for DM and Group Chat agents.
 * @param props - active agents in the channel, allowances, plugins, actions, and translators.
 * @returns the permission chip and popover, or `null` when the conversation has no active agents.
 */
export function ChannelPermissionsMenu({
  agents,
  allowances,
  act,
  t,
  sessionT,
  defaultAutonomy,
  channelId,
  workSessions,
  onOpenAgentPermissions,
}: ChannelPermissionsMenuProps): ReactNode {
  const activeAgents = useMemo(
    () => agents.filter(agent => agent.kind === 'agent' && agent.status !== 'retired'),
    [agents],
  )
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [coords, setCoords] = useState<{ readonly top: number; readonly left: number; readonly width: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const push = kit.useLabToast()

  const closeMenu = useCallback((restoreFocus = false): void => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  const updatePosition = useCallback((): void => {
    const anchor = rootRef.current
    if (anchor === null || typeof window === 'undefined') return
    const rect = anchor.getBoundingClientRect()
    const width = Math.min(360, Math.max(0, window.innerWidth - 16))
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top = Math.max(8, Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 240)))
    setCoords({ top, left, width })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      const insideRoot = rootRef.current !== null && rootRef.current.contains(event.target)
      const insidePop = popRef.current !== null && popRef.current.contains(event.target)
      if (!insideRoot && !insidePop) closeMenu(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeMenu(true)
    }
    const onViewportChange = (): void => { updatePosition() }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, closeMenu, updatePosition])

  const firstAgent = activeAgents[0]
  if (firstAgent === undefined) return null

  const targetAgent = activeAgents.find(agent => agent.id === selectedId) ?? firstAgent
  const targetMode = readAutonomy(targetAgent, defaultAutonomy)
  const allSameMode = activeAgents.every(agent => readAutonomy(agent, defaultAutonomy) === targetMode)
  const headerMode: UnifiedPermissionMode = allSameMode ? targetMode : 'auto'
  const targetAllowances = allowances.filter(item => item.agent === targetAgent.id && item.status === 'active')

  const resolveAllowanceSession = (agentId: string): string | undefined => {
    const openWork = (workSessions ?? [])
      .filter(session => session.agent === agentId && session.status !== 'closed')
      .sort((left, right) => right.created - left.created)[0]
    if (openWork !== undefined) return openWork.sessionId ?? openWork.id
    const trimmedChannel = channelId?.trim()
    return trimmedChannel !== undefined && trimmedChannel !== '' ? `chat:${trimmedChannel}` : undefined
  }

  const runAction = (name: string, input: Parameters<ActFn>[1]): void => {
    void Promise.resolve(act(name, input)).then((outcome) => {
      if (!outcome.ok) push({ v: 'error', title: t('perm.updateFailed') })
    }, () => {
      push({ v: 'error', title: t('perm.updateFailed') })
    })
  }

  const applyModeToAll = (mode: UnifiedPermissionMode): void => {
    void Promise.all(activeAgents.map(agent => Promise.resolve(act('setAutonomy', { agent: agent.id, autonomy: mode })))).then((results) => {
      if (results.some(res => !res.ok)) push({ v: 'error', title: t('perm.updateFailed') })
    }, () => {
      push({ v: 'error', title: t('perm.updateFailed') })
    })
  }

  return (
    <div className={css.permWrap} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={css.permChip}
        aria-label={t('perm.buttonAria')}
        aria-expanded={open}
        data-channel-perm-chip
        onClick={() => { setOpen(prev => !prev) }}
      >
        <KeyGlyph size={13} />
        <span className={css.permModeBadge} data-mode={headerMode}>
          {allSameMode ? modeBadgeLabel(headerMode, sessionT) : t('perm.mixed')}
        </span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={popRef}
          className={css.permPop}
          data-popover-portal=""
          style={coords === null ? undefined : { top: coords.top, left: coords.left, width: coords.width }}
        >
          {activeAgents.length > 1 && (
            <div className={css.permGroupBar}>
              <div className={css.permGroupTargets} role="tablist" aria-label={t('perm.selectMember')}>
                {activeAgents.map(agent => (
                  <button
                    key={agent.id}
                    type="button"
                    role="tab"
                    aria-selected={agent.id === targetAgent.id}
                    className={css.permAgentTab}
                    data-active={agent.id === targetAgent.id ? 'true' : undefined}
                    onClick={() => { setSelectedId(agent.id) }}
                  >
                    {agent.name}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={css.permApplyAll}
                onClick={() => { applyModeToAll(targetMode) }}
              >
                {t('perm.applyAll', { mode: modeBadgeLabel(targetMode, sessionT) })}
              </button>
            </div>
          )}
          <GrantsPopover
            agentName={targetAgent.name}
            allowances={targetAllowances}
            now={Date.now()}
            viewer={false}
            t={sessionT}
            permissionMode={targetMode}
            onSelectMode={(mode) => {
              runAction('setAutonomy', { agent: targetAgent.id, autonomy: mode })
            }}
            onOpenAgentProfile={onOpenAgentPermissions === undefined ? undefined : () => {
              closeMenu(false)
              onOpenAgentPermissions(targetAgent.id)
            }}
            onRevoke={(id) => { runAction('revokeAllowance', { id }) }}
            onGrant={(choice) => {
              const session = choice.scope === 'session' ? resolveAllowanceSession(targetAgent.id) : undefined
              const grant = buildGrantAllowanceInput(targetAgent.id, choice.capability, choice.scope, session)
              runAction(grant.action, grant.input)
            }}
            onClose={() => { closeMenu(true) }}
          />
        </div>,
        document.body,
      )}
    </div>
  )
}
