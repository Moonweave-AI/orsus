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
import { SpaceStateError, type SpaceSnapshot } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { PlannerBlockDomain } from '../planner/block-storage.ts'
import { canReadResident, currentResidentRows, type ResidentProjection } from '../current-residents.ts'
import type {
  HomeActivityDay,
  HomeAwaitingItem,
  HomeAwaitingKind,
  HomeBrief,
  HomeCaptureRequest,
  HomeCaptureResult,
  HomeDueTask,
  HomeResident,
  HomeResidentState,
  HomeSetupProgress,
  HomeView,
  ResidentWarning,
} from './types.ts'

const MS_PER_HOUR = 3_600_000
const TREND_DAYS = 7
const AWAITING_KINDS: readonly HomeAwaitingKind[] = ['approval', 'draft', 'requisition', 'proposal']

/** Tunables of the Home page data, set under `home` in the plugin configuration. */
export interface HomeConfig {
  /** Tasks due within this many hours, and overdue tasks, count as due. */
  dueWindowHours: number
  /** Most due tasks returned. */
  dueTaskLimit: number
  /** Most awaiting items returned; `awaitingTotal` still counts all. */
  awaitingLimit: number
  /** Most inbox items read per scan of the viewer's inbox; older items are not considered. */
  inboxScanLimit: number
  /** Most duty ledger records used per resident across the seven-day activity view. */
  ledgerReadLimit: number
  /** Percent of the daily cost limit at which a resident gets the `budget-near` warning. */
  budgetNearPercent: number
}

