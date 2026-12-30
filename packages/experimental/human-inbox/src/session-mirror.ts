/**
 * Non-claiming mirrors of approval and question requests that ordinary Sessions answer in their own UI.
 * @module @moonweaveai/orsus-experimental-human-inbox/session-mirror
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession, type ResidentBindingService, type ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import { endsSessionGrants, type Session, type SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-user-approval'
import { settledApprovalOutcomeOf, type ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import { settledUserQuestionAnswerOf, type AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import { organizationApprovers, sessionOwner } from './decision-routing.ts'
import { InboxUrgencyRejected } from './errors.ts'
import type { HumanInboxProvider } from './service.ts'
import { toolCallOf } from './tool-call.ts'
import { needsOneTimeDecision, type InboxDecisionScope, type InboxItemId, type MemberRef } from './types.ts'

/** The scope field of a decision origin; approval decisions have no one-hour scope, so that choice reports none. */
function grantedScope(scope: InboxDecisionScope | undefined): { readonly scope?: 'once' | 'session' | 'always' } {
  return scope === undefined || scope === 'hour' ? {} : { scope }
}

/** Author recorded on a mirrored item: the Session answerer, which has no resident identity. */
const MIRROR_AUTHOR: MemberRef = { kind: 'agent', resident: ResidentId('session') }

/** Error code of a failed question request, when it carries one. */
function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Lifetime of a one-hour mirrored allowance, in milliseconds. */
const MIRROR_HOUR_MS = 3_600_000

/** Lifetime of a consumable credit created when a mirrored `once` approval is decided asynchronously. */
const MIRROR_ONCE_CREDIT_MS = 10 * 60_000

/** Prefix of `basis.trigger` on a mirrored approval. */
export const SESSION_APPROVAL_TRIGGER = 'session-approval:'

/** Prefix of `basis.trigger` on a mirrored question. */
export const SESSION_QUESTION_TRIGGER = 'session-question:'

/** Optional Session-to-Space lookup exposed by `ctx.spaceRoot` when mounted. */
interface SpaceRootSessionLookup {
  readonly spaceOfSession?: (sessionId: SessionId) => string | undefined
}

function validSpaceId(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' && trimmed !== '$local' ? trimmed : undefined
}

function resolveSessionSpaceId(
  ctx: Context,
  sessionId: SessionId,
  residentSpaceId?: string,
): string | undefined {
  const spaceRoot: SpaceRootSessionLookup | undefined = ctx.get('spaceRoot')
  const fromSession = validSpaceId(spaceRoot?.spaceOfSession?.(sessionId))
  if (fromSession !== undefined) return fromSession
  const fromResident = validSpaceId(residentSpaceId)
  if (fromResident !== undefined) return fromResident
  const spaces = ctx.get('spaceRegistry')?.listSpaces()
  if (spaces === undefined || spaces.length === 0) return undefined
  const active = spaces.find(space => !space.deleted && space.lifecycle === 'active' && !space.archived)
    ?? spaces.find(space => !space.deleted)
    ?? spaces[0]
  return validSpaceId(active?.id)
}

function residentPersonaSpaceId(
  view: { readonly charter?: { readonly personaPage?: { readonly spaceId?: string } } } | undefined,
): string | undefined {
  return view?.charter?.personaPage?.spaceId
}

/** Options of {@link registerSessionMirrors}. */
export interface SessionMirrorOptions {
  /** Recipients of a resident Session's mirrored question besides its charter humans and the organization approvers. */
  readonly fallbackApprovers: readonly PrincipalId[]
}

/** An asking Session whose items have at least one human recipient. */
export interface SessionAddressees {
  readonly session: Session
  /** The Session's resident; undefined for an ordinary Session. */
  readonly resident: ResidentId | undefined
  /** Humans the item goes to. */
  readonly to: PrincipalId[]
}

