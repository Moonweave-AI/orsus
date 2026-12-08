/**
 * Shared inline permission approval bar rendered above channel and session composers.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-comms/shared/InlineApprovalBar
 */

import { useState, type ReactNode } from 'react'
import { ApprovalCardView, approvalCardOf, type ApprovalCard } from '@moonweaveai/orsus-client-ui-approval/client'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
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
  /** Label for expanding full approval details/arguments. */
  readonly details?: string | undefined
  /** Label for collapsing expanded approval details/arguments. */
  readonly hideDetails?: string | undefined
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
  /** Workspace action runner (`allowRequest`, `denyRequest`). */
  readonly act: InlineApprovalAct
  /** Localized strings rendered in the approval bar. */
  readonly labels: InlineApprovalLabels
  /** Exact-change cards of sensitive calls; absent, the bar shows the reason alone. */
  readonly cards?: ApprovalCards | undefined
}

/** Strip legacy `Draft:` prefix from approval titles. */
export function stripApprovalTitlePrefix(title: string): string {
  return title.replace(/^Draft:\s*/iu, '').trim()
}

/** Strip appended `Arguments: ...` blocks, legacy autonomy-level prose, and raw fenced/bare JSON blocks from visible summary text. */
function cleanSummaryText(raw: string): string {
  let text = raw.replace(/\r\n/gu, '\n')
  const argsIdx = text.search(/\bArguments:\s*/iu)
  if (argsIdx >= 0) text = text.slice(0, argsIdx)
  text = text.replace(/\bat autonomy level \d+\b\.?\s*/giu, '')
  text = text.replace(/```(?:json)?[\s\S]*?```/giu, '')
  const trimmed = text.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed)
      return ''
    } catch {
      // Not valid JSON; keep the human-readable summary text.
    }
  }
  return trimmed
}

/** Extract a concise single-line target/URL/path/command preview from structured arguments or an approval card. */
function extractTargetPreview(argumentsJson: string | undefined, card: ApprovalCard | undefined): string | undefined {
  if (argumentsJson !== undefined && argumentsJson.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(argumentsJson)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        for (const key of ['command', 'cmd', 'url', 'uri', 'path', 'file_path', 'filePath', 'target', 'to', 'query', 'entry', 'merchant'] as const) {
          const val = rec[key]
          if (typeof val === 'string' && val.trim() !== '') return val.replace(/\s+/gu, ' ').trim()
          if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'string' && val[0].trim() !== '') {
            return val.filter((item): item is string => typeof item === 'string' && item.trim() !== '').join(', ')
          }
        }
      }
    } catch {
      // Malformed JSON falls back to card summary below.
    }
  }
  if (card !== undefined) {
    const firstRow = card.rows[0]
    if (firstRow !== undefined) return firstRow.value.replace(/\s+/gu, ' ').trim()
    const firstLine = card.lines[0]
    if (firstLine !== undefined) return `${firstLine.sign} ${firstLine.text}`.replace(/\s+/gu, ' ').trim()
    if (card.text !== undefined) return card.text.replace(/\s+/gu, ' ').trim()
    const firstExtra = card.extras[0]
    if (firstExtra !== undefined) return `${firstExtra.name}: ${firstExtra.value}`.replace(/\s+/gu, ' ').trim()
  }
  return undefined
}

interface ApprovalRiskMetadata {
  readonly riskLevel?: string | undefined
  readonly riskReason?: string | undefined
  readonly impactScope?: string | undefined
  readonly matchedRule?: string | undefined
}

function readApprovalRiskMetadata(current: InboxEntity): ApprovalRiskMetadata {
  const entityMeta: InboxEntity & ApprovalRiskMetadata = current
  const toolMeta: (NonNullable<InboxEntity['toolCall']> & ApprovalRiskMetadata) | undefined = current.toolCall
  const pick = (a: string | undefined, b: string | undefined): string | undefined => {
    if (typeof a === 'string' && a.trim() !== '') return a.trim()
    if (typeof b === 'string' && b.trim() !== '') return b.trim()
    return undefined
  }
  return {
    riskLevel: pick(entityMeta.riskLevel, toolMeta?.riskLevel),
    riskReason: pick(entityMeta.riskReason, toolMeta?.riskReason),
    impactScope: pick(entityMeta.impactScope, toolMeta?.impactScope),
    matchedRule: pick(entityMeta.matchedRule, toolMeta?.matchedRule),
  }
}

