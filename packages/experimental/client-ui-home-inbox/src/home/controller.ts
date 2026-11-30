/**
 * Host controller of the Home page: assembles one member's tasks, inbox items, and resident status from live Host
 * services under the `home` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/home/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type { BudgetEntry } from '@moonweaveai/dsh-experimental-budget/types'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type { DutyLedgerRecord } from '@moonweaveai/dsh-experimental-duty/types'
import { isInboxDeferred, type HumanInboxItem, type InboxItemState, type MemberRef } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { MemberPreferences } from '@moonweaveai/dsh-member-preferences'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { pageMutationRevision, SpaceStateError, type SpaceSnapshot } from '@moonweaveai/dsh-space'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { decisionAuthority } from '../inbox/authority.ts'
import { describeApproval, inboxRisk, riskSource } from '../inbox/risk.ts'
import type { PlannerBlockDomain } from '../planner/block-storage.ts'
import { canReadResident, currentResidentRows, type ResidentProjection } from '../current-residents.ts'
import {
  HOME_SECTIONS,
  type HomeActivityDay,
  type HomeAway,
  type HomeAwayRun,
  type HomeDuplicateRequest,
  type HomeDuplicateResult,
  type HomeSectionId,
  type HomeSectionLayout,
  type HomeSectionsRequest,
  type HomeTaskUpdateRequest,
  type HomeTaskUpdateResult,
  type HomeVisitResult,
  type HomeAwaitingItem,
  type HomeAttentionTask,
  type HomeAwaitingKind,
  type HomeBrief,
  type HomeCaptureChoices,
  type HomeCaptureRequest,
  type HomeCaptureResult,
  type HomeDue,
  type HomeDueCandidate,
  type HomeResident,
  type HomeResidentState,
  type HomeUndoCaptureRequest,
  type HomeUndoCaptureResult,
  type HomeSetupProgress,
  type HomeView,
  type ResidentWarning,
} from './types.ts'

const MS_PER_HOUR = 3_600_000
const TREND_DAYS = 7
const HOURS_PER_DAY = 24
const AWAITING_KINDS: readonly HomeAwaitingKind[] = ['approval', 'draft', 'requisition', 'proposal']

/** Tunables of the Home page data, set under `home` in the plugin configuration. */
export interface HomeConfig {
  /** Most due tasks returned. */
  dueTaskLimit: number
  /** Most awaiting items returned; `awaitingTotal` still counts all. */
  awaitingLimit: number
  /**
   * Most inbox items read when looking for the latest brief, and the room Inbox leaves for rows other than open
   * decisions. Open items waiting for the viewer are never cut by it.
   */
  inboxScanLimit: number
  /** Most duty ledger records used per resident across the seven-day activity view. */
  ledgerReadLimit: number
  /** Percent of the daily cost limit at which a resident gets the `budget-near` warning. */
  budgetNearPercent: number
  /** Minutes before an open decision expires within which a new agent request raises a toast. */
  urgentWithinMinutes: number
  /** Most ended runs listed in the "While you were away" summary; the counts still include all of them. */
  awayRunLimit: number
  /** Most inbox items Inbox search reads across all states, newest first. */
  inboxSearchLimit: number
  /** Name of the reserved project that holds a capture made without a project. */
  inboxProjectTitle: string
}

