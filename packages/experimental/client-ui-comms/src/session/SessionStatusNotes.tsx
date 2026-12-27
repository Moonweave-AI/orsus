/**
 * Stored facts of a Work Session shown in the transcript and header: the standing allowance and a waiting approval.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/session/SessionStatusNotes
 */

import { useSyncExternalStore, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import { Button, IconCheckOutlineRegular, kit, StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import type { KindView, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { AllowanceEntity, InboxEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import { resolveSessionAgent, runWithActionErrorToast, actionWhy, type SessionAgentSelectionStore } from './SessionAgentSeat.tsx'
import { isSpaceViewer, matchesSessionWindow } from './SessionApprovalBar.tsx'
import type { SessionTranslate } from './translate.ts'
import css from './SessionStatusNotes.module.css'

/** Inject face of {@link SessionAllowanceNote}. */
export interface SessionAllowanceNoteInjected {
  readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
  readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
  readonly useAllowances: <T>(select: (items: readonly AllowanceEntity[]) => T) => T
  /** Whether this Session is archived, which makes it read-only. */
  readonly useArchived: <T>(select: (archived: boolean) => T) => T
  readonly selection: SessionAgentSelectionStore
  readonly act: WorkspaceStore['act']
  readonly t: SessionTranslate
}

/** Props of {@link SessionAllowanceNote}. */
export type SessionAllowanceNoteProps = Pick<PropsRuntime<'conversation.chat.turnNote'>, 'sessionId' | 'turn' | 'useChat'>
  & SessionAllowanceNoteInjected

/**
 * The newest active allowance of the Session's agent, with its revoke action, under the latest completed Turn.
 * An archived Session takes no further work and shows none, and neither does a viewer, who cannot revoke it.
 * @param props - Turn owner props, workspace hooks, agent selection, action runner and copy.
 * @returns the note, or null when no allowance applies or the Turn is not the latest completed one.
 */
export function SessionAllowanceNote({
  sessionId, turn, useChat, useWorkSessions, usePeople, useAllowances, useArchived, selection, act, t,
}: SessionAllowanceNoteProps): ReactNode {
  const latest = useChat(snapshot => snapshot.timeline.turnOrder
    .findLast(number => snapshot.timeline.turns.get(number)?.end?.data.reason.kind === 'completed') === turn.turn)
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(all => all)
  const allowances = useAllowances(all => all)
  const archived = useArchived(value => value)
  const overrides = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot)
  const push = kit.useLabToast()
  const agentId = resolveSessionAgent(overrides, sessionId, workSessions, people, { fallbackToFirst: false })?.id
  const allowance = allowances.filter(item => item.agent === agentId && item.status === 'active'
    && (item.scope === 'session' ? item.session === sessionId : item.scope === 'hour' && (item.expiresAt ?? 0) > Date.now()))
    .sort((left, right) => right.createdAt - left.createdAt)[0]
  if (!latest || archived || allowance === undefined || isSpaceViewer(people)) return null
  return (
    <p className={css.allowed} data-session-allowance={allowance.id}>
      <IconCheckOutlineRegular size={12} />
      {t(allowance.scope === 'hour' ? 'allowanceHour' : 'allowanceSession', { label: allowance.label ?? allowance.capability })}
      <Button size="xs" variant="ghost"
        onClick={() => { runWithActionErrorToast(act('revokeAllowance', { id: allowance.id }), push, t('revokeFailed'), status => actionWhy(t, status)) }}>
        {t('revoke2')}
      </Button>
    </p>
  )
}

/** Inject face of {@link SessionApprovalStatus}. */
export interface SessionApprovalStatusInjected {
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  readonly t: SessionTranslate
}

/** Props of {@link SessionApprovalStatus}. */
export type SessionApprovalStatusProps = Pick<PropsRuntime<'conversation.session.header.status'>, 'sessionId' | 'useSessionStatus'>
  & SessionApprovalStatusInjected

/**
 * The header label of a stored approval. A live interaction or a running turn has its own label from the header.
 * @param props - Session id, live status hook, inbox hook and copy.
 * @returns the label, or null.
 */
export function SessionApprovalStatus({ sessionId, useSessionStatus, useItems, t }: SessionApprovalStatusProps): ReactNode {
  const live = useSessionStatus((snapshot) => {
    const status = snapshot.get(sessionId)
    return status?.running === true || status?.pendingInteraction !== undefined
  })
  const waiting = useItems(items => items.some(item => matchesSessionWindow(item, sessionId)))
  if (live || !waiting) return null
  return (
    <span className={css.status} data-conversation-status><StateDot state="warning" size={10} className={css.dot} />{t('needsApproval')}</span>
  )
}
