/**
 * Host controller of the Inbox page. It reads `ctx.humanInbox` for the signed-in member and settles decisions
 * through `ctx.humanInbox.decide`, which appends the audit row. This controller does not store an audit of its own.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/controller
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@moonweaveai/dsh-brand'
import { Context } from '@moonweaveai/cordis'
import {
  DECISION_KINDS, INBOX_ITEM_STATES, inboxSnoozedUntil, isInboxDeferred, isPersonalAcknowledgement,
  type HumanInboxItem, type InboxAction, type InboxBasis, type InboxItemId, type InboxItemState, type InboxToolCall, type MemberRef,
} from '@moonweaveai/dsh-experimental-human-inbox/types'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-schedule'
import { pageMutationRevision } from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-user-questions'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { decisionAuthority } from './authority.ts'
import { describeApproval, inboxRisk, riskSource, type InboxRisk } from './risk.ts'
import { INBOX_DECISIONS, isDecisionKind, sectionOf, type InboxDecisionName } from './sections.ts'
import {
  INBOX_ALLOWANCE_SCOPES,
  type InboxActRequest,
  type InboxActionView,
  type InboxAnswerRequest,
  type InboxAllowanceScope,
  type InboxBasisView,
  type InboxDecisionFailure,
  type InboxDecisionReport,
  type InboxDecisionRequest,
  type InboxDecisionView,
  type InboxQuestionView,
  type InboxReadRequest,
  type InboxReviewView,
  type InboxLaterRequest,
  type InboxReopenRequest,
  type InboxReplyRequest,
  type InboxRow,
  type InboxSearchRequest,
  type InboxSearchResult,
  type InboxSnoozeRequest,
  type InboxToolCallView,
  type InboxView,
} from './types.ts'

const PAGE_SIZE = 100
const MAX_IDS = 100
/** Prefix that keeps a Space notice id apart from stored inbox item ids in one list. */
/** Longest search text the Host accepts. */
const MAX_QUERY = 200
const NOTICE_PREFIX = 'space-notice:'
/** Prefix of a task-review row that the Space, not the human inbox, stores. */
const REVIEW_PREFIX = 'space-review:'
/** Stored states that no longer wait for anyone. */
const SETTLED_STATES = INBOX_ITEM_STATES.filter(state => state !== 'open')
/** Shape of a system alert's stored id, `system-alert:<source>:<incidentId>`. */
const SYSTEM_ALERT_ID = /^system-alert:([a-z][a-z0-9-]*):./u

/** Host services the controller reads. Home's plugin inject already provides them. */
export const inject = ['spaceRegistry', 'residents', 'humanInbox', 'verifiedSpaceMember', 'agents'] as const

/** Marks a refusal for lost authority so the batch reports it apart from an absent item. */
class InboxDecisionRoleRequired extends Error {
  override readonly name = 'InboxDecisionRoleRequired'

  constructor(id: InboxItemId) {
    super(`the current member lacks the authority to decide inbox item '${id}'`)
  }
}

/** A task-review decision the Space could not apply, for example because the task left review. */
class InboxReviewUnavailable extends Error {
  override readonly name = 'InboxReviewUnavailable'

  constructor(taskId: string) {
    super(`task '${taskId}' cannot be accepted or sent back now`)
  }
}

/** An alert action that failed after the Host started it. */
class InboxActionFailed extends Error {
  override readonly name = 'InboxActionFailed'
}

/** Tunables the controller reads. Inbox uses Home's inbox scan limit. */
export interface InboxControllerConfig {
  /** Home tunables. Only `inboxScanLimit` is read. */
  readonly home: {
    /** Most inbox items read per scan, newest first. */
    readonly inboxScanLimit: number
    /** Minutes before an open decision expires within which a new request counts as urgent. */
    readonly urgentWithinMinutes: number
    /** Most items Search reads across all states, newest first. */
    readonly inboxSearchLimit: number
  }
}

