/**
 * Inline Work Session / Main Agent permission approval bar rendered above the conversation composer so
 * tool-draft and background-thread permission requests stay in the active or Main Agent window instead of Inbox.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/session/SessionApprovalBar
 */

import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { KindView, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import {
  ApprovalCardView, ApprovalRequestCard, approvalCardOf, discardingCommand, PendingApproval, scopesOf,
  type ApprovalDecision, type ApprovalGrantScope,
} from '@moonweaveai/orsus-client-ui-approval/client'
import { Button, toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { cleanSummaryText, extractTargetPreview, stripApprovalTitlePrefix } from '../shared/InlineApprovalBar.tsx'
import { resolveSessionAgent, type SessionAgentSelectionStore } from './SessionAgentSeat.tsx'
import { storedApprovalSession } from './stored-approvals.ts'
import css from './SessionApprovalBar.module.css'
import { isSpaceViewer } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

/** Action runner invoked by {@link SessionApprovalBar}. */
export type SessionApprovalAct = WorkspaceStore['act']

/** Props of {@link SessionApprovalBar}. */
export interface SessionApprovalBarProps {
  /** Active conversation Session id supplied by the `conversation.input.dock` slot. */
  readonly sessionId: SessionId
  /** Optional standard Session status hook used to avoid duplicating live `ui-approval` cards. */
  readonly useSessionStatus?: PropsRuntime<'conversation.input.dock'>['useSessionStatus'] | undefined
  /** Standard workspace hook; an archived Session is read-only and offers no decision. */
  readonly useWorkspaces?: PropsRuntime<'conversation.input.dock'>['useWorkspaces'] | undefined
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
  /** Copy of the approval card and the takeover action of sensitive calls. */
  readonly cards: ApprovalCards
  /** Why a viewer of the Space cannot decide; absent keeps the card's own locked line. */
  readonly lockReason?: (() => string) | undefined
}

export { isSpaceViewer }

/** Approval stored in the workspace: a decision runs the matching workspace action, and a refused action leaves it open. */
class StoredApproval extends PendingApproval {
  constructor(
    sessionId: SessionId, private readonly item: InboxEntity, agentName: string,
    private readonly act: SessionApprovalAct, words: ApprovalCards['words'], lockReason: string | undefined,
  ) {
    const asked = item.request === undefined ? undefined : words(item.request)
    const summary = asked === undefined ? cleanSummaryText(item.consequence?.trim() || item.body.trim()) : asked.detail ?? ''
    const { toolCall } = item
    const toolName = toolCall?.toolName ?? item.capability ?? ''
    const stored = asked?.title ?? stripApprovalTitlePrefix(item.title)
    // The Host's plain title holds the wire name.
    const reason = toolName !== '' && stored === `Approve ${toolName}` ? toolDisplayName(toolName) : stored
    const pluginId = toolCall?.pluginId ?? item.plugin
    super(sessionId, {
      requestId: item.id,
      toolName,
      reason,
      actorName: agentName,
      agentId: item.agent,
      ...lockReason === undefined ? {} : { lockReason },
      freshApproval: toolCall?.freshApproval === true,
      jobScoped: toolCall?.jobScoped === true,
      ...toolCall?.similar === undefined || toolCall.freshApproval === true ? {} : { similar: toolCall.similar },
      ...pluginId === undefined || toolCall?.freshApproval === true ? {} : { pluginId },
      ...item.risk === undefined ? {} : { riskLevel: item.risk.level, riskTier: item.risk.tier },
      ...summary === '' || summary === reason || summary === toolName ? {} : { impactScope: summary },
    })
  }

  override async answer(outcome: ApprovalDecision, scope: ApprovalGrantScope = 'once'): Promise<void> {
    const result = outcome === 'rejected'
      ? await this.act('denyRequest', { id: this.item.id })
      : await this.act('allowRequest', { id: this.item.id, scope })
    if (!result.ok) throw new Error(`the decision was not stored: ${result.status}`)
    await super.answer(outcome, scope)
  }
}

/**
 * Whether a stored permission request belongs to a Work Session and awaits a decision there.
 * @param item - inbox entity.
 * @param sessionId - Work Session id.
 * @returns true for an open runtime permission item of this Session outside a Messages channel.
 */
export function matchesSessionWindow(
  item: InboxEntity,
  sessionId: string,
): boolean {
  return storedApprovalSession(item) === sessionId
}

/**
 * Render the approval cards directly above the Work Session composer for tool drafts
 * and background-thread requests owned by the active Session or its bound Main Agent.
 * @param props - active Session id, workspace hooks, agent selection store, action runner, and approval copy.
 * @returns one card per open request, oldest first with the keys on the first, or `null` when none is open.
 */
export function SessionApprovalBar({
  sessionId,
  useSessionStatus,
  useWorkspaces,
  useWorkSessions,
  usePeople,
  useItems,
  selection,
  act,
  cards,
  lockReason,
}: SessionApprovalBarProps): ReactNode {
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(all => all)
  const items = useItems(all => all)
  const livePending = useSessionStatus?.(map => map.get(sessionId)?.pendingInteraction)
  const archived = useWorkspaces?.(state => state.archivedSessionIds.includes(sessionId)) === true
  const overrides = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot)

  const sid = String(sessionId)
  const boundAgent = useMemo(
    () => resolveSessionAgent(overrides, sid, workSessions, people, { fallbackToFirst: false }),
    [overrides, sid, workSessions, people],
  )
  const pending = useMemo(
    () => items
      .filter(item => matchesSessionWindow(item, sid))
      .sort((left, right) => left.at - right.at),
    [items, sid],
  )

  // Avoid rendering two stacked approval cards when `ui-approval` already displays a live approval on this Session.
  const hasLiveApprovalPanel = livePending !== undefined
    && (livePending as { readonly kind?: string }).kind === 'approval'
  if (archived || hasLiveApprovalPanel) return null

  if (pending.length === 0) return null

  return (
    <div className={css.stack}>
      {pending.map((item, index) => (
        <StoredApprovalCard
          // The stored item keeps one card across republications, so an in-flight decision stays locked.
          key={item.id}
          sessionId={sessionId}
          item={item}
          agentName={people.find(person => person.id === item.agent)?.name ?? boundAgent?.name ?? item.agent}
          // A review card sits beside the request the agent is blocked on, so both answer to their own keys.
          shortcuts={pending.slice(0, index).every(earlier => reviewOf(earlier) !== undefined)}
          act={act}
          cards={cards}
          viewer={isSpaceViewer(people)}
          lockReason={lockReason?.()}
        />
      ))}
    </div>
  )
}

/**
 * Restoring a checkpoint, asked by an agent, and a command that discards uncommitted work are reviewed in full.
 * @returns what the review card shows, or `undefined` for every other request.
 */
function reviewOf(item: InboxEntity): { readonly why: string | undefined; readonly command?: string } | undefined {
  const why = item.risk?.note
  if (item.request?.action === 'requestRevert') return { why }
  const command = discardingCommand(item.toolCall?.toolName ?? '', item.toolCall?.arguments)
  return command === undefined ? undefined : { why, command }
}

/** One stored request as an approval card. */
function StoredApprovalCard({ sessionId, item: stored, agentName, shortcuts, act, cards, viewer, lockReason }: {
  readonly viewer: boolean
  readonly lockReason: string | undefined
  readonly sessionId: SessionId
  readonly item: InboxEntity
  readonly agentName: string
  readonly shortcuts: boolean
  readonly act: SessionApprovalAct
  readonly cards: ApprovalCards
}): ReactNode {
  const item = useMemo(() => cards.worded(stored), [cards, stored])
  const request = useMemo(
    () => new StoredApproval(sessionId, item, agentName, act, cards.words, viewer ? lockReason : undefined),
    [sessionId, item, agentName, act, cards.words, viewer, lockReason],
  )
  const card = approvalCardOf(request.toolName, item.toolCall?.arguments, { generic: request.freshApproval })
  const takeover = cards.onOpenTakeover === undefined ? undefined : () => { cards.onOpenTakeover?.(item) }
  const preview = item.request === undefined ? extractTargetPreview(item.toolCall?.arguments, card) : undefined
  const rawArguments = item.toolCall?.arguments?.trim() ?? ''
  const shown = item.request === undefined ? rawArguments : cards.values(item.toolCall?.arguments) ?? ''
  const detail = card !== undefined
    ? <ApprovalCardView card={card} t={cards.t} onOpenTakeover={takeover} />
    : shown === '' ? null : shown
  return (
    <div data-session-approval={item.id}>
      <ApprovalRequestCard
        pending={request}
        reason={request.reason}
        detail={detail}
        preview={item.request === undefined ? preview ?? null : detail}
        review={reviewOf(item)}
        shortcuts={shortcuts}
        grants={scopesOf(item).filter(scope => scope === 'session' || scope === 'always')}
        locked={viewer}
        t={cards.t}
        resolveText={cards.resolveText}
        action={card?.takeover === true && takeover !== undefined
          ? <Button size="sm" variant="outline" onClick={takeover}>{cards.t('card.takeover')}</Button>
          : undefined}
      />
    </div>
  )
}