/** Plugin configuration after defaults are applied. */
export interface HomeControllerConfig {
  /** Home page data tunables. */
  readonly home: HomeConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface HomeControllerConfigInput {
  readonly home?: {
    readonly dueTaskLimit?: number | null
    readonly awaitingLimit?: number | null
    readonly inboxScanLimit?: number | null
    readonly ledgerReadLimit?: number | null
    readonly budgetNearPercent?: number | null
    readonly urgentWithinMinutes?: number | null
    readonly awayRunLimit?: number | null
    readonly inboxSearchLimit?: number | null
    readonly inboxProjectTitle?: string | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.object({
  home: z.object({
    dueTaskLimit: z.number().step(1).min(1).default(20),
    awaitingLimit: z.number().step(1).min(1).default(10),
    inboxScanLimit: z.number().step(1).min(1).default(500),
    ledgerReadLimit: z.number().step(1).min(1).default(1000),
    budgetNearPercent: z.number().step(1).min(1).max(100).default(90),
    urgentWithinMinutes: z.number().step(1).min(1).default(60),
    awayRunLimit: z.number().step(1).min(1).default(5),
    inboxSearchLimit: z.number().step(1).min(1).default(5000),
    inboxProjectTitle: z.string().min(1).max(300).default('Inbox'),
  }).default({}),
})

/** Host services the controller reads. */
export const inject = ['spaceRegistry', 'residents', 'humanInbox', 'duties', 'agents', 'verifiedSpaceMember']

const PAGE_SIZE = 100

/** The part of the goals package's `ctx.workMetrics` that Home reads. The service is optional: Home runs without Goals. */
interface SharedWorkMetrics {
  /** Open dated tasks the member may read, with the viewer's ownership flag. */
  dueTasks(
    member: VerifiedSpaceMember,
  ): readonly { readonly id: string; readonly title: string; readonly due: string; readonly mine: boolean }[]
}

type AwaitingInboxItem = HumanInboxItem & { readonly kind: HomeAwaitingKind }
type BriefInboxItem = HumanInboxItem & { readonly kind: 'brief' }
interface ResidentActivity {
  readonly residentRow: HomeResident
  readonly records: readonly DutyLedgerRecord[]
  readonly charges: readonly BudgetEntry[] | undefined
  readonly truncated: boolean
}

/** Whether the item is one of the kinds a human settles with approve or reject. */
function isAwaiting(item: HumanInboxItem): item is AwaitingInboxItem {
  return (AWAITING_KINDS as readonly string[]).includes(item.kind)
}

function isBrief(item: HumanInboxItem): item is BriefInboxItem {
  return item.kind === 'brief'
}

/**
 * Remote controller serving the Home page. Every call needs a verified Space member Peer; all data is filtered to
 * what that member may see.
 */
export class HomeController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - Home tunables and member-scoped checklist storage.
   */
  constructor(ctx: Context, private readonly config: HomeControllerConfig & { readonly blocks: PlannerBlockDomain }) {
    super(ctx, 'home')
  }

  /**
   * Assemble the Home page for the calling member.
   * @param signal - cancels the call when the page unmounts.
   * @returns due tasks, awaiting decisions, the newest brief, and resident status with daily budget.
   */
  @Remote
  async getToday(signal: AbortSignal): Promise<HomeView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const now = new Date()
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    const since = new Date(dayStart)
    since.setDate(since.getDate() - (TREND_DAYS - 1))
    const projected = await this.residentRows(member, since, now, dayStart)
    signal.throwIfAborted()
    const current = this.authenticate()
    const visible = currentResidentRows(this.ctx.spaceRegistry, current, this.ctx.residents.list(), projected)
    const residents = visible.map(entry => entry.residentRow)
    // Open items are read to the end: a recency cut here would hide a decision that is still waiting.
    const awaiting = this.scan(current, ['open'], Number.POSITIVE_INFINITY, (item): item is AwaitingInboxItem =>
      isAwaiting(item) && !isInboxDeferred(item, current.principalId, now.getTime()), false)
    const brief = this.latestBrief(current)
    const snapshot = this.ctx.spaceRegistry.snapshot(current.spaceId, current.principalId)
    const viewerName = this.ctx.spaceRegistry.getPrincipal(current.principalId)?.displayName
    const due = this.dueWork(current, snapshot, now)
    const attention = attentionTasks(snapshot, current)
    const preferences = this.ctx.get('memberPreferences')?.get(current.principalId).home
    const lastVisitAt = preferences?.lastVisitAt
    const roleTitles = new Map(this.ctx.residents.list().map(resident => [String(resident.id), resident.charter.role?.title]))
    const view = {
      generatedAt: now.getTime(),
      spaceName: snapshot.space.title,
      ...(viewerName === undefined ? {} : { viewerName }),
      activityTrend: { days: activityDays(since, visible), truncated: visible.some(entry => entry.truncated) },
      due,
      setup: setupProgress(snapshot, current, residents),
      checklistDismissed: this.config.blocks.table('home_checklists').get(checklistKey(current)) === true,
      awaiting: awaiting.slice(0, this.config.home.awaitingLimit).map(item => this.awaitingView(item, current)),
      awaitingTotal: awaiting.length,
      attention: attention.slice(0, this.config.home.awaitingLimit),
      attentionTotal: attention.length,
      captureChoices: captureChoices(snapshot, current, roleTitles),
      sections: sectionLayout(preferences, this.ctx.get('memberPreferences') !== undefined),
      awaitingToday: awaiting.filter(item => item.createdAt >= dayStart.getTime() && item.createdAt <= now.getTime()).length,
      residents,
    }
    const away = lastVisitAt === undefined ? undefined : awayRuns(snapshot, lastVisitAt, this.config.home.awayRunLimit)
    return {
      ...view,
      ...(brief === undefined ? {} : { brief }),
      ...(lastVisitAt === undefined ? {} : { lastVisitAt }),
      ...(away === undefined ? {} : { away }),
    }
  }

  /**
   * File a task in the authenticated member's Space and return its page identity.
   * @param request - task title, stable request ID and localized project name for first capture.
   * @param signal - cancellation checked before publication.
   * @returns the stored task, project and Space IDs.
   */
  @Remote
  async capture(request: HomeCaptureRequest, signal: AbortSignal): Promise<HomeCaptureResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const title = request.title.trim()
    const inboxProjectTitle = request.inboxProjectTitle.trim()
    if (title === '' || title.length > 300 || inboxProjectTitle === '' || inboxProjectTitle.length > 300
      || request.requestId.trim() === '' || request.requestId.length > 200
      || (request.due !== undefined && !isCanonicalInstant(request.due))) {
      throw new RemoteError('gateway/bad-request', 'A task capture requires a title, project name, and request ID.', {})
    }
    const authorize = (): void => {
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
        throw unauthenticated('authenticated Space member peer changed')
      }
    }
    try {
      const result = request.projectId === undefined && request.assignee === undefined && request.due === undefined
        ? await this.ctx.spaceRegistry.captureTask({
          spaceId: member.spaceId, actorId: member.principalId, requestId: request.requestId, title, inboxProjectTitle,
        }, authorize)
        : await this.captureAssigned(member, { ...request, title, inboxProjectTitle }, authorize)
      const page = this.ctx.spaceRegistry.getPage(result.id)
      return { ...result, spaceId: member.spaceId, ...(page === undefined ? {} : { revision: pageMutationRevision(page) }) }
    } catch (error: unknown) {
      if (error instanceof SpaceStateError) throw new RemoteError('home/capture-denied', 'The Space refused this task capture.', { reason: error.code })
      throw error
    }
  }

  /**
   * File a task in a chosen project and, optionally, for a chosen owner. A request without a project files it in the
   * reserved Inbox project. Every check the Space registry makes for page creation applies to the actor.
   */
  private async captureAssigned(
    member: VerifiedSpaceMember,
    request: HomeCaptureRequest,
    authorize: () => void,
  ): Promise<{ readonly id: string; readonly projectId: string }> {
    const { title, assignee, projectId, due } = request
    const ownerPersonId = assignee === undefined ? member.principalId : assignee.kind === 'person' ? assignee.id : undefined
    const agreement = assignee === undefined && due === undefined ? undefined : {
      requestId: `home-capture:${request.requestId}`, objective: title, acceptanceCriteria: '',
      ...(ownerPersonId === undefined ? {} : { ownerPersonId }),
      ...(due === undefined ? {} : { dueAt: due }),
    }
    const base = {
      spaceId: member.spaceId, actorId: member.principalId, requestId: request.requestId,
      title, inboxProjectTitle: request.inboxProjectTitle,
      ...(agreement === undefined ? {} : { taskAgreement: agreement }),
      ...(assignee?.kind === 'agent' ? { assigneeAgentId: assignee.id } : {}),
    }
    if (projectId === undefined) {
      const { page, projectId: filed } = await this.ctx.spaceRegistry.createInboxTask(base, authorize)
      return { id: page.id, projectId: filed }
    }
    const { page } = await this.ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, actorId: member.principalId, requestId: `home-capture:${request.requestId}`, title,
      kind: 'task', bodyKind: 'prose', mediaType: agreement === undefined ? 'text/markdown' : 'text/plain',
      initialTaskProjectId: projectId,
      ...(assignee?.kind === 'agent' ? { assigneeAgentId: assignee.id } : {}),
      ...(agreement === undefined
        ? { status: 'queued' as const, plannedTask: { objective: title, acceptanceCriteria: '' } }
        : { taskAgreement: agreement }),
    }, authorize)
    return { id: page.id, projectId }
  }

  /**
   * Move a task the member just captured to the trash, unless it was edited since.
   * @param request - task id and the revision `capture` returned.
   * @param signal - cancellation checked before the write.
   * @returns `undone`, or `changed` when the page revision no longer matches.
   */
  @Remote
  async undoCapture(request: HomeUndoCaptureRequest, signal: AbortSignal): Promise<HomeUndoCaptureResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const authorize = (): void => {
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
        throw unauthenticated('authenticated Space member peer changed')
      }
      this.ctx.spaceRegistry.assertPageAction(request.id, member.principalId, 'write')
    }
    const page = this.ctx.spaceRegistry.getPage(request.id)
    if (page?.spaceId !== member.spaceId) throw new RemoteError('gateway/bad-request', 'The task does not exist in this Space.', {})
    try {
      await this.ctx.spaceRegistry.trashPage(request.id, { expectedStateRevision: request.revision, authorize })
      return { outcome: 'undone' }
    } catch (error: unknown) {
      if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') return { outcome: 'changed' }
      if (error instanceof SpaceStateError) {
        throw new RemoteError('home/capture-denied', 'The Space refused to undo this capture.', { reason: error.code })
      }
      throw error
    }
  }

  /**
   * Save or undo checklist dismissal for the current Space member.
   * @param dismissed - whether to hide the checklist.
   * @param signal - cancels the pending operation when the member loses access.
   * @returns the stored preference after the write commits.
   */
  @Remote
  async setChecklistDismissed(dismissed: boolean, signal: AbortSignal): Promise<{ readonly dismissed: boolean }> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const key = checklistKey(member)
    return await this.config.blocks.transaction((transaction) => {
      signal.throwIfAborted()
      if (checklistKey(this.authenticate()) !== key) throw unauthenticated('authenticated Space member peer changed')
      const table = transaction.table('home_checklists')
      if (dismissed) {
        if (table.get(key) === undefined) table.put(key, true)
      } else table.delete(key)
      return { dismissed }
    })
  }

  /**
   * Change one task of the member's Space from a Home row menu. Every change runs the Space registry operation that
   * the Projects pages use, so its write access, assignee and state checks apply to the viewer.
   * @param request - task id and the change.
   * @param signal - cancellation checked before and inside the write.
   * @returns `updated`, or `changed` when the task was edited between the page read and the write.
   */
  @Remote
  async updateTask(request: HomeTaskUpdateRequest, signal: AbortSignal): Promise<HomeTaskUpdateResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const { change } = request
    const registry = this.ctx.spaceRegistry
    const authorize = (): void => {
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
        throw unauthenticated('authenticated Space member peer changed')
      }
      registry.assertPageAction(request.id, member.principalId, change.kind === 'restore' ? 'read' : 'write')
    }
    const page = registry.getPage(request.id)
    if (page?.spaceId !== member.spaceId || page.kind !== 'task') {
      throw new RemoteError('gateway/bad-request', 'The task does not exist in this Space.', {})
    }
    if (change.kind === 'due' && change.due !== null && !isCanonicalInstant(change.due)) {
      throw new RemoteError('gateway/bad-request', 'A due date must be an ISO-8601 instant.', {})
    }
    const preconditions = { expectedStateRevision: pageMutationRevision(page), authorize }
    try {
      switch (change.kind) {
        case 'due':
          await registry.updatePage(request.id, { dueAt: change.due }, undefined, undefined, preconditions)
          break
        case 'assign': {
          const meta = registry.snapshot(member.spaceId, member.principalId).taskMeta.find(row => row.pageId === request.id)
          const previous = meta?.ownerPrincipalId ?? page.assigneeAgentId
          const stored = await registry.assignTask(
            request.id, change.expectedRevision ?? meta?.revision ?? 1, change.assignee?.id ?? null, member.principalId, authorize,
          )
          return {
            outcome: 'updated',
            undo: {
              kind: 'assign', expectedRevision: stored.revision,
              assignee: previous === null ? null : { kind: page.assigneeAgentId === null ? 'person' : 'agent', id: previous },
            },
          }
        }
        case 'advance':
          await registry.advanceHumanTask({
            pageId: request.id, actorId: member.principalId, action: change.action,
            ...(change.note === undefined ? {} : { note: change.note }),
          }, authorize)
          break
        case 'trash':
          await registry.trashPage(request.id, preconditions)
          break
        case 'restore':
          await registry.untrashPage(request.id, { authorize })
          break
        /* v8 ignore next -- The change kind is a closed union at a typed same-process call. */
        default: return assertNever(change)
      }
      return { outcome: 'updated' }
    } catch (error: unknown) {
      if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') return { outcome: 'changed' }
      if (error instanceof SpaceStateError) {
        throw new RemoteError('home/task-denied', 'The Space refused this task change.', { reason: error.code })
      }
      throw error
    }
  }

  /**
   * Find an open task of the member's Space whose title equals the title about to be captured, ignoring case and
   * surrounding white space. Only tasks the member can read are considered.
   * @param request - the title.
   * @param signal - cancels the search.
   * @returns the first match, or none.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async findDuplicate(request: HomeDuplicateRequest, signal: AbortSignal): Promise<HomeDuplicateResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const wanted = request.title.trim().toLowerCase()
    if (wanted === '') return {}
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const verification = new Set(snapshot.taskMeta.filter(task => task.verificationFor != null).map(task => task.pageId))
    const match = snapshot.pages.find(page => page.kind === 'task' && page.lifecycle === 'active'
      && page.status !== 'done' && page.status !== 'cancelled' && !verification.has(page.id)
      && page.title.trim().toLowerCase() === wanted)
    return match === undefined ? {} : { match: { id: match.id, title: match.title } }
  }

  /**
   * Store the member's Home section order and hidden sections in their preferences.
   * @param request - section ids in display order and the hidden ids.
   * @param signal - cancels before the write.
   * @returns the stored layout.
   * @throws RemoteError `home/preferences-unavailable` when this Host stores no member preferences, and
   * `gateway/bad-request` for an unknown, duplicate or missing section id.
   */
  @Remote
  async setSections(request: HomeSectionsRequest, signal: AbortSignal): Promise<HomeSectionsRequest> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const order = [...request.order]
    if (order.length !== HOME_SECTIONS.length || !HOME_SECTIONS.every(id => order.includes(id))
      || request.hidden.some(id => !HOME_SECTIONS.includes(id)) || new Set(request.hidden).size !== request.hidden.length) {
      throw new RemoteError('gateway/bad-request', 'A Home layout lists every section once and hides known sections.', {})
    }
    const preferences = this.preferences()
    // An empty list restores the default, so a layout equal to the default is stored as empty lists.
    const isDefault = order.every((id, index) => id === HOME_SECTIONS[index])
    await preferences.update(member.principalId, {
      home: { sectionOrder: isDefault ? [] : order, hiddenSections: [...request.hidden] },
    })
    signal.throwIfAborted()
    return { order, hidden: [...request.hidden] }
  }

  /**
   * Record that the member is leaving Home. The next visit's "While you were away" summary starts here.
   * @param signal - cancels before the write.
   * @returns the stored visit time.
   */
  @Remote
  async markVisit(signal: AbortSignal): Promise<HomeVisitResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const at = Date.now()
    await this.preferences().update(member.principalId, { home: { lastVisitAt: at } })
    return { at }
  }

  private preferences(): MemberPreferences {
    const preferences = this.ctx.get('memberPreferences')
    if (preferences === undefined) throw new RemoteError('home/preferences-unavailable', 'This Host stores no member preferences.', {})
    return preferences
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return member
  }

  /**
   * Candidate dated tasks. When the shared work metrics service is mounted, its `dueTasks` list, cut by its one
   * `workMetrics.dueWindowHours`, is the only source, so Home and Goals list the same tasks. Otherwise the same rules run
   * here over the Space snapshot, reaching to the end of the viewer's day plus a day for date-only deadlines.
   */
  private dueWork(member: VerifiedSpaceMember, snapshot: SpaceSnapshot, now: Date): HomeDue {
    const { dueTaskLimit } = this.config.home
    const shared = this.ctx.get('workMetrics') as SharedWorkMetrics | undefined
    if (shared !== undefined) {
      const tasks = shared.dueTasks(member)
      const candidates = tasks.map(({ id, title, due, mine }) => this.withActions(member, { id, title, due, mine }))
      return { candidates, limit: dueTaskLimit }
    }
    const endOfDay = new Date(now)
    endOfDay.setHours(24, 0, 0, 0)
    const horizon = endOfDay.getTime() + HOURS_PER_DAY * MS_PER_HOUR
    const candidates: HomeDueCandidate[] = []
    for (const page of snapshot.pages) {
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || page.status === 'cancelled') continue
      const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
      if (meta?.verificationFor != null) continue
      const acceptanceReason = page.status !== 'done' ? null
        : meta?.currentAcceptance !== undefined ? meta.currentAcceptance.reason
          : meta?.recheckRequired === true ? 'recheck_required' : meta === undefined ? 'evidence_missing' : null
      const status = acceptanceReason === null ? page.status : 'review'
      if (status === 'done') continue
      if (page.dueAt === null || !(Date.parse(page.dueAt) <= horizon)) continue
      const owner = snapshot.principals.find(person => person.id === meta?.ownerPrincipalId)
      const mine = page.assigneeAgentId === null && owner?.id === member.principalId
        && (owner.kind === 'local-user' || owner.kind === 'account') && !snapshot.runs.some(run => run.taskPageId === page.id)
      candidates.push(this.withActions(member, { id: page.id, title: page.title, due: page.dueAt, mine }))
    }
    return { candidates, limit: dueTaskLimit }
  }

  /** Attach the manual steps the Space offers the viewer on a task of their own. */
  private withActions(member: VerifiedSpaceMember, candidate: HomeDueCandidate): HomeDueCandidate {
    if (!candidate.mine) return candidate
    const actions = this.ctx.spaceRegistry.humanTaskActions(candidate.id, member.principalId)
    return actions.length === 0 ? candidate : { ...candidate, actions }
  }

  /**
   * Read the viewer's items newest first, page by page, until the list or `scanLimit` ends or, with
   * `stopAfterFirst`, one item passed `keep`.
   */
  private scan<Item extends HumanInboxItem>(
    member: VerifiedSpaceMember,
    states: readonly InboxItemState[] | undefined,
    scanLimit: number,
    keep: (item: HumanInboxItem) => item is Item,
    stopAfterFirst: boolean,
  ): Item[] {
    const inbox = this.ctx.humanInbox
    const kept: Item[] = []
    for (let offset = 0; offset < scanLimit; offset += PAGE_SIZE) {
      const limit = Math.min(PAGE_SIZE, scanLimit - offset)
      const page = inbox.list(member.principalId, undefined, { offset, limit, states })
      for (const item of page.items) {
        if (!keep(item)) continue
        kept.push(item)
        if (stopAfterFirst) return kept
      }
      if (offset + page.items.length >= page.total) break
    }
    return kept
  }

  private latestBrief(member: VerifiedSpaceMember): HomeBrief | undefined {
    const [item] = this.scan(member, undefined, this.config.home.inboxScanLimit, isBrief, true)
    if (item === undefined) return undefined
    return { id: item.id, title: item.title, body: item.body, createdAt: item.createdAt, unread: item.state === 'open' }
  }

  private awaitingView(item: AwaitingInboxItem, viewer: VerifiedSpaceMember): HomeAwaitingItem {
    const plain = describeApproval(riskSource(item))
    return {
      authority: decisionAuthority(this.ctx, item, viewer),
      id: item.id,
      kind: item.kind,
      title: item.title,
      from: this.memberName(item.from),
      fromAgent: item.from.kind === 'agent',
      createdAt: item.createdAt,
      ...(plain === undefined ? {} : { plain }),
      ...(item.toolCall === undefined && plain === undefined ? {} : { runsToolCall: true as const }),
      risk: inboxRisk(riskSource(item)),
    }
  }

  private memberName(ref: MemberRef): string {
    if (ref.kind === 'agent') return this.ctx.residents.get(ref.resident)?.name ?? ref.resident
    return this.ctx.spaceRegistry.getPrincipal(ref.principal)?.displayName ?? ref.principal
  }

  private async residentRows(
    member: VerifiedSpaceMember, since: Date, until: Date, dayStart: Date,
  ): Promise<ResidentProjection<ResidentActivity>[]> {
    const rows: Promise<ResidentProjection<ResidentActivity>>[] = []
    for (const resident of this.ctx.residents.list()) {
      if (!canReadResident(this.ctx.spaceRegistry, member, resident)) continue
      rows.push(this.residentRow(resident, resident.state, since, until, dayStart).then(row => ({ resident, row })))
    }
    return await Promise.all(rows)
  }

  private async residentRow(
    resident: ResidentView, state: HomeResidentState, since: Date, until: Date, dayStart: Date,
  ): Promise<ResidentActivity> {
    const limit = this.config.home.ledgerReadLimit
    const listed = await this.ctx.duties.ledger(resident.id, { since, until, limit: limit + 1, directMessages: true })
    const records = listed.slice(0, limit)
    const today = records.filter(record => record.occurredAt >= dayStart.getTime())
    const budgetService = this.ctx.get('budget')
    const account = budgetService?.accountFor({ kind: 'resident', ref: resident.id })
    const charges = account === undefined ? undefined : budgetService?.entries(account.id)
      .filter(entry => entry.reason === 'model-usage' && entry.at >= since.getTime() && entry.at <= until.getTime())
    const spentUsd = charges === undefined
      ? today.reduce((sum, record) => sum + (record.cost ?? 0), 0)
      : charges.reduce((sum, charge) => sum + (charge.at >= dayStart.getTime() ? charge.costMicros : 0), 0) / 1_000_000
    const { dailyCostLimitUsd, dailyTokenLimit } = resident.charter.budget
    const threads = this.ctx.residents.threads(resident.id)
    const running = threads.some(thread => this.ctx.agents.get(thread.sessionId)?.status === 'running')
    const warning = this.warning(resident, spentUsd, dailyCostLimitUsd)
    const lastActivityAt = threads.reduce<number | undefined>(
      (latest, thread) => latest === undefined || thread.lastActivityAt > latest ? thread.lastActivityAt : latest,
      undefined,
    )
    const budget = {
      ...(dailyCostLimitUsd === undefined ? {} : { limitUsd: dailyCostLimitUsd }),
      ...(dailyTokenLimit === undefined ? {} : { limitTokens: dailyTokenLimit }),
      spentUsd,
    }
    const row = {
      id: resident.id,
      name: resident.name,
      role: resident.charter.role?.title ?? '',
      state,
      heartbeat: warning !== undefined ? 'warning' as const : running ? 'running' as const : 'idle' as const,
      activationsToday: today.filter(record => record.decision.decision === 'activated').length,
      budget,
    }
    return {
      residentRow: {
        ...row,
        ...(warning === undefined ? {} : { warning }),
        ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
      },
      records,
      charges,
      truncated: listed.length > limit,
    }
  }

  private warning(resident: ResidentView, spentUsd: number, limitUsd: number | undefined): ResidentWarning | undefined {
    if (this.ctx.duties.isPaused(resident.id)) return 'paused'
    if (limitUsd === undefined || limitUsd <= 0) return undefined
    if (spentUsd >= limitUsd) return 'budget-exceeded'
    return spentUsd * 100 >= limitUsd * this.config.home.budgetNearPercent ? 'budget-near' : undefined
  }
}

