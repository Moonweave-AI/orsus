/**
 * Session feedback: the `feedback/record` event, its command-independent
 * producer, the `sessionFeedback` Host Remote a product surface records
 * through, and the human-facing `/feedback` command. Recording appends one
 * authoritative log-only event and does not start model work. The append is
 * eager but unflushed, so acknowledgement reports that the entry is logged,
 * not that it reached disk.
 * @module @moonweaveai/cantilune-command-feedback
 */

import type { Context } from '@moonweaveai/cordis'
import { CommandDefinitionId } from '@moonweaveai/cantilune-commands/brand'
import type { CommandInvocation, CommandResult } from '@moonweaveai/cantilune-commands'
import { SessionUseDenied, type Session, type SessionStore } from '@moonweaveai/cantilune-session'
import { getOrCreateAnonymousUserId } from '@moonweaveai/cantilune-anonymous-user-id'
import { TypertRemoteService, Remote } from '@moonweaveai/cantilune-typert-protocol'
import type {
  FeedbackCategory,
  FeedbackRecord,
  SessionFeedbackRecordRequest,
  SessionFeedbackRecordResult,
} from './types.ts'

export type * from './types.ts'

/**
 * Every feedback category in the order product surfaces present them; each
 * surface owns its localized labels.
 */
export const FEEDBACK_CATEGORIES = [
  'task-result',
  'instruction-following',
  'product-interaction',
  'service-stability',
  'resource-cost',
  'security-privacy-permission',
  'other',
] as const satisfies readonly FeedbackCategory[]

export const name = 'command-feedback'
export const inject = ['commands', 'sessions']

const USAGE = 'Usage: /feedback <text>'

declare module '@moonweaveai/cordis' {
  interface Context {
    sessionFeedback: SessionFeedbackService
  }
}

/**
 * Record feedback independently of any UI trigger. Surrounding whitespace is
 * discarded and a blank text is recorded as absent; an entry with neither
 * text nor category is still recorded.
 * @param session - session the feedback describes.
 * @param entry - human-authored remark and its category.
 */
export function recordFeedback(session: Session, entry: FeedbackRecord): void {
  const text = entry.text?.trim() ?? ''
  session.append('feedback/record', {
    ...(text.length === 0 ? {} : { text }),
    ...(entry.category === undefined ? {} : { category: entry.category }),
  })
}

function recordSessionFeedback(sessions: SessionStore, session: Session, entry: FeedbackRecord): void {
  sessions.assertUse(session.id, 'open')
  recordFeedback(session, entry)
}

/**
 * Validate, record, and acknowledge one feedback entry. Returning an error
 * leaves no `feedback/record` event.
 * @param sessions - live Session ownership service.
 * @param invocation - receiving agent, raw command input, and UI cancellation.
 * @returns an acknowledgement containing the receiving session and anonymous
 * user ids, or a usage error when no feedback text was supplied.
 */
function executeFeedbackCommand(sessions: SessionStore, invocation: CommandInvocation): CommandResult {
  if (invocation.rawInput.trim().length === 0) {
    return { kind: 'error', text: `Feedback text is required. ${USAGE}` }
  }
  try {
    recordSessionFeedback(sessions, invocation.agent.session, { text: invocation.rawInput })
  } catch (error: unknown) {
    if (!(error instanceof SessionUseDenied)) throw error
    return { kind: 'error', text: error.message }
  }
  return {
    kind: 'success',
    text: `Feedback recorded for session ${invocation.agent.session.id}\nAnonymous user: ${getOrCreateAnonymousUserId()}.`,
  }
}

/** Host Remote through which a product surface records a Session-level remark. */
export class SessionFeedbackService extends TypertRemoteService {
  static inject = ['sessions']

  /**
   * @param ctx - Host context carrying the live Session store.
   */
  constructor(ctx: Context) {
    super(ctx, 'sessionFeedback')
  }

  /**
   * Record one remark on a live Session.
   * @param request - target Session plus the optional text and category.
   * @returns the recorded postcondition, or `session-not-found` when no live
   * Session carries the id.
   */
  @Remote('record')
  record(request: SessionFeedbackRecordRequest): Promise<SessionFeedbackRecordResult> {
    // The executor turns a recording failure into a rejection.
    return new Promise((resolve) => {
      const session = this.ctx.sessions.get(request.sessionId)
      if (session === undefined) {
        resolve({ ok: false, error: { code: 'session-not-found', sessionId: request.sessionId } })
        return
      }
      recordSessionFeedback(this.ctx.sessions, session, request)
      resolve({ ok: true, value: { recorded: true } })
    })
  }
}

/**
 * Register the global `/feedback` command for every composed command adapter
 * and mount the `sessionFeedback` Remote.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(SessionFeedbackService)
  ctx.commands.register({
    definitionId: CommandDefinitionId('@moonweaveai/cantilune-command-feedback'),
    name: 'feedback',
    description: 'Record feedback about this session',
    input: { hint: '<text>' },
    recordInput: false,
    handler: invocation => executeFeedbackCommand(ctx.sessions, invocation),
  })
}
