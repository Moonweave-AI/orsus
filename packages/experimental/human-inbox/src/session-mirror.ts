/**
 * Non-claiming mirrors of approval and question requests that ordinary Sessions answer in their own UI.
 * @module @moonweaveai/dsh-experimental-human-inbox/session-mirror
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession, type ResidentBindingService, type ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { PrincipalId } from '@moonweaveai/dsh-experimental-resident/types'
import type { Session, SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/dsh-user-approval/types'
import type {} from '@moonweaveai/dsh-user-questions/types'
import { organizationApprovers, sessionOwner } from './decision-routing.ts'
import { InboxUrgencyRejected } from './errors.ts'
import type { HumanInboxProvider } from './service.ts'
import type { InboxItemId, MemberRef } from './types.ts'

/** Author recorded on a mirrored item: the Session answerer, which has no resident identity. */
const MIRROR_AUTHOR: MemberRef = { kind: 'agent', resident: ResidentId('session') }

/** Prefix of `basis.trigger` on a mirrored approval. */
export const SESSION_APPROVAL_TRIGGER = 'session-approval:'

/** Prefix of `basis.trigger` on a mirrored question. */
export const SESSION_QUESTION_TRIGGER = 'session-question:'

/** Options of {@link registerSessionMirrors}. */
export interface SessionMirrorOptions {
  /** Recipients of a resident Session's mirrored question besides its charter humans and the organization approvers. */
  readonly fallbackApprovers: readonly PrincipalId[]
}

/**
 * Mirror `approval/request` and `user-questions/request` calls of ordinary Sessions as inbox items. The listeners always
 * delegate with `next()` and return its answer unchanged, so the Session's own card stays the only answerer: one
 * request has two renderings, and a human decides it in the Session, never through `decide`. Resident Sessions are skipped
 * for approvals, because the resident approval answerer already posts them. An ordinary Session's text is private to its
 * principal, the organization's sole active owner (see `sessionOwner`): the mirror goes only to that principal, and nobody
 * else sees or answers it. The Session is not mirrored when no sole owner exists. A resident Session's question goes to its
 * charter escalation, the fallback approvers and the organization approvers.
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
  const settle = (what: string, work: Promise<void>): void => {
    work.catch((error: unknown) => { ctx.logger.warn(`human-inbox: settling the mirrored ${what} failed: ${String(error)}`) })
  }

  ctx.effect(function* () {
    yield ctx.on('approval/request', async (req, next) => {
      const session = req.agent.session
      const to = owner(session) === undefined ? recipients(undefined) : []
      if (to.length === 0) return next()
      let itemId: InboxItemId
      try {
        const item = await inbox.postToolApproval({
          kind: 'approval',
          to,
          from: MIRROR_AUTHOR,
          title: `Approve ${req.toolName}`,
          body: req.reason ?? `Tool '${req.toolName}' needs approval.`,
          basis: { trigger: `${SESSION_APPROVAL_TRIGGER}${req.callId ?? session.id}` },
          section: 'approvals',
          mirrored: true,
        }, { sessionId: session.id, toolName: req.toolName, callId: req.callId })
        itemId = item.id
      } catch (error) {
        if (!(error instanceof InboxUrgencyRejected)) ctx.logger.warn(`human-inbox: mirroring '${req.toolName}' failed: ${String(error)}`)
        return next()
      }
      const onAbort = (): void => { settle('approval', inbox.settleMirroredApproval(itemId, 'cancelled')) }
      req.signal?.addEventListener('abort', onAbort, { once: true })
      let outcome: ApprovalOutcome
      try {
        outcome = await next()
      } catch (error) {
        settle('approval', inbox.settleMirroredApproval(itemId, 'unavailable'))
        throw error
      } finally {
        req.signal?.removeEventListener('abort', onAbort)
      }
      settle('approval', inbox.settleMirroredApproval(itemId, outcome))
      return outcome
    }, { prepend: true })

    yield ctx.on('user-questions/request', async (request, next) => {
      const session = request.agent?.session
      if (session === undefined) return next()
      const to = recipients(owner(session))
      if (to.length === 0) return next()
      const body = request.questions.map(entry => entry.question).join('\n')
      const title = (request.questions.find(entry => entry.header !== undefined)?.header ?? body).slice(0, 80)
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
      try {
        const answer = await next()
        settle('question', inbox.settleMirroredQuestion(itemId, true))
        return answer
      } catch (error) {
        const timedOut = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ASK_TIMED_OUT'
        if (!timedOut) settle('question', inbox.settleMirroredQuestion(itemId, false))
        throw error
      }
    }, { prepend: true })
  }, 'human-inbox.session-mirror')
}
