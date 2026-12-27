/** Session-scoped first replies for private code review previews. @module */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller/types'
import { brandString } from '@moonweaveai/orsus-brand'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import { CodeReviewError, headMoved } from './errors.ts'
import { LOCAL } from './local.ts'
import type { CodeReviewService, ReviewActor, ReviewDraftResult, ReviewKey } from './types.ts'

interface Draft {
  readonly actor: ReviewActor
  readonly key: ReviewKey
  readonly head: string
  readonly requestId: SessionRequestId
  readonly calls: Set<string>
  turn?: number
  claimed: boolean
  read: boolean
  state: ReviewDraftResult['state']
  body: string
}

function unavailable(): CodeReviewError {
  return new CodeReviewError('CODE_REVIEW_UNKNOWN', {
    en: 'This review draft is unavailable. Reopen the review and start a new draft.',
    zh: '这份评审草稿不可用。请重新打开评审并生成新草稿。',
  })
}

function sameKey(key: ReviewKey, other: ReviewKey): boolean {
  return key.provider === other.provider && key.repository === other.repository && key.number === other.number
}

function matchesRead(args: string, key: ReviewKey): boolean {
  let value: unknown
  try {
    value = JSON.parse(args)
  } catch (_invalidJson) {
    return false
  }
  return typeof value === 'object' && value !== null
    && 'provider' in value && value.provider === key.provider
    && 'repository' in value && value.repository === key.repository
    && 'number' in value && value.number === key.number
}

function observe(draft: Draft, event: SessionEvent, limit: number): void {
  if (draft.state !== 'running') return
  switch (event.type) {
    case 'turn/start':
      if (draft.turn !== undefined) draft.state = 'failed'
      draft.turn = event.data.turn
      break
    case 'user/message': {
      const source = event.data.source
      if (source.kind !== 'user') break
      if (draft.claimed || !('rpcId' in source) || source.rpcId !== draft.requestId) draft.state = 'failed'
      else draft.claimed = true
      break
    }
    case 'tool/call':
      if (event.data.turn === draft.turn && draft.claimed && event.data.name === 'review_read') {
        if (matchesRead(event.data.arguments, draft.key)) draft.calls.add(event.data.callId)
        else draft.state = 'failed'
      }
      break
    case 'tool/result': {
      const { message, turn } = event.data
      if (draft.turn === turn && draft.calls.delete(message.toolCallId) && !message.isError) draft.read = true
      break
    }
    case 'assistant/message': {
      const { message, interrupted, turn } = event.data
      draft.body = ''
      if (turn !== draft.turn || !draft.read || interrupted || message.content.some(part => part.type === 'tool-call')) break
      const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim()
      if (text.length <= limit) draft.body = text
      break
    }
    case 'turn/end':
      draft.state = draft.turn === event.data.turn && event.data.reason.kind === 'completed' && draft.body !== '' ? 'ready' : 'failed'
      draft.calls.clear()
      break
    default:
      // The open event vocabulary also includes streaming fragments and plugin records.
      break
  }
}

interface AccountScope {
  sessionVisibleIds(ids: readonly string[]): Promise<ReadonlySet<string>>
}

/** Private draft tracking for one verified-member controller lifetime. */
export class ReviewDrafts {
  private readonly entries = new WeakMap<Session, Draft>()

  constructor(private readonly ctx: Context, private readonly service: CodeReviewService, maxBodyChars: number) {
    ctx.on('session/event', (session, event) => {
      const draft = this.entries.get(session)
      if (draft !== undefined) observe(draft, event, maxBodyChars)
    })
    ctx.on('session/disposed', (session) => { this.entries.delete(session) })
  }

  /**
   * Capture only the prompt about to be admitted into an idle live Session.
   * @param actor - verified member.
   * @param key - authorized review.
   * @param head - commit read by the Host.
   * @param sessionId - Host-created Session id.
   * @param requestId - prompt id of the review turn.
   */
  begin(actor: ReviewActor, key: ReviewKey, head: string, sessionId: SessionId, requestId: SessionRequestId): void {
    const agent = this.ctx.get('agents')?.get(sessionId)
    const session = agent?.session
    if (agent === undefined || session === undefined || agent.status === 'running'
      || this.entries.get(session)?.state === 'running' || !head) throw unavailable()
    this.authorize(actor, key, sessionId)
    this.entries.set(session, {
      actor, key: { ...key }, head, requestId, claimed: false, read: false, calls: new Set(), state: 'running', body: '',
    })
  }

  private authorize(actor: ReviewActor, key: ReviewKey, sessionId: string): void {
    const root = this.ctx.get('spaceRoot')
    if (actor.kind !== 'human' || root?.spaceOfSession(sessionId) !== actor.spaceId || root.starterOfSession(sessionId) !== actor.id
      || !this.ctx.spaceRegistry.listMembers(actor.spaceId).some(member =>
        member.principalId === actor.id && member.status === 'active' && member.role !== 'guest')) throw unavailable()
    const scoped = { ...actor, sessionId }
    const source = this.service.source(scoped, key.provider)
    if (source.parts !== undefined && !source.parts.includes(key.repository)) throw unavailable()
    if (key.provider !== LOCAL) {
      const connection = this.ctx.get('integrations')?.connections(scoped, sessionId).find(item => item.id === key.provider)
      if (connection?.status !== 'ready' || connection.spaceId !== actor.spaceId) throw unavailable()
    }
  }

  /**
   * Check live visibility on each poll. Only an answer ready for disclosure needs another server read.
   * @param actor - verified member.
   * @param request - review and Host-issued Session id.
   * @param signal - cancels the read.
   * @returns status, with assistant text only on a completed, authorized first turn.
   */
  async read(
    actor: ReviewActor, request: { readonly key: ReviewKey; readonly sessionId: string }, signal: AbortSignal,
  ): Promise<ReviewDraftResult> {
    signal.throwIfAborted()
    const { key, sessionId } = request
    const id = brandString<SessionId>(sessionId)
    const session = this.ctx.get('agents')?.get(id)?.session
    const draft = session === undefined ? undefined : this.entries.get(session)
    if (draft === undefined || session === undefined || actor.id !== draft.actor.id || actor.spaceId !== draft.actor.spaceId
      || !sameKey(key, draft.key)) throw unavailable()
    this.authorize(actor, key, sessionId)
    const state = draft.state
    const head = draft.head
    if (state === 'ready') {
      const detail = await this.service.detail(actor, key, signal)
      if (detail.item.head !== head) throw headMoved()
    }
    const account = (this.ctx as Context & { get(key: 'orsusAccount'): AccountScope | undefined }).get('orsusAccount')
    if (account !== undefined && !(await account.sessionVisibleIds([id])).has(id)) throw unavailable()
    signal.throwIfAborted()
    if (this.ctx.get('agents')?.get(id)?.session !== session || this.entries.get(session) !== draft) throw unavailable()
    this.authorize(actor, key, sessionId)
    return { sessionId, head, state, ...state === 'ready' ? { body: draft.body } : {} }
  }
}