/** Resolves who owns a Session and which humans see its inbox items. */
export interface SessionRecipients {
  /**
   * Find the resident bound to a Session.
   * @param session - the asking Session.
   * @returns the bound resident, or undefined for an ordinary Session or when the lookup fails (logged).
   */
  readonly owner: (session: Session) => ResidentId | undefined
  /**
   * Name the humans an item of a Session goes to.
   * @param resident - the Session's resident, or undefined for an ordinary Session.
   * @returns the organization's sole active owner for an ordinary Session; the charter escalation, fallback approvers,
   * and organization approvers for a resident Session. Empty when none exists.
   */
  readonly recipients: (resident: ResidentId | undefined) => PrincipalId[]
  /**
   * Name who an item of an asking Session goes to.
   * @param session - the asking Session, or undefined when a request names none.
   * @returns the Session, its resident, and the recipients; undefined without a Session or a recipient.
   */
  readonly addressees: (session: Session | undefined) => SessionAddressees | undefined
}

/**
 * Build the owner and recipient lookups shared by the Session mirrors and the MCP task input adapter.
 * @param ctx - context for Session lookup and logging.
 * @param residents - resident registry that supplies charter escalation.
 * @param bindings - exact durable Session ownership.
 * @param options - fallback approvers.
 * @returns the lookups.
 */
export function sessionRecipients(
  ctx: Context,
  residents: Pick<ResidentService, 'get'>,
  bindings: ResidentBindingService,
  options: SessionMirrorOptions,
): SessionRecipients {
  const getSession = (id: SessionId) => ctx.get('sessions')?.get(id)
  const owner = (session: Session): ResidentId | undefined => {
    try {
      return residentBindingForSession(bindings, session, getSession)?.residentId
    } catch (error) {
      ctx.logger.warn(`human-inbox: resident lookup for Session '${session.id}' failed: ${String(error)}`)
      return undefined
    }
  }
  const recipients = (resident: ResidentId | undefined): PrincipalId[] => {
    if (resident === undefined) {
      const principal = sessionOwner(ctx)
      return principal === undefined ? [] : [principal]
    }
    const charter = residents.get(resident)?.charter.escalation ?? []
    const humans = charter.flatMap(member => member.kind === 'human' ? [member.principal] : [])
    return [...new Set([...humans, ...options.fallbackApprovers, ...organizationApprovers(ctx)])]
  }
  const addressees = (session: Session | undefined): SessionAddressees | undefined => {
    if (session === undefined) return undefined
    const resident = owner(session)
    const to = recipients(resident)
    return to.length === 0 ? undefined : { session, resident, to }
  }
  return { owner, recipients, addressees }
}

/**
 * Mirror `approval/request` and `user-questions/request` calls of ordinary Sessions as inbox items. The listeners always
 * delegate with `next()`, so the Session's own card stays available, and the first answer settles the request: the card's,
 * a decision on the approval item, or an answer to the question item. `decide` accepts a mirrored approval and refuses a
 * mirrored question. Resident Sessions are skipped for approvals, because the resident approval answerer already posts them.
 * An ordinary Session's text is private to its principal, the organization's sole active owner (see `sessionOwner`): the
 * mirror goes only to that principal, and nobody else sees or answers it. The Session is not mirrored when no sole owner
 * exists. A resident Session's question goes to its charter escalation, the fallback approvers and the organization approvers.
 * The mirror settles when the Session's answerer returns: a grant approves the item, a rejection rejects it, and an aborted
 * or unavailable request expires it. A timed question that outlives its wait stays open until the Host bridge answers it.
 * @param ctx - context owning the listeners.
 * @param inbox - inbox the mirrored items are posted to.
 * @param residents - resident registry that supplies charter escalation of resident Sessions.
 * @param bindings - exact durable Session ownership.
 * @param options - extra recipients.
 */