function failureCode(name: string): InboxDecisionFailure['code'] | undefined {
  switch (name) {
    case 'InboxItemNotFound':
    case 'InboxDecisionForbidden': return 'not-found'
    case 'InboxDecisionRoleRequired': return 'role-required'
    case 'InboxItemNotOpen': return 'not-open'
    case 'InboxReopenInvalid': return 'invalid'
    case 'InboxItemInvalid':
    case 'InboxDecisionInvalid': return 'invalid'
    case 'InboxClosed': return 'closed'
    case 'InboxReviewUnavailable': return 'not-open'
    case 'InboxQuestionClosed': return 'question-closed'
    case 'InboxActionFailed': return 'action-failed'
    default: return undefined
  }
}

/**
 * Remote controller serving the Inbox page. Every call needs a verified Space member Peer. Items are limited to
 * that member. A decision is the human inbox service's `decide`, which writes the audit log.
 */
export class InboxController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - Home tunables. Inbox reads `inboxScanLimit`.
   */
  constructor(ctx: Context, private readonly config: InboxControllerConfig) {
    super(ctx, 'inbox')
  }

  /**
   * List the calling member's inbox, newest first, each item placed in one visible section. Every open decision is
   * returned. `home.inboxScanLimit` bounds the other rows: other open rows take the room left after the decisions,
   * and cleared rows take the room left after those.
   * @param signal - cancels the call when the page unmounts.
   * @returns the viewer, the rows, and whether the limit left rows out.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async list(signal: AbortSignal): Promise<InboxView> {
    signal.throwIfAborted()
    const { member } = this.authorizePeer()
    const limit = this.config.home.inboxScanLimit
    const open = this.readItems(member, ['open'], Number.POSITIVE_INFINITY)
    const settled = this.readItems(member, SETTLED_STATES, limit)
    signal.throwIfAborted()
    const recipients = new Set(this.ctx.spaceRegistry.listMembers(member.spaceId).map(row => row.principalId))
    const generatedAt = Date.now()
    const rows = [
      ...[...open.items, ...settled.items].map(item => this.row(item, member, recipients, generatedAt)),
      ...this.noticeRows(member),
      ...this.reviewRows(member),
    ]
    const { items, dropped } = boundRows(rows, limit)
    return {
      generatedAt,
      viewer: { spaceId: member.spaceId, principalId: member.principalId },
      items,
      truncated: settled.truncated || dropped,
    }
  }

  /**
   * Search every stored item of the member, in any state, up to `home.inboxSearchLimit` items. `list` cuts settled
   * history at `home.inboxScanLimit`; this call reaches the older rows.
   * @param request - the text to find in a title, body or sender name, ignoring case.
   * @param signal - cancels before the scan starts and before the result is built.
   * @returns the matching rows, newest first, and whether the limit left older items unread.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async search(request: InboxSearchRequest, signal: AbortSignal): Promise<InboxSearchResult> {
    signal.throwIfAborted()
    const query = request.query.trim().toLocaleLowerCase()
    if (query === '' || query.length > MAX_QUERY) throw invalidRequest('query')
    const { member } = this.authorizePeer()
    const scanned = this.readItems(member, INBOX_ITEM_STATES, this.config.home.inboxSearchLimit)
    signal.throwIfAborted()
    const recipients = new Set(this.ctx.spaceRegistry.listMembers(member.spaceId).map(row => row.principalId))
    const generatedAt = Date.now()
    const items = scanned.items
      .map(item => this.row(item, member, recipients, generatedAt))
      .filter(row => [row.title, row.body, row.from].some(field => field.toLocaleLowerCase().includes(query)))
    return { items, truncated: scanned.truncated }
  }

  /**
   * Comment mentions and task assignments that exist only as Space notices addressed to the member. A notice the
   * member has read or archived is cleared.
   */
  private noticeRows(member: VerifiedSpaceMember): InboxRow[] {
    return this.ctx.spaceRegistry.listAddressedNotices(member.spaceId, member.principalId).flatMap((notice) => {
      if (notice.kind !== 'mention' && notice.kind !== 'assignment') return []
      const state = notice.archivedAt === null && notice.readAt === null ? 'open' as const : 'done' as const
      return [{
        id: `${NOTICE_PREFIX}${notice.id}`, kind: notice.kind, title: notice.summary, body: notice.pageTitle,
        section: sectionOf({ kind: notice.kind, state, storedSection: notice.kind }), storedSection: notice.kind,
        state, from: '', fromAgent: false, createdAt: Date.parse(notice.createdAt), basis: {},
        read: notice.readAt !== null,
        notice: { spaceId: member.spaceId, pageId: notice.pageId, task: notice.pageKind === 'task' },
      }]
    })
  }

  /**
   * Tasks the member owns that wait for their acceptance. They are rows of the Space, like notices; deciding one runs
   * the Space's own accept or send-back operation.
   */
  private reviewRows(member: VerifiedSpaceMember): InboxRow[] {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    return snapshot.pages.flatMap((page) => {
      const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status !== 'review'
        || meta?.verificationFor != null || meta?.ownerPrincipalId !== member.principalId) return []
      return [{
        id: `${REVIEW_PREFIX}${page.id}`, kind: 'proposal', title: page.title, body: '',
        section: 'important' as const, storedSection: 'important', state: 'open' as const, from: '', fromAgent: false,
        createdAt: Date.parse(page.updatedAt), basis: {}, read: true, authority: { canApprove: true, canReject: true },
        review: { spaceId: member.spaceId, taskId: page.id },
      }]
    })
  }

  /**
   * Notify the verified recipient of new agent requests that require a decision.
   * @param signal - stream lifetime.
   * @returns The latest urgent item id for each burst while subscribed: an agent request of high risk, or one that
   * expires within `home.urgentWithinMinutes`. Other new items and existing Inbox items stay in the list without a toast.
   */
  @Remote({ mode: 'stream' })
  async *watchApprovals(signal: AbortSignal): AsyncIterable<string> {
    signal.throwIfAborted()
    const { member, peer } = this.authorizePeer()
    let pending: InboxItemId | undefined
    let wake: (() => void) | undefined
    const onAbort = (): void => { wake?.() }
    const stop = this.ctx.humanInbox.onChange(({ type, item, added }) => {
      const arrived = type === 'posted' || (type === 'rerouted' && added?.includes(member.principalId) === true)
      if (!arrived || item.from.kind !== 'agent' || item.state !== 'open'
        || !DECISION_KINDS.includes(item.kind) || !item.to.includes(member.principalId)) return
      const expiresSoon = item.expiresAt !== undefined
        && item.expiresAt - Date.now() <= this.config.home.urgentWithinMinutes * 60_000
      if (!expiresSoon && inboxRisk(riskSource(item)) !== 'high') return
      pending = item.id
      wake?.()
    })
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!signal.aborted) {
        if (pending === undefined) {
          await new Promise<void>((resolve) => { wake = resolve })
          wake = undefined
          continue
        }
        const current = this.ctx.verifiedSpaceMember(peer)
        if (current?.spaceId !== member.spaceId || current.principalId !== member.principalId) return
        const id = pending
        pending = undefined
        yield id
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      stop()
    }
  }

  /**
   * Settle each id through `ctx.humanInbox.decide`. A settled id has its audit row written by that service.
   * An id the service refuses is reported and the rest of the batch continues. An unexpected failure stops the batch.
   * @param request - ids, one decision, and an optional note.
   * @param signal - cancels the call before the next id. Ids already settled stay settled.
   * @returns the settled ids and the refusals.
   */
  @Remote
  async decide(request: InboxDecisionRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    const parsed = parseDecision(request)
    if (request.viewer !== undefined) {
      const { member } = this.authorizePeer()
      if (member.spaceId !== request.viewer.spaceId || member.principalId !== request.viewer.principalId) {
        throw new RemoteError('inbox/identity-changed', 'The signed-in member changed. Nothing was decided.', {})
      }
    }
    return this.applyToItems(parsed.ids, signal, async (id, actor, authorize, member) => {
      // A property, so the catch below reads what the authorization callback wrote.
      const refusal = { roleRequired: false }
      const stored = this.ctx.humanInbox.get(id)
      const review = id.startsWith(REVIEW_PREFIX) ? { spaceId: member.spaceId, taskId: id.slice(REVIEW_PREFIX.length) }
        : stored?.review
      if (review !== undefined && parsed.decision !== 'done') {
        await this.settleReview(member, review, parsed.decision, parsed.note, authorize)
      }
      if (id.startsWith(REVIEW_PREFIX)) return undefined
      try {
        return await this.ctx.humanInbox.decide(id, parsed.decision, actor, parsed.note, () => {
          if (!authorize()) return false
          const item = this.ctx.humanInbox.get(id)
          // The service reports missing items and non-recipients itself, so neither reveals an item's kind here.
          if (item === undefined || !item.to.includes(member.principalId)) return true
          const authority = decisionAuthority(this.ctx, item, member)
          refusal.roleRequired = parsed.decision === 'rejected' ? !authority.canReject : !authority.canApprove
          return !refusal.roleRequired
        }, parsed.scope)
      } catch (error: unknown) {
        if (refusal.roleRequired) throw new InboxDecisionRoleRequired(id)
        throw error
      }
    }, parsed.decision === 'done', parsed.decision !== 'done')
  }

  /**
   * Accept or send back the task a review row names, through the Space's own operations: a submitted run is accepted
   * with `acceptRun`, a task without a run moves to done, and a rejection moves it to rework.
   * @throws InboxReviewUnavailable when the task is no longer in review.
   */
  private async settleReview(
    member: VerifiedSpaceMember,
    review: InboxReviewView,
    decision: 'approved' | 'rejected',
    note: string | undefined,
    authorize: () => boolean,
  ): Promise<void> {
    const registry = this.ctx.spaceRegistry
    const guard = (): void => { if (!authorize()) throw new InboxReviewUnavailable(review.taskId) }
    const page = registry.getPage(review.taskId)
    if (page?.spaceId !== member.spaceId || page.status !== 'review') throw new InboxReviewUnavailable(review.taskId)
    const run = decision === 'approved'
      ? registry.snapshot(member.spaceId, member.principalId).runs
        .filter(row => row.taskPageId === review.taskId && row.phase === 'submitted')
        .toSorted((left, right) => right.attempt - left.attempt)[0]
      : undefined
    try {
      if (run !== undefined) {
        await registry.acceptRun(run.id, member.principalId, note ?? 'Accepted from the Inbox', null,
          { expectedRevision: run.revision, authorize: guard })
      } else {
        await registry.transitionTask(review.taskId, decision === 'approved' ? 'done' : 'rework', member.principalId,
          { expectedStateRevision: pageMutationRevision(page), authorize: guard })
      }
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'SpaceStateError') throw new InboxReviewUnavailable(review.taskId)
      throw error
    }
  }

  /**
   * Answer an open question item and hand the answer to the Session that asked.
   * @param request - question item id and one answer per question.
   * @param signal - cancels before the answer is delivered.
   * @returns the id when the answer was delivered, or its refusal.
   */
  @Remote
  async answer(request: InboxAnswerRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds([request.id])
    if (request.answers.length === 0 || request.answers.length > MAX_IDS) throw invalidRequest('answers')
    const answer = { answers: request.answers.map(entry => ({
      id: entry.id, selected: [...entry.selected], ...(entry.custom === undefined ? {} : { custom: entry.custom }),
    })) }
    return this.applyToItems([request.id], signal, (id, actor, authorize) => this.ctx.humanInbox.answerQuestion(
      id, answer, actor,
      (call, delivered) => {
        const agent = this.ctx.agents.get(call.sessionId)
        // The service is optional: without it no Session can wait for an answer, so the question is closed.
        return agent !== undefined && this.ctx.get('userQuestions')?.answer(agent, call.callId, delivered) === true
      },
      authorize,
    ))
  }

  /**
   * Run one action of an alert, such as retrying the failed schedule, and audit it.
   * @param request - alert id and the `index` of a listed action.
   * @param signal - cancels before the action starts.
   * @returns the id when the action was started, or its refusal. `action-failed` means the action ran and failed.
   */
  @Remote
  async act(request: InboxActRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds([request.id])
    if (!Number.isSafeInteger(request.index) || request.index < 0) throw invalidRequest('index')
    return this.applyToItems([request.id], signal, (id, actor, authorize, member) => this.ctx.humanInbox.performAction(
      id, request.index, actor, action => this.perform(action, member), authorize,
    ))
  }

  /**
   * Run one alert action. Only a schedule retry has a Host seam today; anything else is refused. A retry runs only a
   * schedule whose Session the member's Space holds, or an ordinary Session when the member owns the Space.
   */
  private async perform(action: InboxAction, member: VerifiedSpaceMember): Promise<void> {
    const target = action.kind === 'retry' ? action.target : undefined
    if (target?.kind !== 'schedule') throw new InboxActionFailed('this Host cannot run that action')
    const schedule = this.ctx.get('schedule')
    if (schedule === undefined) throw new InboxActionFailed('schedules are not mounted')
    const entry = (await schedule.catalog()).find(candidate => candidate.id === target.scheduleId)
    if (entry === undefined) throw new InboxActionFailed('the schedule no longer exists')
    if (!this.mayRunSchedule(entry.sessionId, member)) throw new InboxActionFailed('the schedule is outside your Space')
    const result = await schedule.runNow({
      id: entry.id, sessionId: entry.sessionId, requestId: randomUUID(),
      ...(entry.manualRun === undefined ? {} : { expectedRunId: entry.manualRun.requestId }),
    })
    if (result.state === 'refused') throw new InboxActionFailed(`the schedule refused the run: ${result.code}`)
  }

  private mayRunSchedule(sessionId: string, member: VerifiedSpaceMember): boolean {
    const registry = this.ctx.spaceRegistry
    const { bindings, managedSessionIds } = registry.sessionCatalog(member.principalId)
    const bound = bindings.find(binding => binding.sessionId === sessionId)
    if (bound !== undefined) return bound.spaceId === member.spaceId
    if (managedSessionIds.includes(sessionId)) return false
    return registry.listMembers(member.spaceId)
      .some(row => row.principalId === member.principalId && row.status === 'active' && row.role === 'owner')
  }

  /**
   * Set the member's read flag on stored items. Space notice and review rows have no stored flag and are refused.
   * @param request - ids and the flag.
   * @param signal - cancels before the next item.
   * @returns the ids changed or their refusals.
   */
  @Remote
  async setRead(request: InboxReadRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds(request.ids)
    return this.applyToItems(request.ids, signal, (id, actor, authorize) =>
      this.ctx.humanInbox.setRead(id, request.read, actor, authorize))
  }

  /**
   * Mark every unread stored item of the member as read.
   * @param signal - cancels before the write.
   * @returns how many items were newly marked.
   */
  @Remote
  async markAllRead(signal: AbortSignal): Promise<{ readonly marked: number }> {
    signal.throwIfAborted()
    const { member } = this.authorizePeer()
    return { marked: await this.ctx.humanInbox.markAllRead(member.principalId) }
  }

  /**
   * Move items into or out of one authenticated member's Later queue.
   * @param request - ids and the intended queue.
   * @param signal - cancel before applying the next mutation.
   * @returns the ids moved or refused.
   */
  @Remote
  async setLater(request: InboxLaterRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds(request.ids)
    return this.applyToItems(request.ids, signal, (id, actor, authorize) =>
      this.ctx.humanInbox.setLater(id, request.later, actor, authorize))
  }

  /**
   * Defer each open item for the authenticated member until a future timestamp.
   * @param request - ids and the requested wake time.
   * @param signal - cancel before applying the next mutation.
   * @returns the ids moved or refused.
   */
  @Remote
  async snooze(request: InboxSnoozeRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds(request.ids)
    if (!Number.isSafeInteger(request.until)) throw invalidRequest('until')
    return this.applyToItems(request.ids, signal, (id, actor, authorize) =>
      this.ctx.humanInbox.snooze(id, request.until, actor, authorize))
  }

  /**
   * Restore one eligible acknowledgement if its audit sequence still matches.
   * @param request - id and observed acknowledgement sequence.
   * @param signal - cancel before admitting the restore.
   * @returns the reopened id or its refusal.
   */
  @Remote
  async reopen(request: InboxReopenRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds([request.id])
    if (!Number.isSafeInteger(request.completion) || request.completion < 1) throw invalidRequest('completion')
    return this.applyToItems([request.id], signal, (id, actor, authorize) =>
      this.ctx.humanInbox.reopen(id, request.completion, actor, authorize))
  }

  /**
   * Reply to the active human author of an item.
   * @param request - original item and reply text.
   * @param signal - cancel before the note is stored.
   * @returns the original item id on success or its refusal.
   */
  @Remote
  async reply(request: InboxReplyRequest, signal: AbortSignal): Promise<InboxDecisionReport> {
    validateIds([request.id])
    const body = request.body.trim()
    if (body === '' || body.length > 4000) throw invalidRequest('body')
    return this.applyToItems([request.id], signal, (id, actor, authorize, member) =>
      this.ctx.humanInbox.reply(id, body, actor, sender => authorize()
        && this.ctx.spaceRegistry.listMembers(member.spaceId).some(row => row.principalId === sender)))
  }

  private async applyToItems(
    ids: readonly string[],
    signal: AbortSignal,
    apply: (
      id: InboxItemId, actor: MemberRef, authorize: () => boolean, member: VerifiedSpaceMember,
    ) => Promise<HumanInboxItem | undefined>,
    resolvesNotices = false,
    acceptsReviewRows = false,
  ): Promise<InboxDecisionReport> {
    signal.throwIfAborted()
    const { member, peer } = this.authorizePeer()
    const authorize = (): boolean => {
      if (signal.aborted) return false
      const current = this.ctx.verifiedSpaceMember(peer)
      return current?.spaceId === member.spaceId && current.principalId === member.principalId
    }
    const actor = { kind: 'human' as const, principal: member.principalId }
    const settled: string[] = []
    const failed: InboxDecisionFailure[] = []
    for (const id of ids) {
      signal.throwIfAborted()
      if (id.startsWith(NOTICE_PREFIX)) {
        const outcome = resolvesNotices
          ? await this.ctx.spaceRegistry.resolveNotice(member.spaceId, id.slice(NOTICE_PREFIX.length), member.principalId, authorize)
          : 'invalid' as const
        if (outcome === 'resolved') settled.push(id)
        else failed.push({ id, code: outcome })
        continue
      }
      if (id.startsWith(REVIEW_PREFIX) && !acceptsReviewRows) {
        failed.push({ id, code: 'invalid' })
        continue
      }
      try {
        await apply(brandString<InboxItemId>(id), actor, authorize, member)
        settled.push(id)
      } catch (error: unknown) {
        const failure = decisionFailure(id, error)
        if (failure === undefined) throw error
        failed.push(failure)
      }
    }
    return { settled, failed }
  }

  private authorizePeer() {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return { member, peer: invocation.peer }
  }

  /** Read the member's newest items in `states`, page by page, up to `limit`. */
  private readItems(
    member: VerifiedSpaceMember,
    states: readonly InboxItemState[],
    limit: number,
  ): { readonly items: HumanInboxItem[]; readonly truncated: boolean } {
    const inbox = this.ctx.humanInbox
    const items: HumanInboxItem[] = []
    for (let offset = 0; offset < limit; offset += PAGE_SIZE) {
      const pageLimit = Math.min(PAGE_SIZE, limit - offset)
      const page = inbox.list(member.principalId, undefined, { offset, limit: pageLimit, states })
      items.push(...page.items)
      if (offset + page.items.length >= page.total) return { items, truncated: false }
    }
    return { items, truncated: true }
  }

  private row(item: HumanInboxItem, viewer: VerifiedSpaceMember, recipients: ReadonlySet<string>, now: number): InboxRow {
    const deferred = isInboxDeferred(item, viewer.principalId, now)
    const snoozedUntil = inboxSnoozedUntil(item, viewer.principalId, now)
    const completion = isPersonalAcknowledgement(item, viewer.principalId, now) ? item.completion : undefined
    const canReply = item.from.kind === 'human' && item.from.principal !== viewer.principalId && recipients.has(item.from.principal)
    const source = riskSource(item)
    const plain = describeApproval(source)
    const alertSource = item.kind === 'alert' ? SYSTEM_ALERT_ID.exec(item.id)?.[1] : undefined
    const open = item.state === 'open'
    const risk = open && isDecisionKind(item.kind) ? higherRisk(inboxRisk(source), item.risk?.level) : undefined
    const question = questionView(item)
    const actions = actionViews(item)
    const decision = this.decisionView(item)
    const row: InboxRow = {
      read: !open || item.readBy?.includes(viewer.principalId) === true,
      ...(item.risk === undefined ? {} : { riskNote: item.risk.note }),
      ...(question === undefined ? {} : { question }),
      ...(item.draft === undefined ? {} : { draft: {
        to: item.draft.to, body: item.draft.body, ...(item.draft.subject === undefined ? {} : { subject: item.draft.subject }),
      } }),
      ...(item.review === undefined ? {} : { review: { spaceId: item.review.spaceId, taskId: item.review.taskId } }),
      ...(actions === undefined ? {} : { actions }),
      ...(item.mirrored === true ? { mirrored: true as const } : {}),
      ...(decision === undefined ? {} : { decision }),
      ...(alertSource === undefined ? {} : { alertSource }),
      id: item.id,
      kind: item.kind,
      title: item.title,
      body: item.body,
      section: sectionOf({ kind: item.kind, state: item.state, storedSection: deferred ? 'later' : item.section }),
      storedSection: item.section,
      ...(deferred ? { deferred: true } : {}),
      ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
      ...(completion === undefined ? {} : { completion }),
      ...(canReply ? { canReply: true } : {}),
      ...(item.state === 'open' && isDecisionKind(item.kind) ? { authority: decisionAuthority(this.ctx, item, viewer) } : {}),
      state: item.state,
      from: this.memberName(item.from),
      fromAgent: item.from.kind === 'agent',
      createdAt: item.createdAt,
      basis: basisView(item.basis),
      ...(item.toolCall === undefined ? {} : { toolCall: this.toolCallView(item.toolCall) }),
      ...(plain === undefined ? {} : { plain }),
      ...(risk === undefined ? {} : { risk }),
    }
    return item.expiresAt === undefined ? row : { ...row, expiresAt: item.expiresAt }
  }

  /** The call with the allowance lifetimes its resident's autonomy lets a human choose; a call of no resident lists every one. */
  private toolCallView(call: InboxToolCall): InboxToolCallView {
    const view = toolCallView(call)
    const resident = this.ctx.get('residentBindings')?.boundResidentId(call.sessionId)
    if (resident === undefined) return view
    const scopes = this.ctx.get('autonomy')?.approvalScopes(resident, call.toolName, parsedArguments(call.arguments))
    return scopes === undefined ? view : { ...view, allowanceScopes: scopes }
  }

  private decisionView(item: HumanInboxItem): InboxDecisionView | undefined {
    const record = item.decision
    if (record === undefined) return undefined
    return {
      by: this.memberName(record.by), at: record.at,
      ...(record.scope === undefined ? {} : { scope: record.scope }),
    }
  }

  private memberName(ref: MemberRef): string {
    try {
      if (ref.kind === 'agent') {
        const name = this.ctx.residents.get(ref.resident)?.name
        return name === undefined || name.trim() === '' ? ref.resident : name
      }
      const name = this.ctx.spaceRegistry.getPrincipal(ref.principal)?.displayName
      return name === undefined || name.trim() === '' ? ref.principal : name
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'SpaceStateError') {
        return ref.kind === 'agent' ? ref.resident : ref.principal
      }
      throw error
    }
  }
}