function activityDays(since: Date, visible: readonly ResidentActivity[]): HomeActivityDay[] {
  const records = visible.flatMap(entry => entry.records)
  const billed = visible.flatMap(entry => entry.charges === undefined ? [] : [entry.charges])
  const charges = billed.flat()
  return Array.from({ length: TREND_DAYS }, (_, index) => {
    const start = new Date(since)
    start.setDate(start.getDate() + index)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    let activations = 0
    for (const record of records) {
      if (record.occurredAt < start.getTime() || record.occurredAt >= end.getTime()) continue
      if (record.decision.decision === 'activated') activations++
    }
    const recordedSpendUsd = billed.length === 0 ? undefined : charges.reduce((sum, entry) =>
      sum + (entry.at >= start.getTime() && entry.at < end.getTime() ? entry.costMicros : 0), 0) / 1_000_000
    return { dayStart: start.getTime(), activations, ...(recordedSpendUsd === undefined ? {} : { recordedSpendUsd }) }
  })
}

/** The member's stored Home layout, completed with every section the page has. */
function sectionLayout(
  stored: { readonly sectionOrder: readonly string[]; readonly hiddenSections: readonly string[] } | undefined,
  customizable: boolean,
): HomeSectionLayout {
  const known = (id: string): id is HomeSectionId => (HOME_SECTIONS as readonly string[]).includes(id)
  const ordered = (stored?.sectionOrder ?? []).filter(known)
  const order = [...ordered, ...HOME_SECTIONS.filter(id => !ordered.includes(id))]
  return { order, hidden: (stored?.hiddenSections ?? []).filter(known), customizable }
}