/** Plugin configuration after defaults are applied. */
export interface HomeControllerConfig {
  /** Home page data tunables. */
  readonly home: HomeConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface HomeControllerConfigInput {
  readonly home?: {
    readonly dueWindowHours?: number | null
    readonly dueTaskLimit?: number | null
    readonly awaitingLimit?: number | null
    readonly inboxScanLimit?: number | null
    readonly ledgerReadLimit?: number | null
    readonly budgetNearPercent?: number | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.object({
  home: z.object({
    dueWindowHours: z.number().step(1).min(1).default(24),
    dueTaskLimit: z.number().step(1).min(1).default(20),
    awaitingLimit: z.number().step(1).min(1).default(10),
    inboxScanLimit: z.number().step(1).min(1).default(500),
    ledgerReadLimit: z.number().step(1).min(1).default(1000),
    budgetNearPercent: z.number().step(1).min(1).max(100).default(90),
  }).default({}),
})

/** Host services the controller reads. */
export const inject = ['spaceRegistry', 'residents', 'humanInbox', 'duties', 'agents', 'verifiedSpaceMember']

const PAGE_SIZE = 100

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
    const awaiting = this.scan(current, ['open'], (item): item is AwaitingInboxItem =>
      isAwaiting(item) && !isInboxDeferred(item, current.principalId, now.getTime()), false)
    const brief = this.latestBrief(current)
    const snapshot = this.ctx.spaceRegistry.snapshot(current.spaceId, current.principalId)
    const viewerName = this.ctx.spaceRegistry.getPrincipal(current.principalId)?.displayName
    const due = this.dueWork(current, snapshot, now, dayStart)
    const view = {
      generatedAt: now.getTime(),
      spaceName: snapshot.space.title,
      ...(viewerName === undefined ? {} : { viewerName }),
      activityTrend: { days: activityDays(since, visible), truncated: visible.some(entry => entry.truncated) },
      dueTasks: due.tasks,
      dueWeek: due.week,
      setup: setupProgress(snapshot, current, residents),
      checklistDismissed: this.config.blocks.table('home_checklists').get(checklistKey(current)) === true,
      awaiting: awaiting.slice(0, this.config.home.awaitingLimit).map(item => this.awaitingView(item)),
      awaitingTotal: awaiting.length,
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
      || request.requestId.trim() === '' || request.requestId.length > 200) {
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
      const result = await this.ctx.spaceRegistry.captureTask({
        spaceId: member.spaceId, actorId: member.principalId, requestId: request.requestId, title, inboxProjectTitle,
      }, authorize)
      return { ...result, spaceId: member.spaceId }
    } catch (error: unknown) {
      if (error instanceof SpaceStateError) throw new RemoteError('home/capture-denied', 'The Space refused this task capture.', { reason: error.code })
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

  private dueWork(member: VerifiedSpaceMember, snapshot: SpaceSnapshot, now: Date, dayStart: Date): {
    readonly tasks: readonly HomeDueTask[]
    readonly week: NonNullable<HomeView['dueWeek']>
  } {
    const nowMs = now.getTime()
    const horizon = nowMs + this.config.home.dueWindowHours * MS_PER_HOUR
    const cursor = new Date(dayStart)
    const weekDayEnds = Array.from({ length: TREND_DAYS + 1 }, () => {
      cursor.setDate(cursor.getDate() + 1)
      return cursor.getTime()
    })
    const weekLimit = cursor.getTime()
    const counts = weekDayEnds.map(() => 0)
    let total = 0
    const due: HomeDueTask[] = []
    for (const page of snapshot.pages) {
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || page.status === 'cancelled') continue
      const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
      if (meta?.verificationFor != null) continue
      const acceptanceReason = page.status !== 'done' ? null
        : meta?.currentAcceptance !== undefined ? meta.currentAcceptance.reason
          : meta?.recheckRequired === true ? 'recheck_required' : meta === undefined ? 'evidence_missing' : null
      const status = acceptanceReason === null ? page.status : 'review'
      if (status === 'done' || status === 'draft') continue
      if (page.assigneeAgentId !== null) continue
      const ownerId = meta?.ownerPrincipalId
      if (ownerId !== member.principalId) continue
      const owner = snapshot.principals.find(person => person.id === ownerId)
      if (owner === undefined || (owner.kind !== 'local-user' && owner.kind !== 'account')) continue
      if (snapshot.runs.some(run => run.taskPageId === page.id)) continue
      const dueAt = Date.parse(page.dueAt ?? '')
      if (Number.isNaN(dueAt)) continue
      if (dueAt < weekLimit) total += 1
      if (dueAt >= dayStart.getTime()) {
        const bin = weekDayEnds.findIndex(end => end > dueAt)
        const count = counts[bin]
        if (count !== undefined) counts[bin] = count + 1
      }
      if (dueAt <= horizon) due.push({ id: page.id, title: page.title, dueAt, overdue: dueAt < nowMs })
    }
    return { tasks: due.toSorted((a, b) => a.dueAt - b.dueAt).slice(0, this.config.home.dueTaskLimit), week: { total, counts } }
  }

  /**
   * Read the viewer's items newest first, page by page, until the list or `inboxScanLimit` ends or, with
   * `stopAfterFirst`, one item passed `keep`.
   */
  private scan<Item extends HumanInboxItem>(
    member: VerifiedSpaceMember,
    states: readonly InboxItemState[] | undefined,
    keep: (item: HumanInboxItem) => item is Item,
    stopAfterFirst: boolean,
  ): Item[] {
    const inbox = this.ctx.humanInbox
    const kept: Item[] = []
    for (let offset = 0; offset < this.config.home.inboxScanLimit; offset += PAGE_SIZE) {
      const limit = Math.min(PAGE_SIZE, this.config.home.inboxScanLimit - offset)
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
    const [item] = this.scan(member, undefined, isBrief, true)
    if (item === undefined) return undefined
    return { id: item.id, title: item.title, body: item.body, createdAt: item.createdAt, unread: item.state === 'open' }
  }

  private awaitingView(item: AwaitingInboxItem): HomeAwaitingItem {
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      from: this.memberName(item.from),
      fromAgent: item.from.kind === 'agent',
      createdAt: item.createdAt,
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
  const billed = visible.filter(entry => entry.charges !== undefined)
  const charges = billed.flatMap(entry => entry.charges ?? [])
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
    task: snapshot.pages.some(page => page.kind === 'task' && page.lifecycle === 'active' && page.status !== 'draft' && !verification.has(page.id)),
  }
}

function unauthenticated(reason: string): RemoteError<'home/unauthenticated'> {
  return new RemoteError('home/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

export default HomeController
