/** Browser approval consumer over the existing scoped Remote Event waterfall. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type { ComposerChainProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { PendingInteractionPublisher } from '@moonweaveai/orsus-client-ui-session/client'
import type { TypertClientEventListener } from '@moonweaveai/orsus-typert-protocol'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ApprovalDecisionCard, ApprovalPanel } from './ApprovalPanel.tsx'
import { ActiveCards, type ActiveCard } from './active-cards.ts'
import { ApprovalResolvedRow } from './ApprovalResolvedRow.tsx'
import { ComputerActReviewCard, type ComputerActReviewCardProps } from './ComputerActReviewCard.tsx'
import { ResolvedApprovals } from './resolved-approvals.ts'
import {
  PendingApproval,
  type ApprovalDecision,
  type ApprovalGrantScope,
  type ApprovalPresentationRequest,
  type ApprovalRequester,
  type ComputerActTakeControlDetail,
} from './contract/slots.ts'
import { en, zh } from './locales.ts'

export type {
  ApprovalComposerProps,
  ApprovalDecision,
  ApprovalDetailOwnerProps,
  ApprovalGrantScope,
  ApprovalPresentationRequest,
  ComputerActApprovalPayload,
  ComputerActDeclaredIntent,
  ComputerActTakeControlDetail,
  SettledApprovalDecision,
} from './contract/slots.ts'
export { PendingApproval } from './contract/slots.ts'
export { ApprovalDecisionCard, ApprovalRequestCard } from './ApprovalPanel.tsx'
export type { ApprovalRequestCardProps } from './ApprovalPanel.tsx'
export { ApprovalCardView } from './ApprovalCardView.tsx'
export type { ApprovalCardTranslate, ApprovalCardViewProps } from './ApprovalCardView.tsx'
export { ComputerActReviewCard }
export type { ComputerActReviewCardProps }
export { approvalCardOf, compactSummaryOf } from './approval-card.ts'
export type {
  ApprovalCard, ApprovalCardKind, ApprovalCardLabel, ApprovalCardLine, ApprovalCardRow,
} from './approval-card.ts'
export { classifyApproval, discardingCommand, resolveApprovalRisk } from './risk.ts'
export type { ApprovalAction, ApprovalRisk, ApprovalRiskTier } from './risk.ts'
export { isRuntimePermissionItem, scopesOf } from './runtime-permission.ts'
export type { AllowScope, ApprovalScopeCandidate, RuntimePermissionCandidate } from './runtime-permission.ts'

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

interface PendingApprovalSnapshotWire extends Omit<ApprovalPresentationRequest, 'signal'> {
  readonly requestId: string
  readonly sessionId: SessionId
  readonly rootSessionId: SessionId
}

interface OptionalWorkspaceStoreFace {
  all(kind: string): readonly {
    readonly id: string
    readonly kind?: string
    readonly name?: string
    readonly sessionId?: string
    readonly agent?: string
  }[]
  act(name: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
}

function optionalWorkspaceStoreOf(ctx: ClientContext): OptionalWorkspaceStoreFace | undefined {
  const candidate = (ctx as { get(service: string): unknown }).get('workspaceStore') as Partial<OptionalWorkspaceStoreFace> | undefined
  if (candidate === undefined || typeof candidate.all !== 'function' || typeof candidate.act !== 'function') return undefined
  return candidate as OptionalWorkspaceStoreFace
}

/** The agent a request comes from when the request names none: the one its conversation shows, otherwise Orsus itself. */
function requesterOf(ctx: ClientContext, pending: PendingApproval): ApprovalRequester {
  const name = pending.actorName?.trim() || ctx.get('conversation')?.agentNames.observe(pending.sessionId).getSnapshot()
  if (name === undefined || name === kit.ORSUS_AGENT.name) return kit.ORSUS_AGENT
  const store = optionalWorkspaceStoreOf(ctx)
  const id = store?.all('session').find(item => item.sessionId === pending.sessionId || item.id === pending.sessionId)?.agent
    ?? store?.all('person').find(item => item.kind === 'agent' && item.name === name)?.id
  return { id, name }
}