/** Runs of readable tasks that ended after `since`: submitted results and failures. */
function awayRuns(snapshot: SpaceSnapshot, since: number, limit: number): HomeAway {
  const titles = new Map(snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page.title]))
  const ended: HomeAwayRun[] = []
  for (const run of snapshot.runs) {
    const title = titles.get(run.taskPageId)
    const endedAt = run.endedAt === null ? Number.NaN : Date.parse(run.endedAt)
    if (title === undefined || !(endedAt > since) || (run.phase !== 'submitted' && run.phase !== 'failed')) continue
    ended.push({ id: run.id, taskId: run.taskPageId, title, outcome: run.phase === 'failed' ? 'failed' : 'finished', endedAt })
  }
  ended.sort((left, right) => right.endedAt - left.endedAt)
  return {
    since,
    finished: ended.filter(run => run.outcome === 'finished').length,
    failed: ended.filter(run => run.outcome === 'failed').length,
    items: ended.slice(0, limit),
  }
}

/** Tasks the viewer owns that wait for the viewer: a result to accept, a run waiting for input, or a failed run. */
function attentionTasks(snapshot: SpaceSnapshot, member: VerifiedSpaceMember): HomeAttentionTask[] {
  const found: { readonly task: HomeAttentionTask; readonly updatedAt: number }[] = []
  for (const page of snapshot.pages) {
    if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null) continue
    const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
    if (meta?.verificationFor != null || meta?.ownerPrincipalId !== member.principalId) continue
    const reason = page.status === 'review' ? 'review' as const
      : page.status === 'waiting' ? 'blocked' as const
        : page.status === 'failed' ? 'failed' as const : undefined
    if (reason !== undefined) found.push({ task: { id: page.id, title: page.title, reason }, updatedAt: Date.parse(page.updatedAt) })
  }
  return found.toSorted((left, right) => right.updatedAt - left.updatedAt).map(entry => entry.task)
}