/**
 * Newest first. Open decisions are always kept. Other open rows fill the remaining room before cleared rows do, so
 * newer history never displaces something that still needs the member.
 */
function boundRows(rows: readonly InboxRow[], limit: number): { readonly items: InboxRow[]; readonly dropped: boolean } {
  const newest = rows.toSorted((left, right) => right.createdAt - left.createdAt)
  const waiting = (row: InboxRow): boolean => row.state === 'open' && (isDecisionKind(row.kind) || row.kind === 'question')
  const decisions = newest.filter(waiting)
  const others = newest.filter(row => row.state === 'open' && !waiting(row))
    .slice(0, Math.max(0, limit - decisions.length))
  const cleared = newest.filter(row => row.state !== 'open')
    .slice(0, Math.max(0, limit - decisions.length - others.length))
  const kept = new Set<InboxRow>([...decisions, ...others, ...cleared])
  return { items: newest.filter(row => kept.has(row)), dropped: kept.size < newest.length }
}

const RISK_ORDER: readonly InboxRisk[] = ['low', 'medium', 'high']

/** The higher of the tool's class and the class the Host derived from the Session's sandbox policy. */
function higherRisk(tool: InboxRisk, sandbox: InboxRisk | undefined): InboxRisk {
  return sandbox !== undefined && RISK_ORDER.indexOf(sandbox) > RISK_ORDER.indexOf(tool) ? sandbox : tool
}

