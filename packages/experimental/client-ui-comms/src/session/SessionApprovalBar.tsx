/**
 * Inline Work Session / Main Agent permission approval bar rendered above the conversation composer so
 * tool-draft and background-thread permission requests stay in the active or Main Agent window instead of Inbox.
 * @module @moonweaveai/dsh-experimental-client-ui-comms/session/SessionApprovalBar
 */

import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { KindView, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import { isRuntimePermissionItem } from '../inbox/model.ts'
import { BUILTIN_SESSION_AGENT_ID, resolveSessionAgent, type SessionAgentSelectionStore } from './SessionAgentSeat.tsx'
import type { SessionTranslate } from './translate.ts'
import css from '../messages/ChannelApprovalBar.module.css'

/** Action runner invoked by {@link SessionApprovalBar}. */
export type SessionApprovalAct = WorkspaceStore['act']

/** Props of {@link SessionApprovalBar}. */
export interface SessionApprovalBarProps {
  /** Active conversation Session id supplied by the `conversation.composer.dock` slot. */
  readonly sessionId: SessionId
  /** Bound selector hook for `session` entities. */
  readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
  /** Bound selector hook for `person` entities. */
  readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
  /** Bound selector hook for all `inbox` entities (including runtime tool permission items). */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  /** Live Work Session agent selection overrides. */
  readonly selection: SessionAgentSelectionStore
  /** Workspace action runner (`allowRequest`, `denyRequest`, `setAccess`). */
  readonly act: SessionApprovalAct
  /** Translator for the `comms-session` namespace. */
  readonly t: SessionTranslate
}

function matchesSessionWindow(
  item: InboxEntity,
  sessionId: string,
  boundResidentId: string | undefined,
): boolean {
  if (item.status !== 'open' || !isRuntimePermissionItem(item)) return false
  // Messages-channel approvals render inside their own Messages window (`ChannelApprovalBar`).
  if (item.channelId !== undefined) return false
  const itemSessionId = item.toolCall?.sessionId
  if (itemSessionId === sessionId) {
    // Live `approval` prompts on the current Session are rendered by `ui-approval`'s ApprovalPanel;
    // render tool drafts (`decision`) inline here so they never require visiting Inbox.
    return item.kind !== 'approval'
  }
  if (boundResidentId === undefined) return false
  return item.agent === boundResidentId
}

/**
 * Render an inline permission approval bar directly above the Work Session composer for tool drafts
 * and background-thread requests owned by the active Session or its bound Main Agent.
 * @param props - active Session id, workspace hooks, agent selection store, action runner, and translator.
 * @returns the approval bar, or `null` when no matching permission requests are open.
 */
export function SessionApprovalBar({
  sessionId,
  useWorkSessions,
  usePeople,
  useItems,
  selection,
  act,
  t,
}: SessionApprovalBarProps): ReactNode {
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(all => all)
  const items = useItems(all => all)
  const overrides = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const sid = String(sessionId)
  const boundAgent = useMemo(
    () => resolveSessionAgent(overrides, sid, workSessions, people, { fallbackToFirst: false }),
    [overrides, sid, workSessions, people],
  )
  const boundResidentId = boundAgent !== undefined && boundAgent.id !== BUILTIN_SESSION_AGENT_ID
    ? boundAgent.id
    : undefined

  const pending = useMemo(
    () => items
      .filter(item => matchesSessionWindow(item, sid, boundResidentId))
      .sort((left, right) => left.at - right.at),
    [items, sid, boundResidentId],
  )

  const current = pending[0]
  if (current === undefined) return null

  const agentName = people.find(person => person.id === current.agent)?.name ?? boundAgent?.name ?? current.agent
  const toolName = current.toolCall?.toolName ?? current.capability
  const pluginId = current.toolCall?.pluginId ?? current.plugin
  const reasonText = current.consequence?.trim() || current.body.trim()
  const isBusy = busyId === current.id

  const allow = async (scope: 'once' | 'session' | 'always'): Promise<void> => {
    if (busyId !== null) return
    setBusyId(current.id)
    setFailed(false)
    try {
      const effectiveScope = scope === 'session' && !current.repeatable ? 'once' : scope
      const outcome = await act('allowRequest', { id: current.id, scope: effectiveScope })
      if (!outcome.ok) {
        setFailed(true)
        return
      }
      if (scope === 'always' && pluginId !== undefined && pluginId !== '' && !pluginId.startsWith('tool:')) {
        try {
          await act('setAccess', { agent: current.agent, plugin: pluginId, level: 'write' })
        } catch {
          // Best-effort plugin charter sync; the allowance grant from allowRequest already succeeded.
        }
      }
    } catch {
      setFailed(true)
    } finally {
      setBusyId(null)
    }
  }

  const deny = async (): Promise<void> => {
    if (busyId !== null) return
    setBusyId(current.id)
    setFailed(false)
    try {
      const outcome = await act('denyRequest', { id: current.id })
      if (!outcome.ok) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className={css.bar} role="region" aria-label={t('approvalBarAria')} data-session-approval={current.id}>
      <div className={css.header}>
        <span className={css.avatar} aria-hidden="true">
          <lab.Bot name={agentName} size={20} />
        </span>
        <div className={css.copy}>
          <div className={css.titleRow}>
            <span className={css.title}>{t('approvalNeedsPermission', { agent: agentName, title: current.title })}</span>
            {toolName !== undefined && toolName !== '' && <span className={css.tag}>{toolName}</span>}
            {pluginId !== undefined && pluginId !== '' && <span className={css.tag}>{pluginId}</span>}
          </div>
          {reasonText !== '' && <p className={css.reason}>{reasonText}</p>}
        </div>
        {pending.length > 1 && (
          <span className={css.more}>{t('approvalMoreCount', { count: pending.length - 1 })}</span>
        )}
      </div>
      <div className={css.actions}>
        <lab.Button size="xs" v="primary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('once') }}>
          {t('approvalAllowOnce')}
        </lab.Button>
        {current.repeatable && (
          <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('session') }}>
            {t('approvalAllowSession')}
          </lab.Button>
        )}
        <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('always') }}>
          {t('approvalAllowAlways')}
        </lab.Button>
        <span className={css.spacer} />
        <lab.Button size="xs" v="ghost" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void deny() }}>
          {t('approvalReject')}
        </lab.Button>
      </div>
      {failed && <p className={css.error} role="alert">{t('approvalFailed')}</p>}
    </section>
  )
}
