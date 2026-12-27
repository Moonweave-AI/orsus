/**
 * Inline channel permission approval bar rendered directly above the Messages composer so users can approve
 * or deny a channel Resident's pending tool/capability requests without leaving the conversation.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/messages/ChannelApprovalBar
 */

import { useMemo, type ReactNode } from 'react'
import type { InboxEntity } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { InlineApprovalBar, stripApprovalTitlePrefix } from '../shared/InlineApprovalBar.tsx'
import type { ActFn, MessagesT } from './types.ts'

/** Props of {@link ChannelApprovalBar}. */
export interface ChannelApprovalBarProps {
  /** Active conversation/channel id. */
  readonly channelId: string
  /** Member person ids (humans and agents) participating in the active channel. */
  readonly memberIds: readonly string[]
  /** Display names keyed by person/agent id. */
  readonly agentNames: ReadonlyMap<string, string>
  /** Cached Inbox entities from the workspace store. */
  readonly inboxItems: readonly InboxEntity[]
  /** Workspace action runner (`allowRequest`, `denyRequest`, `setAccess`). */
  readonly act: ActFn
  /** Translator for the `comms-messages` namespace. */
  readonly t: MessagesT
  /** Exact-change cards of sensitive calls. */
  readonly cards?: ApprovalCards | undefined
}

function matchesChannel(item: InboxEntity, channelId: string): boolean {
  if (item.status !== 'open') return false
  if (item.kind !== 'approval' && item.kind !== 'decision') return false
  if (item.channelId !== undefined) return item.channelId === channelId
  const chatRef = `chat:${channelId}`
  if (item.basis !== undefined && item.basis.includes(chatRef)) return true
  if (item.toolCall?.sessionId === chatRef) return true
  return false
}

/**
 * Render an inline permission approval card for open approvals belonging to agents in the active channel.
 * @param props - active channel id, member ids, display names, inbox items, action runner, and translator.
 * @returns the approval bar above the composer, or `null` when no matching approvals are open.
 */
export function ChannelApprovalBar({
  channelId,
  agentNames,
  inboxItems,
  act,
  t,
  cards,
}: ChannelApprovalBarProps): ReactNode {
  const pending = useMemo(
    () => inboxItems
      .filter(item => matchesChannel(item, channelId))
      .sort((left, right) => left.at - right.at),
    [channelId, inboxItems],
  )

  const current = pending[0]
  if (current === undefined) return null

  const agentName = agentNames.get(current.agent) ?? current.agent
  const cleanTitle = current.request === undefined || cards === undefined
    ? stripApprovalTitlePrefix(current.title)
    : cards.words(current.request).title
  return (
    <InlineApprovalBar
      current={current}
      agentName={agentName}
      pendingCount={pending.length}
      dataAttr="data-channel-approval"
      act={act}
      cards={cards}
      labels={{
        barAria: t('approval.barAria'),
        needsPermission: t('approval.needsPermission', { agent: agentName, title: cleanTitle }),
        moreCount: pending.length > 1 ? t('approval.moreCount', { count: pending.length - 1 }) : undefined,
        allowOnce: t('approval.allowOnce'),
        allowSession: t('approval.allowSession'),
        allowJob: t('approval.allowJob'),
        allowAlways: t('approval.allowAlways'),
        reject: t('approval.reject'),
        failed: t('approval.failed'),
        details: t('approval.details'),
        hideDetails: t('approval.hideDetails'),
      }}
    />
  )
}