/** The question content of a `question` item; its answer, once given, is listed with the questions. */
function questionView(item: HumanInboxItem): InboxQuestionView | undefined {
  const payload = item.question
  if (payload === undefined) return undefined
  return {
    questions: payload.questions.map(question => ({
      id: question.id, question: question.question,
      ...(question.detail === undefined ? {} : { detail: question.detail }),
      ...(question.header === undefined ? {} : { header: question.header }),
      ...(question.options === undefined ? {} : { options: question.options.map(option => ({
        label: option.label, ...(option.description === undefined ? {} : { description: option.description }),
      })) }),
      ...(question.multiSelect === true ? { multiSelect: true } : {}),
    })),
    ...(payload.answer === undefined ? {} : { answers: payload.answer.answers.map(entry => ({
      id: entry.id, selected: entry.selected, ...(entry.custom === undefined ? {} : { custom: entry.custom }),
    })) }),
  }
}

/** The actions of an open alert that the page can offer: schedule retries `act` can run, and sign-in prompts. */
function actionViews(item: HumanInboxItem): readonly InboxActionView[] | undefined {
  if (item.state !== 'open' || item.actions === undefined) return undefined
  const runnable = item.actions.flatMap((action, index): readonly InboxActionView[] => {
    if (action.kind === 'reauth') return [{ index, kind: 'reauth', provider: action.provider }]
    return action.target.kind === 'schedule' ? [{ index, kind: 'retry' }] : []
  })
  return runnable.length === 0 ? undefined : runnable
}

