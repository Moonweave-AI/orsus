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
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { pageMutationRevision, SpaceStateError, type SpaceSnapshot } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { decisionAuthority } from '../inbox/authority.ts'
import { describeApproval, inboxRisk, riskSource } from '../inbox/risk.ts'
import type { PlannerBlockDomain } from '../planner/block-storage.ts'
import { canReadResident, currentResidentRows, type ResidentProjection } from '../current-residents.ts'
import type {
  HomeActivityDay,
  HomeAwaitingItem,
  HomeAttentionTask,
  HomeAwaitingKind,
  HomeBrief,
  HomeCaptureChoices,
  HomeCaptureRequest,
  HomeCaptureResult,
  HomeDue,
  HomeDueCandidate,
  HomeResident,
  HomeResidentState,
  HomeUndoCaptureRequest,
  HomeUndoCaptureResult,
  HomeSetupProgress,
  HomeView,
  ResidentWarning,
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
    const roleTitles = new Map(this.ctx.residents.list().map(resident => [String(resident.id), resident.charter.role?.title]))
    const view = {
      generatedAt: now.getTime(),
      visitKey: checklistKey(current),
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
      awaitingToday: awaiting.filter(item => item.createdAt >= dayStart.getTime() && item.createdAt <= now.getTime()).length,
      residents,
    }
    return brief === undefined ? view : { ...view, brief }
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
      const candidates = tasks.map(({ id, title, due, mine }) => ({ id, title, due, mine }))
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
      candidates.push({ id: page.id, title: page.title, due: page.dueAt, mine })
    }
    return { candidates, limit: dueTaskLimit }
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

/** Tasks the viewer owns that wait for the viewer: a result to accept, a run waiting for input, or a failed run. */
function attentionTasks(snapshot: SpaceSnapshot, member: VerifiedSpaceMember): HomeAttentionTask[] {
  const found: HomeAttentionTask[] = []
  for (const page of snapshot.pages) {
    if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null) continue
    const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
    if (meta?.verificationFor != null || meta?.ownerPrincipalId !== member.principalId) continue
    const reason = page.status === 'review' ? 'review' as const
      : page.status === 'waiting' ? 'blocked' as const
        : page.status === 'failed' ? 'failed' as const : undefined
    if (reason !== undefined) found.push({ id: page.id, title: page.title, reason })
  }
  return found.toSorted((left, right) => Date.parse(pageUpdatedAt(snapshot, right.id)) - Date.parse(pageUpdatedAt(snapshot, left.id)))
}

function pageUpdatedAt(snapshot: SpaceSnapshot, id: string): string {
  return snapshot.pages.find(page => page.id === id)?.updatedAt ?? ''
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