/** Active projects, human members and agents that quick capture can name. */
function captureChoices(
  snapshot: SpaceSnapshot, member: VerifiedSpaceMember, roles: ReadonlyMap<string, string | undefined>,
): HomeCaptureChoices {
  const names = new Map(snapshot.principals.map(person => [person.id, person]))
  const people = snapshot.members.flatMap((row) => {
    const person = names.get(row.principalId)
    const human = person?.kind === 'account' || person?.kind === 'local-user'
    return row.status === 'active' && row.role !== 'guest' && human ? [{ id: row.principalId, name: person.displayName }] : []
  })
  const agent = (row: { readonly id: string; readonly name: string }): { id: string; name: string; role?: string } => {
    const role = roles.get(row.id)
    return { id: row.id, name: row.name, ...(role === undefined || role === '' ? {} : { role }) }
  }
  const agents = [
    ...(snapshot.directoryAgents ?? []).filter(row => row.status === 'active').map(agent),
    ...snapshot.agents.filter(row => row.mayOwnTasks && row.status === 'active').map(agent),
  ]
  return {
    projects: snapshot.projects.filter(project => project.status === 'active').map(project => ({ id: project.projectId, title: project.title })),
    people: people.toSorted((left, right) => Number(right.id === member.principalId) - Number(left.id === member.principalId)),
    agents,
  }
}

