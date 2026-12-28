/**
 * Inline channel permission approval bar rendered directly above the Messages composer so users can approve
 * or deny a channel Resident's pending tool/capability requests without leaving the conversation.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/messages/ChannelApprovalBar
 */

import { useMemo, type ReactNode } from 'react'
import { toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { InlineApprovalBar, stripApprovalTitlePrefix } from '../shared/InlineApprovalBar.tsx'
import type { ActFn, MessagesT } from './types.ts'

const IMPACT_SCOPES = [
  'workspace-read',
  'workspace-write',
  'workspace-delete',
  'external-fs-read',
  'external-fs-write',
  'shell-exec',
  'process-control',
  'network-local',
  'network-public',
  'credential-access',
  'browser-automation',
  'desktop-control',
  'external-comms',
  'external-send',
  'write-external',
  'financial-transaction',
  'identity-auth',
  'system-settings',
  'privilege-change',
  'scheduled-persistent',
  'git-local',
  'git-remote',
  'merge-deploy',
] as const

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

/** Props of {@link ApprovalRequest}. */
export interface ApprovalRequestProps extends Pick<ChannelApprovalBarProps, 'act' | 't' | 'cards'> {
  /** The open request shown. */
  readonly current: InboxEntity
  /** Open requests behind and including this one. */
  readonly pendingCount: number
  /** Display name of the asking agent. */
  readonly agentName: string
}

/**
 * One open request with its answers, worded for the Messages page.
 * @param props - request, asking agent, action runner and translator.
 * @returns the approval bar.
 */
export function ApprovalRequest({ current, pendingCount, agentName, act, t, cards }: ApprovalRequestProps): ReactNode {
  const { request, toolCall, title } = current
  // The Host titles a gated tool call `Approve <wire name>`; the reader sees the tool's name in their language.
  const cleanTitle = request !== undefined && cards !== undefined
    ? cards.words(request).title
    : toolCall !== undefined && title === `Approve ${toolCall.toolName}`
      ? toolDisplayName(toolCall.toolName)
      : stripApprovalTitlePrefix(title)
  return (
    <InlineApprovalBar
      current={current}
      agentName={agentName}
      pendingCount={pendingCount}
      dataAttr="data-channel-approval"
      act={act}
      cards={cards}
      labels={{
        barAria: t('approval.barAria'),
        needsPermission: t('approval.needsPermission', { agent: agentName, title: cleanTitle }),
        moreCount: pendingCount > 1 ? t('approval.moreCount', { count: pendingCount - 1 }) : undefined,
        allowOnce: t('approval.allowOnce'),
        allowSession: t('approval.allowSession'),
        allowJob: t('approval.allowJob'),
        allowAlways: t('approval.allowAlways'),
        similar: what => t('approval.similar', { what }),
        reject: t('approval.reject'),
        failed: t('approval.failed'),
        details: t('approval.details'),
        hideDetails: t('approval.hideDetails'),
        riskLevel: (level) => {
          switch (level.toLowerCase()) {
            case 'low': return t('approval.risk.low')
            case 'medium':
            case 'moderate':
            case 'warn':
            case 'warning': return t('approval.risk.medium')
            case 'high':
            case 'danger':
            case 'severe': return t('approval.risk.high')
            case 'critical': return t('approval.risk.critical')
            default: return undefined
          }
        },
        impactScope: (scope) => {
          const name = scope.trim().toLowerCase().replaceAll('_', '-')
          const known = IMPACT_SCOPES.find(item => item === name)
          return known === undefined ? undefined : t(`approval.scope.${known}`)
        },
      }}
    />
  )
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
  return (
    <ApprovalRequest current={current} pendingCount={pending.length}
      agentName={agentNames.get(current.agent) ?? current.agent} act={act} t={t} cards={cards} />
  )
}
