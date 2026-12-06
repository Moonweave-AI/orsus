/**
 * Inline Work Session / Main Agent permission approval bar rendered above the conversation composer so
 * tool-draft and background-thread permission requests stay in the active or Main Agent window instead of Inbox.
 * @module @moonweaveai/dsh-experimental-client-ui-comms/session/SessionApprovalBar
 */

import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { KindView, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import { isRuntimePermissionItem } from '../inbox/model.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { InlineApprovalBar, stripApprovalTitlePrefix } from '../shared/InlineApprovalBar.tsx'
import css from '../messages/ChannelApprovalBar.module.css'
import { BUILTIN_SESSION_AGENT_ID, resolveSessionAgent, type SessionAgentSelectionStore } from './SessionAgentSeat.tsx'
import type { SessionTranslate } from './translate.ts'

/** Action runner invoked by {@link SessionApprovalBar}. */
export type SessionApprovalAct = WorkspaceStore['act']

/** Props of {@link SessionApprovalBar}. */
export interface SessionApprovalBarProps {
  /** Active conversation Session id supplied by the `conversation.input.dock` slot. */
  readonly sessionId: SessionId
  /** Optional standard Session status hook used to avoid duplicating live `ui-approval` cards. */
  readonly useSessionStatus?: PropsRuntime<'conversation.input.dock'>['useSessionStatus'] | undefined
  /** Bound selector hook for `session` entities. */
  readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
  /** Bound selector hook for `person` entities. */
  readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
  /** Bound selector hook for all `inbox` entities (including runtime tool permission items). */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  /** Live Work Session agent selection overrides. */
  readonly selection: SessionAgentSelectionStore
  /** Workspace action runner (`allowRequest`, `denyRequest`). */
  readonly act: SessionApprovalAct
  /** Translator for the `comms-session` namespace. */
  readonly t: SessionTranslate
  /** Exact-change cards of sensitive calls. */
  readonly cards?: ApprovalCards | undefined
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
  if (itemSessionId !== undefined) {
    // Live `approval` prompts on the current Session are rendered by `ui-approval`'s ApprovalPanel;
    // render tool drafts (`decision`) inline here, and never leak another Session's requests into this window.
    return itemSessionId === sessionId && item.kind !== 'approval'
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
  useSessionStatus,
  useWorkSessions,
  usePeople,
  useItems,
  selection,
  act,
  t,
  cards,
}: SessionApprovalBarProps): ReactNode {
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(all => all)
  const items = useItems(all => all)
  const livePending = useSessionStatus?.(map => map.get(sessionId)?.pendingInteraction)
  const overrides = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot)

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

  // Avoid rendering two stacked approval cards when `ui-approval` already displays a live approval on this Session.
  const hasLiveApprovalPanel = livePending !== undefined
    && (livePending as { readonly kind?: string }).kind === 'approval'
  if (hasLiveApprovalPanel) return null

  const current = pending[0]
  if (current === undefined) return null

  const agentName = people.find(person => person.id === current.agent)?.name ?? boundAgent?.name ?? current.agent
  const cleanTitle = stripApprovalTitlePrefix(current.title)
  return (
    <div className={css.sessionDockWrap}>
      <div className={css.sessionDockInner}>
        <InlineApprovalBar
          current={current}
          agentName={agentName}
          pendingCount={pending.length}
          dataAttr="data-session-approval"
          act={act}
          cards={cards}
          labels={{
            barAria: t('approvalBarAria'),
            needsPermission: t('approvalNeedsPermission', { agent: agentName, title: cleanTitle }),
            moreCount: pending.length > 1 ? t('approvalMoreCount', { count: pending.length - 1 }) : undefined,
            allowOnce: t('approvalAllowOnce'),
            allowSession: t('approvalAllowSession'),
            allowAlways: t('approvalAllowAlways'),
            reject: t('approvalReject'),
            failed: t('approvalFailed'),
            details: t('approvalDetails'),
            hideDetails: t('approvalHideDetails'),
          }}
        />
      </div>
    </div>
  )
}
