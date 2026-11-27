/**
 * Host controller of the Inbox page. It reads `ctx.humanInbox` for the signed-in member and settles decisions
 * through `ctx.humanInbox.decide`, which appends the audit row. This controller does not store an audit of its own.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/inbox/controller
 */

import { brandString } from '@moonweaveai/dsh-brand'
import { Context } from '@moonweaveai/cordis'
import { DECISION_KINDS, INBOX_ITEM_STATES, inboxSnoozedUntil, isInboxDeferred, isPersonalAcknowledgement, type HumanInboxItem, type InboxBasis, type InboxItemId, type InboxItemState, type InboxToolCall, type MemberRef } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type {} from '@moonweaveai/dsh-experimental-automations'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { INBOX_DECISIONS, isDecisionKind, sectionOf, type InboxDecisionName } from './sections.ts'
import type {
  InboxBasisView,
  InboxDecisionFailure,
  InboxDecisionReport,
  InboxDecisionRequest,
  InboxLaterRequest,
  InboxReopenRequest,
  InboxReplyRequest,
  InboxRow,
  InboxSnoozeRequest,
  InboxToolCallView,
  InboxView,
} from './types.ts'

const PAGE_SIZE = 100
const MAX_IDS = 100
/** Prefix that keeps a Space notice id apart from stored inbox item ids in one list. */
const NOTICE_PREFIX = 'space-notice:'
/** Stored states that no longer wait for anyone. */
const SETTLED_STATES = INBOX_ITEM_STATES.filter(state => state !== 'open')
/** Shape of a system alert's stored id, `system-alert:<source>:<incidentId>`. */
const SYSTEM_ALERT_ID = /^system-alert:([a-z][a-z0-9-]*):./u

/** Host services the controller reads. Home's plugin inject already provides them. */
export const inject = ['spaceRegistry', 'residents', 'humanInbox', 'verifiedSpaceMember'] as const

/** Marks a refusal for lost authority so the batch reports it apart from an absent item. */
class InboxDecisionRoleRequired extends Error {
  override readonly name = 'InboxDecisionRoleRequired'

  constructor(id: InboxItemId) {
    super(`the current member lacks the authority to decide inbox item '${id}'`)
  }
}

/** Tunables the controller reads. Inbox uses Home's inbox scan limit. */
export interface InboxControllerConfig {
  /** Home tunables. Only `inboxScanLimit` is read. */
  readonly home: {
    /** Most inbox items read per scan, newest first. */
    readonly inboxScanLimit: number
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
        notice: { spaceId: member.spaceId, pageId: notice.pageId, task: notice.pageKind === 'task' },
      }]
    })
  }

  /**
   * Notify the verified recipient of new agent requests that require a decision.
   * @param signal - stream lifetime.
   * @returns The latest eligible item id for each burst while subscribed. Existing Inbox items stay in the list.
   */
  @Remote({ mode: 'stream' })
  async *watchApprovals(signal: AbortSignal): AsyncIterable<string> {
    signal.throwIfAborted()
    const { member, peer } = this.authorizePeer()
    let pending: InboxItemId | undefined
    let wake: (() => void) | undefined
    const onAbort = (): void => { wake?.() }
    const stop = this.ctx.humanInbox.onChange(({ type, item }) => {
      if (type !== 'posted' || item.from.kind !== 'agent' || item.state !== 'open'
        || !DECISION_KINDS.includes(item.kind) || !item.to.includes(member.principalId)) return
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
      let roleRequired = false
      try {
        return await this.ctx.humanInbox.decide(id, parsed.decision, actor, parsed.note, () => {
          if (!authorize()) return false
          const item = this.ctx.humanInbox.get(id)
          // The service reports missing items and non-recipients itself, so neither reveals an item's kind here.
          if (item === undefined || !item.to.includes(member.principalId)) return true
          roleRequired = !this.holdsDecisionAuthority(item, member)
          return !roleRequired
        })
      } catch (error: unknown) {
        if (roleRequired) throw new InboxDecisionRoleRequired(id)
        throw error
      }
    }, parsed.decision === 'done')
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
    apply: (id: InboxItemId, actor: MemberRef, authorize: () => boolean, member: VerifiedSpaceMember) => Promise<HumanInboxItem>,
    resolvesNotices = false,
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

  /**
   * Whether the member may decide this item now. Being a recipient records who was asked when the item was posted, so
   * each decision kind also needs the member's current authority. Acknowledgements need none.
   */
  private holdsDecisionAuthority(item: HumanInboxItem, member: VerifiedSpaceMember): boolean {
    if (!DECISION_KINDS.includes(item.kind)) return true
    // An automation asks its own authorizer, who needed write access to the rule's scope page to create the rule.
    if (item.kind === 'approval' && item.from.kind === 'human') {
      const automation = this.ctx.get('automations')?.approvalAuthority(item.id)
      if (automation !== undefined) {
        return automation.authorizer === member.principalId && this.canWritePage(automation.scopePage, member)
      }
    }
    const registry = this.ctx.spaceRegistry
    if (!registry.listMembers(member.spaceId).some(row =>
      row.principalId === member.principalId && row.status === 'active' && row.role === 'owner')) return false
    if (item.from.kind !== 'agent') return true
    // An Agent's request is decided in the Space that holds its persona page.
    return this.ctx.residents.get(item.from.resident)?.charter.personaPage.spaceId === member.spaceId
  }

  private canWritePage(pageId: string, member: VerifiedSpaceMember): boolean {
    const registry = this.ctx.spaceRegistry
    if (registry.getPage(pageId)?.spaceId !== member.spaceId) return false
    try {
      registry.assertPageAction(pageId, member.principalId, 'write')
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'SpaceStateError') return false
      throw error
    }
    return true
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
    const alertSource = item.kind === 'alert' ? SYSTEM_ALERT_ID.exec(item.id)?.[1] : undefined
    const row: InboxRow = {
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
      state: item.state,
      from: this.memberName(item.from),
      fromAgent: item.from.kind === 'agent',
      createdAt: item.createdAt,
      basis: basisView(item.basis),
      ...(item.toolCall === undefined ? {} : { toolCall: toolCallView(item.toolCall) }),
    }
    return item.expiresAt === undefined ? row : { ...row, expiresAt: item.expiresAt }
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
  const decisions = newest.filter(row => row.state === 'open' && isDecisionKind(row.kind))
  const others = newest.filter(row => row.state === 'open' && !isDecisionKind(row.kind))
    .slice(0, Math.max(0, limit - decisions.length))
  const cleared = newest.filter(row => row.state !== 'open')
    .slice(0, Math.max(0, limit - decisions.length - others.length))
  const kept = new Set<InboxRow>([...decisions, ...others, ...cleared])
  return { items: newest.filter(row => kept.has(row)), dropped: kept.size < newest.length }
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

function parseDecision(request: InboxDecisionRequest): {
  readonly ids: readonly string[]
  readonly decision: InboxDecisionName
  readonly note?: string
} {
  validateIds(request.ids)
  if (!(INBOX_DECISIONS as readonly string[]).includes(request.decision)) throw invalidRequest('decision')
  const note = request.note?.trim()
  if (note === undefined || note === '') return { ids: request.ids, decision: request.decision }
  return { ids: request.ids, decision: request.decision, note }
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
