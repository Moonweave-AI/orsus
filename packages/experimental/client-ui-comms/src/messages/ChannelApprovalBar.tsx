/**
 * Inline channel permission approval bar rendered directly above the Messages composer so users can approve
 * or deny a channel Resident's pending tool/capability requests without leaving the conversation.
 * @module @moonweaveai/dsh-experimental-client-ui-comms/messages/ChannelApprovalBar
 */

import { useMemo, useState, type ReactNode } from 'react'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity } from '../kinds.ts'
import type { ActFn, MessagesT } from './types.ts'
import css from './ChannelApprovalBar.module.css'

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
}

function matchesChannel(item: InboxEntity, channelId: string, members: ReadonlySet<string>): boolean {
  if (item.status !== 'open') return false
  if (item.kind !== 'approval' && item.kind !== 'decision') return false
  if (item.channelId !== undefined) return item.channelId === channelId
  const chatRef = `chat:${channelId}`
  if (item.basis !== undefined && item.basis.includes(chatRef)) return true
  if (item.toolCall?.sessionId === chatRef) return true
  return members.has(item.agent)
}

/**
 * Render an inline permission approval card for open approvals belonging to agents in the active channel.
 * @param props - active channel id, member ids, display names, inbox items, action runner, and translator.
 * @returns the approval bar above the composer, or `null` when no matching approvals are open.
 */
export function ChannelApprovalBar({
  channelId,
  memberIds,
  agentNames,
  inboxItems,
  act,
  t,
}: ChannelApprovalBarProps): ReactNode {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const pending = useMemo(() => {
    const members = new Set(memberIds)
    return inboxItems
      .filter(item => matchesChannel(item, channelId, members))
      .sort((left, right) => left.at - right.at)
  }, [channelId, inboxItems, memberIds])

  const current = pending[0]
  if (current === undefined) return null

  const agentName = agentNames.get(current.agent) ?? current.agent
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
    <section className={css.bar} role="region" aria-label={t('approval.barAria')} data-channel-approval={current.id}>
      <div className={css.header}>
        <span className={css.avatar} aria-hidden="true">
          <lab.Bot name={agentName} size={20} />
        </span>
        <div className={css.copy}>
          <div className={css.titleRow}>
            <span className={css.title}>{t('approval.needsPermission', { agent: agentName, title: current.title })}</span>
            {toolName !== undefined && toolName !== '' && <span className={css.tag}>{toolName}</span>}
            {pluginId !== undefined && pluginId !== '' && <span className={css.tag}>{pluginId}</span>}
          </div>
          {reasonText !== '' && <p className={css.reason}>{reasonText}</p>}
        </div>
        {pending.length > 1 && (
          <span className={css.more}>{t('approval.moreCount', { count: pending.length - 1 })}</span>
        )}
      </div>
      <div className={css.actions}>
        <lab.Button size="xs" v="primary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('once') }}>
          {t('approval.allowOnce')}
        </lab.Button>
        {current.repeatable && (
          <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('session') }}>
            {t('approval.allowSession')}
          </lab.Button>
        )}
        <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('always') }}>
          {t('approval.allowAlways')}
        </lab.Button>
        <span className={css.spacer} />
        <lab.Button size="xs" v="ghost" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void deny() }}>
          {t('approval.reject')}
        </lab.Button>
      </div>
      {failed && <p className={css.error} role="alert">{t('approval.failed')}</p>}
    </section>
  )
}
