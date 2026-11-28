/** Browser approval consumer over the existing scoped Remote Event waterfall. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import type { ComposerChainProps } from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { PendingInteractionPublisher } from '@moonweaveai/dsh-client-ui-session/client'
import type { TypertClientEventListener } from '@moonweaveai/dsh-typert-protocol'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { ShortcutCommandId } from '@moonweaveai/dsh-client-shortcuts/client'
import { ApprovalDecisionCard, ApprovalPanel } from './ApprovalPanel.tsx'
import { ApprovalResolvedRow } from './ApprovalResolvedRow.tsx'
import { ResolvedApprovals } from './resolved-approvals.ts'
import { PendingApproval } from './contract/slots.ts'
import { en, zh } from './locales.ts'

export type {
  ApprovalComposerProps,
  ApprovalDecision,
  ApprovalDetailOwnerProps,
  ApprovalPresentationRequest,
  PendingApproval,
} from './contract/slots.ts'
export { ApprovalDecisionCard } from './ApprovalPanel.tsx'
export { classifyApproval } from './risk.ts'
export type { ApprovalAction, ApprovalRisk } from './risk.ts'

/** Native decision card made available to authorized conversation presenters. */
export interface ApprovalDecisionPresenter {
  /**
   * Display the decisions that the authenticated reviewer may take.
   * @param props - localized proposal, actions and current submission status.
   * @returns the decision card for this proposal.
   */
  (props: Parameters<typeof ApprovalDecisionCard>[0]): ReturnType<typeof ApprovalDecisionCard>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Native decision card for a human reviewing a Session-bound proposal. */
    approvalDecisionCard: ApprovalDecisionPresenter
  }
}
export type { ApprovalKey } from './locales.ts'

/** Required services: Agent scopes, Remote Events, Session UI, Slot registry, and copy. */
export const inject = ['sessions', 'remote', 'uiSession', 'slots', 'locale']

const NS = 'approval'

type ApprovalListener = TypertClientEventListener<'approval/request'>
type ClientApprovalRequest = Parameters<ApprovalListener>[0]
type ClientApprovalNext = Parameters<ApprovalListener>[1]
type ClientApprovalOutcome = Awaited<ReturnType<ApprovalListener>>

/* jscpd:ignore-start -- Approval and Question intentionally mirror one Remote waterfall lifecycle. */
/** Present one request until the user answers or its lifetime ends. */
async function answerApproval(
  ctx: ClientContext,
  owner: ClientContext,
  request: ClientApprovalRequest,
  next: ClientApprovalNext,
  registerPendingInteraction: PendingInteractionPublisher<PendingApproval>,
  resolved: ResolvedApprovals,
): Promise<ClientApprovalOutcome> {
  const sessionId = ctx.sessions.scopeOf(owner)
  if (sessionId === undefined) return next()
  const pending = new PendingApproval(sessionId, {
    toolName: request.toolName,
    ...(request.callId === undefined
      ? {}
      : { callId: request.callId }),
    ...(request.reason === undefined ? {} : { reason: request.reason }),
    ...(request.displayReason === undefined ? {} : { displayReason: request.displayReason }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  })
  const completed = Promise.withResolvers<void>()
  const remove = registerPendingInteraction(pending, async () => {
    pending.delegate()
    await completed.promise
  })
  try {
    try {
      const outcome = await pending.result
      resolved.record(sessionId, { key: pending.key, toolName: pending.toolName, outcome, time: Date.now() })
      return outcome
    } catch (error) {
      if (pending.isDelegation(error)) return await next()
      throw error
    }
  } finally {
    remove()
    completed.resolve()
  }
}
/* jscpd:ignore-end */

/**
 * Install approval copy and the scoped waterfall consumer.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.provide('approvalDecisionCard', ApprovalDecisionCard))
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-approval: dictionaries')
  ctx.inject(['shortcuts'], (scope) => {
    const t = ctx.locale.bind(NS)
    const allowBinding = { code: 'Enter', modifiers: ['primary'] } as const
    scope.effect(() => scope.shortcuts.registerFixed({
      id: 'approval.allow' as ShortcutCommandId, label: () => t('allowOnce'), keys: scope.shortcuts.describeBinding(allowBinding).keys,
      bindings: [allowBinding], group: 'approval',
    }), 'ui-approval: fixed allow reference')
    scope.effect(() => scope.shortcuts.registerFixed({
      id: 'approval.reject' as ShortcutCommandId, label: () => t('reject'), keys: ['Esc'], bindings: [{ code: 'Escape', modifiers: [] }], group: 'approval',
    }), 'ui-approval: fixed reject reference')
  })
  const registerPendingInteraction = ctx.uiSession.registerPendingInteraction<PendingApproval>(
    () => 0,
  )
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    priority: 1,
    select: ({ pendingInteraction }: ComposerChainProps): PendingApproval | null =>
      pendingInteraction instanceof PendingApproval ? pendingInteraction : null,
    locale: NS,
    inject: () => ({
      resolveReason: (reason: NonNullable<PendingApproval['displayReason']>) => ctx.locale.resolveText(reason),
    }),
    children: {
      'conversation.approval.detail': { kind: 'single', scope: 'session' },
    },
  }, ApprovalPanel))
  const resolved = new ResolvedApprovals()
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: 'approval-resolved',
    order: -1,
    locale: NS,
    inject: () => ({
      hooks: { resolvedApprovals: resolved },
      dismiss: (sessionId: SessionId) => { resolved.dismiss(sessionId) },
    }),
  }, ApprovalResolvedRow))
  ctx.remote.$on('approval/request', function (request, next) {
    return answerApproval(ctx, this, request, next, registerPendingInteraction, resolved)
  })
}