function riskToneOf(level: string | undefined): 'danger' | 'warning' | 'info' | undefined {
  if (level === undefined) return undefined
  const lower = level.toLowerCase()
  if (lower === 'critical' || lower === 'high' || lower === 'danger' || lower === 'severe') return 'danger'
  if (lower === 'medium' || lower === 'moderate' || lower === 'warn' || lower === 'warning') return 'warning'
  return 'info'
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
  const [expanded, setExpanded] = useState(false)

  const freshApproval = current.toolCall?.freshApproval === true
  const toolName = current.toolCall?.toolName ?? current.capability
  const pluginId = freshApproval ? undefined : (current.toolCall?.pluginId ?? current.plugin)
  const risk = readApprovalRiskMetadata(current)
  const riskTone = riskToneOf(risk.riskLevel)
  const rawSummary = current.consequence?.trim() || current.body.trim()
  const reasonText = cleanSummaryText(rawSummary)
  const rawArgs = current.toolCall?.arguments?.trim()
  const isBusy = busyId === current.id
  const allowMultiUse = current.repeatable && !freshApproval
  const card = cards === undefined || toolName === undefined
    ? undefined
    : approvalCardOf(toolName, current.toolCall?.arguments, { generic: freshApproval })
  const takeover = cards?.onOpenTakeover
  const targetPreview = extractTargetPreview(rawArgs, card)
  const hasDetails = card !== undefined || (rawArgs !== undefined && rawArgs !== '')
  const headlineText = labels.needsPermission.replace(/Draft:\s*/iu, '')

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

  const detailsLabel = labels.details ?? cards?.t('details') ?? ''
  const hideDetailsLabel = labels.hideDetails ?? cards?.t('hideDetails') ?? ''

  return (
    <section className={css.bar} role="region" aria-label={labels.barAria} {...rootAttr}>
      <div className={css.header}>
        <span className={css.avatar} aria-hidden="true">
          <lab.PersonAvatar id={current.agent} kind="agent" name={agentName} size={22} />
        </span>
        <div className={css.copy}>
          <div className={css.titleRow}>
            <span className={css.title} title={headlineText}>{headlineText}</span>
            {risk.riskLevel !== undefined && (
              <span className={css.riskBadge} data-tone={riskTone} data-approval-risk-level={risk.riskLevel}>
                {risk.riskLevel}
              </span>
            )}
            {risk.impactScope !== undefined && (
              <span className={css.tag} data-approval-impact-scope="">{risk.impactScope}</span>
            )}
            {risk.matchedRule !== undefined && (
              <span className={css.tag} data-approval-matched-rule="">{risk.matchedRule}</span>
            )}
            {toolName !== undefined && toolName !== '' && <span className={css.tag}>{toolName}</span>}
            {pluginId !== undefined && pluginId !== '' && <span className={css.tag}>{pluginId}</span>}
          </div>
        </div>
        <div className={css.headerMeta}>
          {pendingCount > 1 && labels.moreCount !== undefined && (
            <span className={css.more}>{labels.moreCount}</span>
          )}
          {hasDetails && (
            <button
              type="button"
              className={css.detailsToggle}
              aria-expanded={expanded}
              onClick={() => { setExpanded(value => !value) }}
            >
              {expanded ? hideDetailsLabel : detailsLabel}
            </button>
          )}
        </div>
      </div>
      {(reasonText !== '' || risk.riskReason !== undefined || targetPreview !== undefined) && (
        <div className={css.summaryBlock}>
          {risk.riskReason !== undefined && (
            <p className={css.riskReason} data-approval-risk-reason="">{risk.riskReason}</p>
          )}
          {reasonText !== '' && reasonText !== risk.riskReason && <p className={css.reason}>{reasonText}</p>}
          {targetPreview !== undefined && (
            <code className={css.targetPreview} title={targetPreview}>{targetPreview}</code>
          )}
        </div>
      )}
      {expanded && hasDetails && (
        <div className={css.detailsBox} data-approval-details="">
          {cards !== undefined && card !== undefined
            ? (
              <ApprovalCardView
                card={card}
                t={cards.t}
                onOpenTakeover={takeover === undefined ? undefined : () => { takeover(current) }}
              />
            )
            : (
              rawArgs !== undefined && rawArgs !== '' && <pre className={css.rawArgs}>{rawArgs}</pre>
            )}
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
        {cards !== undefined && card?.takeover === true && takeover !== undefined && !expanded && (
          <lab.Button size="xs" v="secondary" onClick={() => { takeover(current) }}>
            {cards.t('card.takeover')}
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