async function persistApprovalScopeGrant(
  ctx: ClientContext,
  pending: PendingApproval,
  scope: 'session' | 'always',
): Promise<void> {
  // A request without a capability or marked freshApproval needed a decision of its own; no grant follows from it.
  // With `similar` the asker stores its own narrower rule, and a grant of the whole capability would allow more.
  if (pending.capability === undefined || pending.freshApproval || pending.similar !== undefined) return
  const store = optionalWorkspaceStoreOf(ctx)
  if (store === undefined) return
  try {
    const workSession = store.all('session').find(
      item => item.sessionId === pending.sessionId || item.id === pending.sessionId,
    )
    const namedAgent = workSession?.agent !== undefined
      ? undefined
      : pending.actorName === undefined
        ? undefined
        : store.all('person').find(item => item.kind === 'agent' && item.name === pending.actorName)
    const agentId = pending.agentId ?? workSession?.agent ?? namedAgent?.id
    if (agentId === undefined) return
    await store.act('grantAllowance', {
      agent: agentId,
      capability: pending.capability,
      scope,
      ...(scope === 'session' ? { session: pending.sessionId } : {}),
    })
    if (scope === 'always' && pending.pluginId !== undefined && pending.pluginId !== '') {
      await store.act('setAccess', {
        agent: agentId,
        plugin: pending.pluginId,
        level: 'write',
      })
    }
  } catch {
    // Best-effort grant persistence must never block resolving the live approval prompt.
  }
}

interface OptionalUiConversationFace {
  imageUrl?(
    sessionId: SessionId,
    attachment: {
      readonly attachmentId: string
      readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
      readonly bytes: number
      readonly width: number
      readonly height: number
    },
  ): Promise<string>
}

interface OptionalScreenControlFace {
  pauseForTakeover?(sessionId: SessionId): void | Promise<void>
  setStayPaused?(sessionId: SessionId, pinned: boolean): void | Promise<void>
}

interface OptionalEnvironmentOpenerFace {
  open?(options?: { readonly sessionId?: SessionId }): Promise<void>
}

