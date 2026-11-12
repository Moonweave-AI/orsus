/**
 * Host controller of the Home page: assembles one member's tasks, inbox items, and resident status from live Host
 * services under the `home` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/home/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type { HumanInboxItem, InboxItemState, MemberRef } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  HomeAwaitingItem,
  HomeAwaitingKind,
  HomeBrief,
  HomeDueTask,
  HomeResident,
  HomeResidentState,
  HomeView,
  ResidentWarning,
} from './types.ts'

const MS_PER_HOUR = 3_600_000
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
  /** Most duty ledger records read per resident for today's activations and cost. */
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
   * @param config - validated Home tunables.
   */
  constructor(ctx: Context, private readonly config: HomeControllerConfig) {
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
    const awaiting = this.scan(member, ['open'], isAwaiting, false)
    const brief = this.latestBrief(member)
    const residents = await this.residentRows(member, dayStart)
    signal.throwIfAborted()
    const view = {
      generatedAt: now.getTime(),
      dueTasks: this.dueTasks(member, now.getTime()),
      awaiting: awaiting.slice(0, this.config.home.awaitingLimit).map(item => this.awaitingView(item)),
      awaitingTotal: awaiting.length,
      residents,
    }
    return brief === undefined ? view : { ...view, brief }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return member
  }

  private dueTasks(member: VerifiedSpaceMember, nowMs: number): HomeDueTask[] {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const horizon = nowMs + this.config.home.dueWindowHours * MS_PER_HOUR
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
      if (Number.isNaN(dueAt) || dueAt > horizon) continue
      due.push({ id: page.id, title: page.title, dueAt, overdue: dueAt < nowMs })
    }
    return due.toSorted((a, b) => a.dueAt - b.dueAt).slice(0, this.config.home.dueTaskLimit)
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

  private async residentRows(member: VerifiedSpaceMember, dayStart: Date): Promise<HomeResident[]> {
    const rows: Promise<HomeResident>[] = []
    for (const resident of this.ctx.residents.list()) {
      if (resident.state === 'archived' || resident.charter.personaPage.spaceId !== member.spaceId) continue
      if (!this.canReadPersona(member, resident)) continue
      rows.push(this.residentRow(resident, resident.state, dayStart))
    }
    return await Promise.all(rows)
  }

  private canReadPersona(member: VerifiedSpaceMember, resident: ResidentView): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, member.principalId, 'read')
      return true
    } catch (denied: unknown) {
      // A denied or missing persona page hides the resident from this viewer, exactly as the profile controller does.
      if (denied instanceof Error && denied.name === 'SpaceStateError') return false
      throw denied
    }
  }

  private async residentRow(resident: ResidentView, state: HomeResidentState, dayStart: Date): Promise<HomeResident> {
    const records = await this.ctx.duties.ledger(resident.id, { since: dayStart, limit: this.config.home.ledgerReadLimit })
    const spentUsd = records.reduce((sum, record) => sum + (record.cost ?? 0), 0)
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
      role: resident.charter.role.title,
      state,
      heartbeat: warning !== undefined ? 'warning' as const : running ? 'running' as const : 'idle' as const,
      activationsToday: records.filter(record => record.decision.decision === 'activated').length,
      budget,
    }
    return {
      ...row,
      ...(warning === undefined ? {} : { warning }),
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    }
  }

  private warning(resident: ResidentView, spentUsd: number, limitUsd: number | undefined): ResidentWarning | undefined {
    if (this.ctx.duties.isPaused(resident.id)) return 'paused'
    if (limitUsd === undefined || limitUsd <= 0) return undefined
    if (spentUsd >= limitUsd) return 'budget-exceeded'
    return spentUsd * 100 >= limitUsd * this.config.home.budgetNearPercent ? 'budget-near' : undefined
  }
}

function unauthenticated(reason: string): RemoteError<'home/unauthenticated'> {
  return new RemoteError('home/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

export default HomeController