export function registerSessionMirrors(
  ctx: Context,
  inbox: HumanInboxProvider,
  residents: Pick<ResidentService, 'get'>,
  bindings: ResidentBindingService,
  options: SessionMirrorOptions,
): void {
  const getSession = (id: SessionId) => ctx.get('sessions')?.get(id)
  const { owner, recipients, addressees } = sessionRecipients(ctx, residents, bindings, options)
  const settle = (what: string, work: Promise<void>): void => {
    work.catch((error: unknown) => { ctx.logger.warn(`human-inbox: settling the mirrored ${what} failed: ${String(error)}`) })
  }

  /** Bi-directional waiters for live mirrored approval requests, keyed by inbox item id. */
  const activeMirrors = new Map<InboxItemId, {
    readonly sessionId: SessionId
    readonly toolName: string
    readonly principal: PrincipalId
    readonly resolve: (
      decision: { readonly outcome: ApprovalOutcome; readonly by: PrincipalId; readonly scope: InboxDecisionScope },
    ) => void
  }>()
  /** Session-scoped allowances granted from Inbox for ordinary Sessions, cleared on session disposal. */
  const sessionAllowances = new Map<SessionId, Map<string, { readonly by: PrincipalId }>>()
  /** One-hour allowances granted from Inbox for ordinary Sessions, keyed by principal + toolName. */
  const hourAllowances = new Map<string, { readonly by: PrincipalId; readonly expiresAt: number }>()
  /** Persistent always-allow grants for ordinary Sessions, keyed by principal + toolName. */
  const alwaysAllowances = new Map<string, { readonly by: PrincipalId }>()
  /** Short-lived consumable credits for mirrored `once` approvals decided asynchronously after a wait ended. */
  const onceCredits = new Map<string, { readonly by: PrincipalId; readonly expiresAt: number }>()

  const toolKey = (prefix: string, toolName: string): string => `${prefix}\0${toolName}`

  const recordAllowance = (
    principal: PrincipalId, sessionId: SessionId, toolName: string, by: PrincipalId, scope: InboxDecisionScope, at: number,
    isAsyncOnce: boolean,
  ): void => {
    if (scope === 'always') {
      alwaysAllowances.set(toolKey(principal, toolName), { by })
      return
    }
    if (scope === 'hour') {
      hourAllowances.set(toolKey(principal, toolName), { by, expiresAt: at + MIRROR_HOUR_MS })
      return
    }
    if (scope === 'session') {
      const map = sessionAllowances.get(sessionId) ?? new Map<string, { readonly by: PrincipalId }>()
      map.set(toolName, { by })
      sessionAllowances.set(sessionId, map)
      return
    }
    if (isAsyncOnce) {
      onceCredits.set(toolKey(sessionId, toolName), { by, expiresAt: at + MIRROR_ONCE_CREDIT_MS })
    }
  }

  const consumeAllowance = (principal: PrincipalId, sessionId: SessionId, toolName: string, now: number): PrincipalId | undefined => {
    const permanent = alwaysAllowances.get(toolKey(principal, toolName))
    if (permanent !== undefined) return permanent.by
    const hourlyKey = toolKey(principal, toolName)
    const hourly = hourAllowances.get(hourlyKey)
    if (hourly !== undefined) {
      if (hourly.expiresAt > now) return hourly.by
      hourAllowances.delete(hourlyKey)
    }
    const perSession = sessionAllowances.get(sessionId)?.get(toolName)
    if (perSession !== undefined) return perSession.by
    const creditKey = toolKey(sessionId, toolName)
    const credit = onceCredits.get(creditKey)
    if (credit !== undefined) {
      onceCredits.delete(creditKey)
      if (credit.expiresAt > now) return credit.by
    }
    return undefined
  }

  const jobStarts = new Map<SessionId, number>()
  const clearSessionCredits = (sessionId: SessionId): void => {
    sessionAllowances.delete(sessionId)
    const prefix = `${sessionId}\0`
    for (const key of onceCredits.keys()) {
      if (key.startsWith(prefix)) onceCredits.delete(key)
    }
  }

  ctx.effect(function* () {
    yield ctx.on('session/disposed', (session) => {
      jobStarts.delete(session.id)
      clearSessionCredits(session.id)
    })
    yield ctx.on('session/event', (session, event) => {
      if (endsSessionGrants(event)) {
        jobStarts.set(session.id, event.time)
        clearSessionCredits(session.id)
      }
    })

    yield inbox.onChange((change) => {
      if (change.type !== 'decided' || change.item.mirrored !== true || change.item.kind !== 'approval') return
      const decision = change.item.decision
      if (decision === undefined || decision.by.kind !== 'human') return
      const by = decision.by.principal
      const scope = decision.scope ?? 'once'
      // A call that demanded its own decision stores no allowance for later calls.
      const call = change.item.toolCall
      const fresh = needsOneTimeDecision(change.item)
        || (call !== undefined && inbox.requiresFreshApproval(call.sessionId, call.callId))
      const late = call !== undefined && change.item.createdAt < (jobStarts.get(call.sessionId) ?? 0)
      const outcome: ApprovalOutcome = decision.verdict === 'approved' ? 'allowed-once' : 'rejected'
      const active = activeMirrors.get(change.item.id)
      if (active !== undefined) {
        activeMirrors.delete(change.item.id)
        inbox.markSettledByWaiter(change.item.id)
        if (decision.verdict === 'approved' && !fresh && !(late && (scope === 'session' || scope === 'once'))) {
          // With `similar` the asker stores the standing answer; a rule for the whole tool would allow more.
          const own = call?.similar === undefined ? scope : 'once'
          recordAllowance(active.principal, active.sessionId, active.toolName, by, own, decision.at, false)
        }
        active.resolve({ outcome, by, scope })
        return
      }
      if (decision.verdict === 'approved' && call !== undefined && !fresh && !(late && (scope === 'session' || scope === 'once'))) {
        const principal = change.item.to[0]
        if (principal !== undefined) {
          recordAllowance(principal, call.sessionId, call.toolName, by, call.similar === undefined ? scope : 'once', decision.at, true)
        }
      }
    })

    yield ctx.on('approval/request', async (req, next) => {
      if (req.replayed === true) return next()
      const session = (req.sourceSessionId === undefined ? undefined : getSession(req.sourceSessionId)) ?? req.agent.session
      const to = owner(session) === undefined ? recipients(undefined) : []
      if (to.length === 0) return next()
      const principal = to[0]
      const fresh = req.freshApproval === true || inbox.requiresFreshApproval(session.id, req.callId)
      if (principal !== undefined && !fresh && ctx.get('approval')?.effectivePolicy(session) !== 'never') {
        const grantedBy = consumeAllowance(principal, session.id, req.toolName, Date.now())
        if (grantedBy !== undefined) {
          ctx.get('approval')?.noteDecision(req, { by: grantedBy, source: 'allowance' })
          return 'allowed-once'
        }
      }
      let itemId: InboxItemId
      const spaceId = resolveSessionSpaceId(ctx, session.id)
      try {
        const item = await inbox.postToolApproval({
          kind: 'approval',
          to,
          from: MIRROR_AUTHOR,
          title: `Approve ${req.toolName}`,
          body: req.reason ?? `Tool '${req.toolName}' needs approval.`,
          basis: { trigger: `${SESSION_APPROVAL_TRIGGER}${req.callId ?? session.id}` },
          section: 'approvals',
          ...spaceId === undefined ? {} : { spaceId },
          ...(req.computerAct === undefined ? {} : { computerAct: req.computerAct }),
          mirrored: true,
        }, toolCallOf(req, session.id, fresh))
        itemId = item.id
      } catch (error) {
        if (!(error instanceof InboxUrgencyRejected)) ctx.logger.warn(`human-inbox: mirroring '${req.toolName}' failed: ${String(error)}`)
        return next()
      }
      let resolveInbox!: (
        decision: { readonly outcome: ApprovalOutcome; readonly by: PrincipalId; readonly scope: InboxDecisionScope },
      ) => void
      const inboxPromise = new Promise<{
        readonly winner: 'inbox'
        readonly outcome: ApprovalOutcome
        readonly by: PrincipalId
        readonly scope: InboxDecisionScope
      }>((resolve) => {
        resolveInbox = (decision) => { resolve({ winner: 'inbox', ...decision }) }
      })
      if (principal !== undefined) {
        activeMirrors.set(itemId, { sessionId: session.id, toolName: req.toolName, principal, resolve: resolveInbox })
      }
      // If a human decided the item synchronously inside the `posted` notification before we reached this point, honor it immediately.
      const existing = inbox.get(itemId)
      if (existing !== undefined && existing.state !== 'open') {
        activeMirrors.delete(itemId)
        if (existing.state === 'approved') {
          const decision = existing.decision
          if (decision !== undefined && decision.by.kind === 'human') {
            if (principal !== undefined && !fresh) {
              const own = req.similar === undefined ? decision.scope ?? 'once' : 'once'
              recordAllowance(principal, session.id, req.toolName, decision.by.principal, own, decision.at, false)
            }
            ctx.get('approval')?.noteDecision(req, { by: decision.by.principal, source: 'inbox', ...grantedScope(decision.scope) })
          }
          return 'allowed-once'
        }
        if (existing.state === 'rejected') {
          const decision = existing.decision
          if (decision !== undefined && decision.by.kind === 'human') {
            ctx.get('approval')?.noteDecision(req, { by: decision.by.principal, source: 'inbox' })
          }
          return 'rejected'
        }
        return 'cancelled'
      }
      const settledElsewhere = Promise.withResolvers<{ readonly winner: 'settled'; readonly outcome: ApprovalOutcome }>()
      const callerCancel = new AbortController()
      const onAbort = (): void => {
        activeMirrors.delete(itemId)
        const outcome = settledApprovalOutcomeOf(req.signal?.reason)
        if (outcome !== undefined) {
          settle('approval', inbox.settleMirroredApproval(itemId, outcome))
          settledElsewhere.resolve({ winner: 'settled', outcome })
          return
        }
        callerCancel.abort(req.signal?.reason)
        settle('approval', inbox.settleMirroredApproval(itemId, 'cancelled'))
      }
      req.signal?.addEventListener('abort', onAbort, { once: true })
      if (req.signal?.aborted === true) onAbort()
      let rawSession: Promise<ApprovalOutcome>
      try {
        rawSession = Promise.resolve(next())
      } catch (error) {
        rawSession = Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
      const sessionPromise = rawSession.then(
        outcome => ({ winner: 'session' as const, outcome }),
        (error: unknown) => ({ winner: 'session-error' as const, error }),
      )
      try {
        const first = await Promise.race([sessionPromise, inboxPromise, settledElsewhere.promise])
        if (first.winner === 'settled') {
          void sessionPromise.catch(() => undefined)
          return first.outcome
        }
        if (first.winner === 'inbox') {
          void sessionPromise.catch(() => undefined)
          ctx.get('approval')?.noteDecision(req, { by: first.by, source: 'inbox', ...grantedScope(first.scope) })
          return first.outcome
        }
        if (first.winner === 'session-error') {
          const settledOutcome = settledApprovalOutcomeOf(req.signal?.reason)
          if (settledOutcome !== undefined) {
            activeMirrors.delete(itemId)
            settle('approval', inbox.settleMirroredApproval(itemId, settledOutcome))
            return settledOutcome
          }
          activeMirrors.delete(itemId)
          settle('approval', inbox.settleMirroredApproval(itemId, 'unavailable'))
          throw first.error
        }
        if (first.outcome === 'unavailable' && req.signal?.aborted !== true) {
          // No Session UI answered: keep waiting on the Inbox decision or an external inline settlement.
          const waitWinner = await Promise.race([
            inbox.awaitOutcome(itemId, callerCancel.signal).then(outcome => ({ winner: 'inbox' as const, outcome })),
            settledElsewhere.promise,
          ])
          if (waitWinner.winner === 'settled') return waitWinner.outcome
          const decided = inbox.get(itemId)?.decision
          if (decided !== undefined && decided.by.kind === 'human') {
            ctx.get('approval')?.noteDecision(req, { by: decided.by.principal, source: 'inbox', ...grantedScope(decided.scope) })
          }
          return waitWinner.outcome
        }
        const settledOutcome = settledApprovalOutcomeOf(req.signal?.reason)
        const resolvedOutcome = first.outcome === 'unavailable' && settledOutcome !== undefined ? settledOutcome : first.outcome
        activeMirrors.delete(itemId)
        settle('approval', inbox.settleMirroredApproval(itemId, resolvedOutcome))
        return resolvedOutcome
      } finally {
        activeMirrors.delete(itemId)
        req.signal?.removeEventListener('abort', onAbort)
      }
    }, { prepend: true })

    yield ctx.on('user-questions/request', async (request, next) => {
      const asking = addressees(request.agent?.session)
      if (asking === undefined) return next()
      const { session, resident, to } = asking
      const body = request.questions.map(entry => entry.question).join('\n')
      const title = (request.questions.find(entry => entry.header !== undefined)?.header ?? body).slice(0, 80)
      const residentSpaceId = resident === undefined ? undefined : residentPersonaSpaceId(residents.get(resident))
      const spaceId = resolveSessionSpaceId(ctx, session.id, residentSpaceId)
      let itemId: InboxItemId
      try {
        const item = await inbox.post({
          kind: 'question',
          to,
          from: MIRROR_AUTHOR,
          title,
          body,
          basis: { trigger: `${SESSION_QUESTION_TRIGGER}${request.wait?.callId ?? session.id}` },
          section: 'questions',
          ...spaceId === undefined ? {} : { spaceId },
          question: { questions: request.questions },
          mirrored: true,
          ...request.wait === undefined ? {} : {
            toolCall: { sessionId: session.id, callId: request.wait.callId, toolName: 'ask_user_question' },
          },
        })
        itemId = item.id
      } catch (error) {
        ctx.logger.warn(`human-inbox: mirroring a question failed: ${String(error)}`)
        return next()
      }
      // The call stays answerable from Inbox whatever happens to the Session's window. The signal is replaced on the
      // request the later listeners receive, so an Inbox answer withdraws the card a window still shows.
      const fromInbox = Promise.withResolvers<AskUserQuestionAnswer>()
      const withdrawn = new AbortController()
      const asked = request.signal
      Object.assign(request, {
        signal: asked === undefined ? withdrawn.signal : AbortSignal.any([asked, withdrawn.signal]),
      })
      let noProviderError: unknown
      const onAbort = (): void => {
        const answerFromPending = settledUserQuestionAnswerOf(asked?.reason)
        if (answerFromPending !== undefined) {
          fromInbox.resolve(answerFromPending)
          return
        }
        if (noProviderError !== undefined) fromInbox.reject(noProviderError)
      }
      asked?.addEventListener('abort', onAbort, { once: true })
      if (asked?.aborted === true) onAbort()
      const detach = inbox.bindQuestionContinuation(itemId, (given) => {
        fromInbox.resolve(given)
        return true
      })
      try {
        const fromSession = Promise.resolve(next()).catch((error: unknown) => {
          const settledAnswer = settledUserQuestionAnswerOf(asked?.reason)
          if (settledAnswer !== undefined) return settledAnswer
          if (codeOf(error) !== 'NO_PROVIDER' || asked?.aborted === true) throw error
          // No window answered: keep waiting for Inbox (or an external resolvePending) and end the wait with the call.
          noProviderError = error
          return fromInbox.promise
        })
        const answer = await Promise.race([fromSession, fromInbox.promise])
        // The losing side rejects when its request is withdrawn; nothing waits for it.
        fromSession.catch(() => undefined)
        withdrawn.abort(new Error('the question was answered'))
        settle('question', inbox.settleMirroredQuestion(itemId, true))
        return answer
      } catch (error) {
        const settledAnswer = settledUserQuestionAnswerOf(asked?.reason)
        if (settledAnswer !== undefined) {
          withdrawn.abort(new Error('the question was answered'))
          settle('question', inbox.settleMirroredQuestion(itemId, true))
          return settledAnswer
        }
        if (codeOf(error) !== 'ASK_TIMED_OUT') settle('question', inbox.settleMirroredQuestion(itemId, false))
        throw error
      } finally {
        detach()
        asked?.removeEventListener('abort', onAbort)
      }
    }, { prepend: true })
  }, 'human-inbox.session-mirror')
}
