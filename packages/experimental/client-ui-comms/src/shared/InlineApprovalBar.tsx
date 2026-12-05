/**
 * Shared inline permission approval bar rendered above channel and session composers.
 *
 * @module @moonweaveai/dsh-experimental-client-ui-comms/shared/InlineApprovalBar
 */

import { useState, type ReactNode } from 'react'
import { ApprovalCardView, approvalCardOf } from '@moonweaveai/dsh-client-ui-approval/client'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { InboxEntity } from '../kinds.ts'
import css from '../messages/ChannelApprovalBar.module.css'
import type { ApprovalCards } from './approval-cards.ts'

/** Minimal workspace action runner used by {@link InlineApprovalBar}. */
export type InlineApprovalAct = (
  name: string,
  input: JsonValue,
) => Promise<{ readonly ok: boolean }>

/** Localized copy strings for {@link InlineApprovalBar}. */
export interface InlineApprovalLabels {
  /** Accessible label of the approval region. */
  readonly barAria: string
  /** Headline naming the agent and requested permission. */
  readonly needsPermission: string
  /** Badge text shown when additional approvals are queued behind the current one. */
  readonly moreCount?: string | undefined
  /** Label for the single-use allow button. */
  readonly allowOnce: string
  /** Label for the session-scoped allow button. */
  readonly allowSession: string
  /** Label for the persistent allow button. */
  readonly allowAlways: string
  /** Label for the reject button. */
  readonly reject: string
  /** Error alert shown when an approval or rejection action fails. */
  readonly failed: string
}

/** Props of {@link InlineApprovalBar}. */
export interface InlineApprovalBarProps {
  /** Oldest open approval item currently presented to the user. */
  readonly current: InboxEntity
  /** Display name of the requesting agent. */
  readonly agentName: string
  /** Total number of pending approval items (including `current`). */
  readonly pendingCount: number
  /** Data attribute applied to the root `<section>` (`data-channel-approval` or `data-session-approval`). */
  readonly dataAttr: 'data-channel-approval' | 'data-session-approval'
  /** Workspace action runner (`allowRequest`, `denyRequest`, `setAccess`). */
  readonly act: InlineApprovalAct
  /** Localized strings rendered in the approval bar. */
  readonly labels: InlineApprovalLabels
  /** Exact-change cards of sensitive calls; absent, the bar shows the reason alone. */
  readonly cards?: ApprovalCards | undefined
}

/**
 * Render an inline permission approval bar with allow-once, allow-session, allow-always, and reject controls.
 * @param props - Current approval item, agent name, queue count, attribute name, action runner, and localized labels.
 * @returns The rendered approval region.
 */
export function InlineApprovalBar({
  current,
  agentName,
  pendingCount,
  dataAttr,
  act,
  labels,
  cards,
}: InlineApprovalBarProps): ReactNode {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const freshApproval = current.toolCall?.freshApproval === true
  const toolName = current.toolCall?.toolName ?? current.capability
  const pluginId = freshApproval ? undefined : (current.toolCall?.pluginId ?? current.plugin)
  const reasonText = current.consequence?.trim() || current.body.trim()
  const isBusy = busyId === current.id
  const allowMultiUse = current.repeatable && !freshApproval
  const card = cards === undefined || toolName === undefined
    ? undefined
    : approvalCardOf(toolName, current.toolCall?.arguments, { generic: freshApproval })
  const takeover = cards?.onOpenTakeover

  const allow = async (scope: 'once' | 'session' | 'always'): Promise<void> => {
    if (busyId !== null) return
    setBusyId(current.id)
    setFailed(false)
    try {
      const outcome = await act('allowRequest', { id: current.id, scope })
      if (!outcome.ok) {
        setFailed(true)
        return
      }
      if (!freshApproval && scope === 'always' && pluginId !== undefined && pluginId !== '' && !pluginId.startsWith('tool:')) {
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

  const rootAttr = dataAttr === 'data-channel-approval'
    ? { 'data-channel-approval': current.id }
    : { 'data-session-approval': current.id }

  return (
    <section className={css.bar} role="region" aria-label={labels.barAria} {...rootAttr}>
      <div className={css.header}>
        <span className={css.avatar} aria-hidden="true">
          <lab.Bot name={agentName} size={20} />
        </span>
        <div className={css.copy}>
          <div className={css.titleRow}>
            <span className={css.title}>{labels.needsPermission}</span>
            {toolName !== undefined && toolName !== '' && <span className={css.tag}>{toolName}</span>}
            {pluginId !== undefined && pluginId !== '' && <span className={css.tag}>{pluginId}</span>}
          </div>
          {reasonText !== '' && <p className={css.reason}>{reasonText}</p>}
        </div>
        {pendingCount > 1 && labels.moreCount !== undefined && (
          <span className={css.more}>{labels.moreCount}</span>
        )}
      </div>
      {cards !== undefined && card !== undefined && (
        <div className={css.card}>
          <ApprovalCardView card={card} t={cards.t}
            onOpenTakeover={takeover === undefined ? undefined : () => { takeover(current) }} />
        </div>
      )}
      <div className={css.actions}>
        <lab.Button size="xs" v="primary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('once') }}>
          {labels.allowOnce}
        </lab.Button>
        {allowMultiUse && (
          <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('session') }}>
            {labels.allowSession}
          </lab.Button>
        )}
        {!freshApproval && (
          <lab.Button size="xs" v="secondary" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void allow('always') }}>
            {labels.allowAlways}
          </lab.Button>
        )}
        <span className={css.spacer} />
        <lab.Button size="xs" v="ghost" {...(isBusy ? { s: 'disabled' as const } : {})} onClick={() => { void deny() }}>
          {labels.reject}
        </lab.Button>
      </div>
      {failed && <p className={css.error} role="alert">{labels.failed}</p>}
    </section>
  )
}