function basisView(basis: InboxBasis): InboxBasisView {
  const facts = basis.facts === undefined ? undefined : basis.facts.filter(fact => fact !== '')
  return {
    ...(basis.trigger === undefined || basis.trigger === '' ? {} : { trigger: basis.trigger }),
    ...(basis.triage === undefined || basis.triage === '' ? {} : { triage: basis.triage }),
    ...(facts === undefined || facts.length === 0 ? {} : { facts: [...facts] }),
    ...(basis.diff === undefined || basis.diff === '' ? {} : { diff: basis.diff }),
  }
}

function toolCallView(call: InboxToolCall): InboxToolCallView {
  return {
    toolName: call.toolName,
    ...(call.pluginId === undefined ? {} : { pluginId: call.pluginId }),
    ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
  }
}

/** Parse the stored argument text; text that is not JSON classifies like no arguments. */
function parsedArguments(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch (_notJson: unknown) {
    // A truncated or foreign argument text has no fields to classify by, and the Host classifies again when it decides.
    return undefined
  }
}

function parseDecision(request: InboxDecisionRequest): {
  readonly ids: readonly string[]
  readonly decision: InboxDecisionName
  readonly note?: string
  readonly scope?: InboxAllowanceScope
} {
  validateIds(request.ids)
  if (!(INBOX_DECISIONS as readonly string[]).includes(request.decision)) throw invalidRequest('decision')
  const { scope } = request
  if (scope !== undefined && (!INBOX_ALLOWANCE_SCOPES.includes(scope) || request.decision !== 'approved')) throw invalidRequest('scope')
  const note = request.note?.trim()
  return {
    ids: request.ids, decision: request.decision,
    ...(note === undefined || note === '' ? {} : { note }),
    ...(scope === undefined ? {} : { scope }),
  }
}

function validateIds(ids: readonly string[]): void {
  if (ids.length === 0 || ids.length > MAX_IDS) throw invalidRequest('ids')
  const seen = new Set<string>()
  for (const id of ids) {
    if (id.trim() === '' || seen.has(id)) throw invalidRequest('ids')
    seen.add(id)
  }
}

function decisionFailure(id: string, error: unknown): InboxDecisionFailure | undefined {
  if (!(error instanceof Error)) return undefined
  const code = failureCode(error.name)
  return code === undefined ? undefined : { id, code }
}

function unauthenticated(reason: string): RemoteError<'inbox/unauthenticated'> {
  return new RemoteError('inbox/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function invalidRequest(reason: string): RemoteError<'inbox/invalid-request'> {
  return new RemoteError('inbox/invalid-request', `Inbox decision rejected: ${reason}.`, { reason })
}

export default InboxController