function optionalServiceOf(ctx: ClientContext, name: string): object | undefined {
  const candidate = (ctx as { get(service: string): unknown }).get(name)
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

async function resolveComputerActCropUrl(
  ctx: ClientContext,
  sessionId: SessionId,
  attachmentId: string,
): Promise<string | undefined> {
  const conversation: OptionalUiConversationFace | undefined = optionalServiceOf(ctx, 'uiConversation')
  if (typeof conversation?.imageUrl !== 'function') return undefined
  try {
    return await conversation.imageUrl(sessionId, {
      attachmentId,
      mediaType: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
    })
  } catch {
    // Missing or expired crop attachments fall back to the text bounds card cleanly.
    return undefined
  }
}

async function dispatchTakeControl(ctx: ClientContext, pending: PendingApproval): Promise<void> {
  const screenEntry: OptionalScreenControlFace | undefined = optionalServiceOf(ctx, 'screenSessionEntry')
  if (typeof screenEntry?.pauseForTakeover === 'function') {
    await Promise.resolve(screenEntry.pauseForTakeover(pending.sessionId)).catch(() => undefined)
  } else if (typeof screenEntry?.setStayPaused === 'function') {
    await Promise.resolve(screenEntry.setStayPaused(pending.sessionId, true)).catch(() => undefined)
  }
  const envOpener: OptionalEnvironmentOpenerFace | undefined = optionalServiceOf(ctx, 'environmentViewTab')
  if (typeof envOpener?.open === 'function') {
    await envOpener.open({ sessionId: pending.sessionId }).catch(() => undefined)
  }
  if (pending.computerAct !== undefined && typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    const detail: ComputerActTakeControlDetail = {
      sessionId: pending.sessionId,
      ...(pending.requestId === undefined ? {} : { requestId: pending.requestId }),
      ...(pending.callId === undefined ? {} : { callId: pending.callId }),
      computerAct: pending.computerAct,
    }
    window.dispatchEvent(new CustomEvent<ComputerActTakeControlDetail>('orsus:computer-act:take-control', { detail }))
  }
}

interface PendingApprovalRemoteFace {
  pendingApprovals?(
    sessionId: SessionId,
  ): Promise<{ readonly ok: true; readonly value: readonly PendingApprovalSnapshotWire[] } | { readonly ok: false }>
  resolvePendingApproval?(
    requestId: string,
    outcome: ApprovalDecision,
    scope?: ApprovalGrantScope,
  ): Promise<{ readonly ok: true; readonly value: boolean } | { readonly ok: false }>
  replayPendingApprovals?(sessionId: SessionId): Promise<{ readonly ok: true; readonly value: number } | { readonly ok: false }>
}

/** The Host's approval service. The gateway provides each Remote namespace as a service of its own, not as a property of `remote`. */
function pendingApprovalRemoteOf(ctx: ClientContext): PendingApprovalRemoteFace | undefined {
  return ctx.get('remote.permissionPresets') as PendingApprovalRemoteFace | undefined
}

/**
 * Answer the request on the Host together with its standing scope; the listener's own reply carries the outcome alone.
 * @returns whether the Host took the answer with this scope.
 */
async function keepStandingAnswer(
  ctx: ClientContext, requestId: string, outcome: ApprovalDecision, scope: ApprovalGrantScope,
): Promise<boolean> {
  try {
    const reply = await pendingApprovalRemoteOf(ctx)?.resolvePendingApproval?.(requestId, outcome, scope)
    return reply?.ok === true && reply.value
  } catch {
    // The connection failed; the card then says that only this call was allowed.
    return false
  }
}

function requestIdentity(
  sessionId: SessionId,
  request: { readonly requestId?: string; readonly callId?: ToolCallId; readonly toolName: string },
): string {
  if (request.requestId !== undefined) return `id:${request.requestId}`
  if (request.callId !== undefined) return `call:${sessionId}:${request.callId}`
  return `tool:${sessionId}:${request.toolName}`
}

/* jscpd:ignore-start -- Approval and Question intentionally mirror one Remote waterfall lifecycle. */
/** Present one request until the user answers or its lifetime ends. */
async function answerApproval(
  ctx: ClientContext,
  owner: ClientContext,
  request: ClientApprovalRequest,
  next: ClientApprovalNext,
  registerPendingInteraction: PendingInteractionPublisher<PendingApproval>,
  resolved: ResolvedApprovals,
  activeCards: ActiveCards,
): Promise<ClientApprovalOutcome> {
  const sessionId = ctx.sessions.scopeOf(owner)
  if (sessionId === undefined) return next()
  const identity = requestIdentity(sessionId, request)
  const prior = activeCards.get(identity)
  if (prior !== undefined && prior.source === 'recovered') {
    prior.remove()
    prior.pending.abort(new Error('superseded by live approval request'))
    activeCards.delete(identity)
  }
  const pending = new PendingApproval(sessionId, {
    ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
    toolName: request.toolName,
    ...(request.callId === undefined
      ? {}
      : { callId: request.callId }),
    ...(request.reason === undefined ? {} : { reason: request.reason }),
    ...(request.displayReason === undefined ? {} : { displayReason: request.displayReason }),
    ...(request.actorName === undefined ? {} : { actorName: request.actorName }),
    ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
    ...(request.pluginId === undefined ? {} : { pluginId: request.pluginId }),
    ...(request.capability === undefined ? {} : { capability: request.capability }),
    ...(request.freshApproval === undefined ? {} : { freshApproval: request.freshApproval }),
    ...(request.jobScoped === undefined ? {} : { jobScoped: request.jobScoped }),
    ...(request.similar === undefined ? {} : { similar: request.similar }),
    ...(request.riskTier === undefined ? {} : { riskTier: request.riskTier }),
    ...(request.riskLevel === undefined ? {} : { riskLevel: request.riskLevel }),
    ...(request.riskReason === undefined ? {} : { riskReason: request.riskReason }),
    ...(request.impactScope === undefined ? {} : { impactScope: request.impactScope }),
    ...(request.matchedRule === undefined ? {} : { matchedRule: request.matchedRule }),
    ...(request.computerAct === undefined ? {} : { computerAct: request.computerAct }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  })
  const completed = Promise.withResolvers<void>()
  const remove = registerPendingInteraction(pending, async () => {
    pending.delegate()
    await completed.promise
  })
  const card: ActiveCard = { pending, remove, source: 'waterfall' }
  activeCards.set(identity, card)
  try {
    try {
      const outcome = await pending.result
      const { scope } = pending
      const kept = scope === 'once' || pending.requestId === undefined
        || await keepStandingAnswer(ctx, pending.requestId, outcome, scope)
      resolved.record(sessionId, {
        key: pending.key, toolName: pending.toolName, outcome, time: Date.now(), scope: kept ? scope : 'not-kept',
      })
      return outcome
    } catch (error) {
      if (pending.isDelegation(error)) return await next()
      throw error
    }
  } finally {
    if (activeCards.get(identity) === card) activeCards.delete(identity)
    remove()
    completed.resolve()
  }
}
/* jscpd:ignore-end */

/**
 * Reconcile pending Host approvals when a user attaches or navigates back to a Session,
 * and dismiss live cards when the Session's activity projection reports zero open approvals.
 */
function syncPendingApprovals(
  ctx: ClientContext,
  registerPendingInteraction: PendingInteractionPublisher<PendingApproval>,
  resolved: ResolvedApprovals,
  activeCards: ActiveCards,
): () => void {
  const sessions = ctx.sessions
  const list = sessions.list as { readonly subscribe?: typeof sessions.list.subscribe } | undefined
  if (list?.subscribe === undefined) return () => {}
  const stopProjections = new Map<SessionId, () => void>()
  const querying = new Set<SessionId>()
  let disposed = false
  const isDisposed = (): boolean => disposed

  const dismissSessionCards = (sessionId: SessionId, onlyRecovered: boolean): void => {
    for (const [identity, card] of activeCards.entries()) {
      if (card.pending.sessionId !== sessionId) continue
      if (onlyRecovered && card.source !== 'recovered') continue
      activeCards.delete(identity)
      card.remove()
      card.pending.abort(new Error('approval settled externally'))
    }
  }

  const recoverForSession = async (sessionId: SessionId): Promise<void> => {
    if (disposed || querying.has(sessionId)) return
    const remote = pendingApprovalRemoteOf(ctx)
    if (remote?.pendingApprovals === undefined) return
    querying.add(sessionId)
    try {
      const response = await remote.pendingApprovals(sessionId)
      if (isDisposed() || !response.ok) return
      const liveIds = new Set<string>()
      for (const item of response.value) {
        const displaySessionId = item.rootSessionId === sessionId ? sessionId : item.sessionId
        const identity = requestIdentity(displaySessionId, item)
        liveIds.add(identity)
        if (activeCards.get(identity) !== undefined) continue
        const pending = new PendingApproval(displaySessionId, {
          requestId: item.requestId,
          toolName: item.toolName,
          ...(item.callId === undefined ? {} : { callId: item.callId }),
          ...(item.reason === undefined ? {} : { reason: item.reason }),
          ...(item.displayReason === undefined ? {} : { displayReason: item.displayReason }),
          ...(item.actorName === undefined ? {} : { actorName: item.actorName }),
          ...(item.agentId === undefined ? {} : { agentId: item.agentId }),
          ...(item.pluginId === undefined ? {} : { pluginId: item.pluginId }),
          ...(item.capability === undefined ? {} : { capability: item.capability }),
          ...(item.freshApproval === undefined ? {} : { freshApproval: item.freshApproval }),
          ...(item.jobScoped === undefined ? {} : { jobScoped: item.jobScoped }),
          ...(item.similar === undefined ? {} : { similar: item.similar }),
          ...(item.riskTier === undefined ? {} : { riskTier: item.riskTier }),
          ...(item.riskLevel === undefined ? {} : { riskLevel: item.riskLevel }),
          ...(item.riskReason === undefined ? {} : { riskReason: item.riskReason }),
          ...(item.impactScope === undefined ? {} : { impactScope: item.impactScope }),
          ...(item.matchedRule === undefined ? {} : { matchedRule: item.matchedRule }),
          ...(item.computerAct === undefined ? {} : { computerAct: item.computerAct }),
          ...(item.locked === undefined ? {} : { locked: item.locked }),
          ...(item.lockReason === undefined ? {} : { lockReason: item.lockReason }),
        })
        const remove = registerPendingInteraction(pending, async () => {
          pending.abort(new Error('pending approval unloaded'))
          await pending.result.catch(() => undefined)
        })
        const card: ActiveCard = { pending, remove, source: 'recovered' }
        activeCards.set(identity, card)
        void pending.result.then(async (outcome) => {
          const scope = pending.scope
          resolved.record(displaySessionId, { key: pending.key, toolName: pending.toolName, outcome, time: Date.now(), scope })
          if (remote.resolvePendingApproval !== undefined) {
            if (scope === 'once') {
              await remote.resolvePendingApproval(item.requestId, outcome)
            } else {
              await remote.resolvePendingApproval(item.requestId, outcome, scope)
            }
          }
        }, () => undefined).finally(() => {
          if (activeCards.get(identity) === card) activeCards.delete(identity)
          remove()
        })
      }
      for (const [identity, card] of activeCards.entries()) {
        if (card.source === 'recovered' && card.pending.sessionId === sessionId && !liveIds.has(identity)) {
          activeCards.delete(identity)
          card.remove()
          card.pending.abort(new Error('approval no longer pending'))
        }
      }
    } catch {
      // Transport or projection errors are non-fatal; the next session update retries cleanly.
    } finally {
      querying.delete(sessionId)
    }
  }

  const reconcile = (): void => {
    if (disposed) return
    const snapshot = sessions.list.getSnapshot() as { readonly byId?: ReturnType<typeof sessions.list.getSnapshot>['byId'] } | undefined
    const byId = snapshot?.byId
    if (byId === undefined) return
    const bound = new Map(Object.values(byId).flatMap((summary) => {
      const binding = sessions.binding(summary.id)
      return binding === undefined ? [] : [[summary.id, binding] as const]
    }))
    for (const [sessionId, stop] of [...stopProjections.entries()]) {
      if (bound.has(sessionId)) continue
      stop()
      stopProjections.delete(sessionId)
      dismissSessionCards(sessionId, true)
    }
    for (const [sessionId, binding] of bound) {
      if (stopProjections.has(sessionId)) continue
      const projections = binding.session.projections as { readonly faceOf?: typeof binding.session.projections.faceOf } | undefined
      const activityFace = projections?.faceOf?.('sessionActivity')
      const onActivity = (): void => {
        const view: unknown = activityFace?.getSnapshot()
        const openApprovals = typeof view === 'object' && view !== null && 'openApprovals' in view && typeof view.openApprovals === 'number'
          ? view.openApprovals
          : undefined
        if (openApprovals === 0) {
          dismissSessionCards(sessionId, true)
        } else if (openApprovals !== undefined && openApprovals > 0) {
          void recoverForSession(sessionId)
        }
      }
      const subscribable = activityFace as { readonly subscribe?: (listener: () => void) => () => void } | undefined
      const stopActivity = subscribable?.subscribe?.(onActivity) ?? (() => {})
      stopProjections.set(sessionId, stopActivity)
      void recoverForSession(sessionId)
    }
  }

  reconcile()
  const stopList = sessions.list.subscribe(reconcile)
  return () => {
    disposed = true
    stopList()
    for (const stop of stopProjections.values()) stop()
    stopProjections.clear()
    for (const [identity, card] of activeCards.entries()) {
      if (card.source !== 'recovered') continue
      activeCards.delete(identity)
      card.remove()
      card.pending.abort(new Error('ui-approval disposed'))
    }
  }
}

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
      id: 'approval.reject' as ShortcutCommandId, label: () => t('reject'), keys: ['D'], bindings: [{ code: 'KeyD', modifiers: [] }], group: 'approval',
    }), 'ui-approval: fixed reject reference')
  })
  const registerPendingInteraction = ctx.uiSession.registerPendingInteraction<PendingApproval>(
    () => 0,
  )
  const resolved = new ResolvedApprovals()
  const activeCards = new ActiveCards()
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    priority: 1,
    select: ({ pendingInteraction }: ComposerChainProps): PendingApproval | null =>
      pendingInteraction instanceof PendingApproval ? pendingInteraction : null,
    locale: NS,
    inject: () => ({
      resolveReason: (reason: NonNullable<PendingApproval['displayReason']>) => ctx.locale.resolveText(reason),
      requesterOf: (pending: PendingApproval) => requesterOf(ctx, pending),
      applyScopeGrant: (pending: PendingApproval, scope: 'session' | 'always') => persistApprovalScopeGrant(ctx, pending, scope),
      loadCropImage: (sessionId: SessionId, attachmentId: string) => resolveComputerActCropUrl(ctx, sessionId, attachmentId),
      onTakeControl: (pending: PendingApproval) => dispatchTakeControl(ctx, pending),
      hooks: { pendingApprovals: activeCards },
    }),
    children: {
      'conversation.approval.detail': { kind: 'single', scope: 'session' },
    },
  }, ApprovalPanel))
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
  ctx.effect(
    () => syncPendingApprovals(ctx, registerPendingInteraction, resolved, activeCards),
    'ui-approval: pending approval recovery',
  )
  ctx.remote.$on('approval/request', function (request, next) {
    return answerApproval(ctx, this, request, next, registerPendingInteraction, resolved, activeCards)
  })
}