/** Whether `value` is exactly the text `Date.prototype.toISOString` produces, which the Space registry requires for due dates. */
function isCanonicalInstant(value: string): boolean {
  const epoch = Date.parse(value)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === value
}

function checklistKey(member: VerifiedSpaceMember): string {
  return JSON.stringify([member.spaceId, member.principalId])
}

function setupProgress(snapshot: SpaceSnapshot, member: VerifiedSpaceMember, residents: readonly HomeResident[]): HomeSetupProgress {
  const humans = new Set(snapshot.principals.filter(principal => principal.kind === 'account' || principal.kind === 'local-user').map(principal => principal.id))
  const verification = new Set(snapshot.taskMeta.filter(task => task.verificationFor != null).map(task => task.pageId))
  return {
    invite: snapshot.members.some(other => other.status === 'active' && other.principalId !== member.principalId && humans.has(other.principalId)),
    folder: snapshot.mounts.some(mount => mount.status === 'active'),
    project: snapshot.projects.some(project => project.status === 'active'),
    agent: residents.length > 0,
    task: snapshot.pages.some(page => page.kind === 'task' && page.lifecycle === 'active' && !verification.has(page.id)),
  }
}

function unauthenticated(reason: string): RemoteError<'home/unauthenticated'> {
  return new RemoteError('home/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

export default HomeController
