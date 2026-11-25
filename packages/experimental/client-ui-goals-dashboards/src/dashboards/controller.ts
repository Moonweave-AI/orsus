/**
 * Host controller for dashboard pages under the `dashboardPage` Remote namespace.
 * Card documents stay in ordinary content-page revisions. Every read rechecks the caller's access.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/dashboards/controller
 */

import { Context } from '@moonweaveai/cordis'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type { KeyResultView } from '@moonweaveai/dsh-experimental-objectives'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-signals'
import type {} from '@moonweaveai/dsh-experimental-workforce'
import type {} from '@moonweaveai/dsh-space'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import {
  DASHBOARD_MEDIA_TYPE, DashboardDocumentError, parseDashboardDocument, serializeDashboardDocument,
  type DashboardLimits,
} from './document.ts'
import { summaryFacts } from './summary-facts.ts'
import type { GoalsConfig } from '../goals/controller.ts'
import type { SignalsControllerConfig } from '../signals/controller.ts'
import { mutedRadarSources, radarKey } from '../signals/preferences.ts'
import { SignalVisibility } from '../signals/visibility.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'
import { canInheritSpaceAccess, goalHistoryPoints, objectivePoints, projectCards, taskStatusPoints, type GoalHistory, type ProjectInput, type ProjectObjective, type ProjectStory, type ProjectTask } from './project.ts'
import type { DashboardDocument, DashboardEditRequest, DashboardPageSummary, DashboardPulse, DashboardTrashRequest, DashboardView, RewriteRequest } from './types.ts'

/** Dashboard tunables after validation. */
export interface DashboardsConfig {
  /** Most cards stored in one dashboard. */
  readonly maxCards: number
  /** Longest title, id, author, or source id. */
  readonly maxTitleLength: number
  /** Longest agent-summary body. */
  readonly maxSummaryLength: number
  /** Most source pages on one agent-summary card. */
  readonly maxSources: number
  /** Most readable tasks aggregated into one response. */
  readonly taskSampleLimit: number
  /** Most stories copied into one signal-radar card. */
  readonly storySampleLimit: number
}

/** Loader config. Absent fields use these defaults. */
export const Config = z.object({
  maxCards: z.number().step(1).min(1).max(100).default(24),
  maxTitleLength: z.number().step(1).min(1).max(300).default(80),
  maxSummaryLength: z.number().step(1).min(1).max(20000).default(4000),
  maxSources: z.number().step(1).min(0).max(64).default(16),
  taskSampleLimit: z.number().step(1).min(1).max(2000).default(200),
  storySampleLimit: z.number().step(1).min(1).max(200).default(20),
})

/** Host services this controller reads. It does not replace them. */
export const inject = ['spaceRegistry', 'verifiedSpaceMember', 'objectives', 'signals', 'workforce', 'residents']

const PRINCIPAL_KINDS = new Set(['local-user', 'account', 'agent'])

interface WorkforceCounts {
  readonly counts: readonly { readonly state: string; readonly count: number }[]
  readonly workforceStatus: 'ok' | 'unavailable'
}

interface StoryRows {
  readonly stories: ProjectStory[]
  readonly storiesTruncated: boolean
  readonly storiesStatus: 'ok' | 'unavailable'
}

interface PageAccess {
  readonly access: 'visible' | 'denied' | 'missing'
  readonly title?: string
}

interface ObjectiveBranch {
  readonly objective: { readonly id: string; readonly title: string }
  readonly progress: number
  readonly children: readonly ObjectiveBranch[]
  readonly keyResults?: readonly KeyResultView[]
}

/**
 * Read-only aggregates for dashboard cards, plus writes of the card document itself.
 * A caller who cannot read a page cannot tell it apart from a missing page.
 */
export class DashboardsController extends TypertRemoteService {
  static readonly inject = inject
  private readonly visibility: SignalVisibility

  /**
   * @param ctx - Host context with Space, objectives, signals, workforce, and residents.
   * @param config - validated dashboard limits, objective Space binding, and signal-store Space binding.
   */
  constructor(ctx: Context, private readonly config: DashboardsConfig & GoalsConfig & SignalsControllerConfig & LocalPageScope) {
    super(ctx, 'dashboardPage')
    this.visibility = new SignalVisibility(ctx, config.signals.spaceId)
  }

  /**
   * Aggregate current Space records and a bounded sample of readable rows for each drill-down.
   * @param signal - cancels the scans.
   * @returns four live metrics for this member, with unavailable capabilities represented as null.
   */
  @Remote
  async pulse(signal: AbortSignal): Promise<DashboardPulse> {
    signal.throwIfAborted()
    const member = this.authenticate()
    let completed = 0
    let open = 0
    let total = 0
    const rows = []
    for (const page of this.ctx.spaceRegistry.listPages(member.spaceId)) {
      signal.throwIfAborted()
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || !this.can(page.id, member.principalId, 'read')) continue
      total += 1
      if (page.status === 'done') completed += 1
      else if (page.status !== 'cancelled') open += 1
      if (rows.length < this.config.taskSampleLimit) rows.push({ id: page.id, title: page.title, status: page.status })
    }
    return { tasks: { completed, open, total, rows }, spend: this.budgetPulse(member, signal),
      goals: this.goalPulse(member, signal), signals: this.signalPulse(member, signal) }
  }

  private budgetPulse(member: VerifiedSpaceMember, signal: AbortSignal): DashboardPulse['spend'] {
    const budget = this.ctx.get('budget')
    if (budget === undefined) return null
    const rows = []
    const at = new Date()
    let spentUsd = 0
    let budgetUsd = 0
    let count = 0
    for (const resident of this.ctx.residents.list()) {
      signal.throwIfAborted()
      const page = resident.charter.personaPage
      if (page.spaceId !== member.spaceId || !this.can(page.pageId, member.principalId, 'read')) continue
      const account = budget.accountFor({ kind: 'resident', ref: resident.id })
      if (account === undefined) continue
      const spent = budget.state(account.id, at).monthlySpendMicros / 1_000_000
      const cap = account.monthly / 1_000_000
      spentUsd += spent
      budgetUsd += cap
      count += 1
      if (rows.length < this.config.taskSampleLimit) rows.push({ id: resident.id, title: resident.name, spentUsd: spent, budgetUsd: cap })
    }
    return { count, spentUsd, budgetUsd, rows }
  }

  private goalPulse(member: VerifiedSpaceMember, signal: AbortSignal): DashboardPulse['goals'] {
    if (member.spaceId !== this.config.spaceId) return null
    const rows = []
    const branches = [...this.ctx.objectives.tree()]
    let total = 0
    let sum = 0
    let missingMeasurements = 0
    let signalRisks = 0
    const risks = this.ctx.get('signalRadarPreferences')?.table('risks')
    const flagged = new Set([...(risks?.entries() ?? [])].flatMap(([, row]) => row.spaceId === member.spaceId ? [row.objectiveId] : []))
    while (branches.length > 0) {
      signal.throwIfAborted()
      const node = branches.pop()
      if (node === undefined) break
      const { objective, keyResults, progress } = node
      branches.push(...node.children)
      if (objective.state !== 'active' && objective.state !== 'achieved') continue
      total += 1
      sum += progress
      if (objective.state === 'active') {
        if (keyResults.some(result => result.state !== 'ok')) missingMeasurements += 1
        if (flagged.has(objective.id)) signalRisks += 1
      }
      if (rows.length < this.config.taskSampleLimit) rows.push({ id: objective.id, title: objective.title, progress })
    }
    return { total, progress: total === 0 ? null : sum / total, missingMeasurements, signalRisks, rows }
  }

  private signalPulse(member: VerifiedSpaceMember, signal: AbortSignal): DashboardPulse['signals'] {
    const preferences = this.ctx.get('signalRadarPreferences')
    if (preferences === undefined || this.visibility.denial(member) !== undefined) return null
    const muted = mutedRadarSources(preferences, member.spaceId)
    const dismissals = preferences.table('dismissals')
    const links = preferences.table('links')
    const since = Date.now() - this.config.signals.windowDays * 86_400_000
    const rows = []
    let urgent = 0
    let total = 0
    let converted = 0
    for (const story of this.ctx.signals.stories()) {
      signal.throwIfAborted()
      if (story.lastSeen < since || dismissals.get(radarKey(member.spaceId, member.principalId, story.id))?.ignored === true) continue
      const records = this.visibility.readable(story)
      if (records === undefined || records.length > 0 && records.every(record => muted.has(record.source))) continue
      const task = links.get(radarKey(member.spaceId, story.id))
      const linked = task !== undefined && this.pageAccess(member, task.taskId).access === 'visible'
      if (linked) converted += 1
      else if (story.score.relevance >= 0.75) urgent += 1
      total += 1
      rows.push({ id: story.id, title: story.title, relevance: story.score.relevance })
    }
    rows.sort((left, right) => right.relevance - left.relevance || left.id.localeCompare(right.id))
    return { urgent, total, converted, rows: rows.slice(0, this.config.storySampleLimit) }
  }

  /**
   * List dashboard pages in the caller's Space that the caller can read now.
   * @param signal - cancels the scan.
   * @returns page identity, current head and caller-authorized chart previews.
   */
  @Remote
  async list(signal: AbortSignal): Promise<readonly DashboardPageSummary[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const rows: DashboardPageSummary[] = []
    const previews = new Map<'task-status' | 'objectives' | 'goal-history', readonly number[]>()
    for (const page of this.ctx.spaceRegistry.listPages(member.spaceId)) {
      signal.throwIfAborted()
      if (page.mediaType !== DASHBOARD_MEDIA_TYPE || page.lifecycle !== 'active') continue
      if (!this.can(page.id, member.principalId, 'read')) continue
      const shared = this.isShared(page)
      try {
        const document = this.parseHead(page)
        const pageSummary = summary(page, document)
        let preview: DashboardPageSummary['preview']
        for (const card of document.cards) {
          if (card.kind !== 'line' && card.kind !== 'bar' && card.kind !== 'pie') continue
          let values = previews.get(card.source)
          if (values === undefined) {
            const points = card.source === 'task-status' ? taskStatusPoints(this.tasks(member, signal).tasks)
              : card.source === 'goal-history' ? this.objectives(member, signal, true).goalHistory?.points ?? []
                : objectivePoints(this.objectives(member, signal).objectives)
            values = points.map(point => point.value)
            previews.set(card.source, values)
          }
          if (values.length > 0) {
            preview = { kind: card.kind, values }
            break
          }
        }
        rows.push({ ...pageSummary, shared, ...(preview === undefined ? {} : { preview }) })
      } catch (error) {
        if (!(error instanceof RemoteError) || error.code !== 'dashboard/invalid-document') throw error
        rows.push({ ...summary(page), shared })
      }
    }
    return rows
  }

  /**
   * Read one dashboard and project each card for this caller.
   * @param request - page id.
   * @param signal - cancels the read.
   * @returns the page and its cards.
   */
  @Remote
  async get(request: { readonly pageId: string }, signal: AbortSignal): Promise<DashboardView> {
    signal.throwIfAborted()
    return this.read(this.authenticate(), request.pageId, signal)
  }

  /**
   * Create an empty dashboard page in the caller's Space.
   * @param request - title and optional parent page.
   * @param signal - cancels before the write.
   * @returns the new page summary.
   */
  @Remote
  async create(request: { readonly title: string; readonly parentId?: string | null }, signal: AbortSignal): Promise<DashboardPageSummary> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const title = this.text(request.title)
    const parentId = request.parentId ?? null
    if (parentId !== null) this.text(parentId)
    const text = serializeDashboardDocument({ cards: [] }, this.limits())
    const created = await this.guard(() => this.ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, title, kind: 'content', bodyKind: 'prose', mediaType: DASHBOARD_MEDIA_TYPE,
      text, parentId, actorId: member.principalId, audience: 'private',
    }))
    return { ...summary(created.page), shared: false }
  }

  /**
   * Replace the card document when the caller still sees the current head and can write the page.
   * @param request - page, expected head, and the next document.
   * @param signal - cancels before the write and before the follow-up read.
   * @returns the stored document projected for this caller.
   */
  @Remote
  async save(
    request: { readonly pageId: string; readonly expectedHeadId: string; readonly document: DashboardDocument },
    signal: AbortSignal,
  ): Promise<DashboardView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const page = this.writable(member, request.pageId)
    this.text(request.expectedHeadId)
    const text = this.documentText(request.document)
    await this.write(page.id, request.expectedHeadId, text, member.principalId)
    signal.throwIfAborted()
    return this.read(member, page.id, signal)
  }

  /**
   * Rewrite one agent-summary card with this caller's id and the current time.
   * Other cards stay as stored. The caller must be able to write the page.
   * @param request - page, expected head, card, body, and source page ids.
   * @param signal - cancels before the write and before the follow-up read.
   * @returns the stored document projected for this caller.
   */
  @Remote
  async rewriteSummary(request: RewriteRequest, signal: AbortSignal): Promise<DashboardView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const page = this.writable(member, request.pageId)
    this.text(request.expectedHeadId)
    this.text(request.cardId)
    const document = this.parseHead(page)
    const current = document.cards.find(card => card.id === request.cardId)
    if (current === undefined) throw notFound('card')
    if (current.kind !== 'agent-summary') throw refused('card-kind')
    const next: DashboardDocument = {
      cards: document.cards.map(card => card.id === request.cardId && card.kind === 'agent-summary'
        ? { ...card, body: request.body, sources: request.sources, authorId: member.principalId, generatedAt: new Date().toISOString() }
        : card),
    }
    const text = this.documentText(next)
    await this.write(page.id, request.expectedHeadId, text, member.principalId)
    signal.throwIfAborted()
    return this.read(member, page.id, signal)
  }

  /**
   * Apply a single authorized card change to the expected head.
   * @param request - page, expected head, and card operation.
   * @param signal - cancels before the write and afterwards before the read.
   * @returns the saved dashboard projected for the caller.
   */
  @Remote
  async edit(request: DashboardEditRequest, signal: AbortSignal): Promise<DashboardView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const page = this.writable(member, request?.pageId)
    this.text(request.expectedHeadId)
    if (request.edit?.kind === 'set-sharing') return this.setSharing(member, page.id, request.expectedHeadId, request.edit, signal)
    if (page.headRevisionId !== request.expectedHeadId) throw new RemoteError('dashboard/conflict', 'The dashboard head changed.', {})
    const cards = [...this.parseHead(page).cards]
    const operation = request.edit
    if (operation?.kind === 'add') {
      const encoded = this.documentText({ cards: [operation.card] })
      const [card] = parseDashboardDocument(encoded, this.limits()).cards
      if (card === undefined || cards.some(row => row.id === card.id)) throw refused('card-id')
      if (card.kind === 'agent-summary') throw refused('card-kind')
      cards.push(card)
    } else if (operation?.kind === 'create-summary') {
      this.text(operation.id)
      if (cards.some(card => card.id === operation.id || card.kind === 'agent-summary')) throw refused('card-id')
      if (this.config.maxSources === 0
        || summaryFacts(projectCards({ cards }, this.gather(member, signal, { cards }), signal)).length === 0) {
        throw refused('summary-source')
      }
      cards.push({ kind: 'agent-summary', id: operation.id, title: operation.title, body: operation.body,
        authorId: member.principalId, generatedAt: new Date().toISOString(), sources: [page.id] })
    } else if (operation?.kind === 'rewrite') {
      this.text(operation.cardId)
      const index = cards.findIndex(card => card.id === operation.cardId)
      const card = cards[index]
      if (card?.kind !== 'agent-summary') throw notFound('summary')
      cards[index] = { ...card, body: operation.body, authorId: member.principalId, generatedAt: new Date().toISOString() }
    } else if (operation?.kind === 'move' || operation?.kind === 'remove') {
      this.text(operation.cardId)
      const index = cards.findIndex(card => card.id === operation.cardId)
      if (index < 0) throw notFound('card')
      const [card] = cards.splice(index, 1)
      if (card === undefined) throw notFound('card')
      if (operation.kind === 'move') {
        if (operation.direction !== 'earlier' && operation.direction !== 'later') throw badRequest('Unknown card direction.')
        cards.splice(Math.max(0, index + (operation.direction === 'earlier' ? -1 : 1)), 0, card)
      }
    } else throw badRequest('Unknown card operation.')
    await this.write(page.id, request.expectedHeadId, this.documentText({ cards }), member.principalId)
    signal.throwIfAborted()
    return this.read(member, page.id, signal)
  }

  /**
   * Move a dashboard to or from the Space trash using the current page access policy.
   * @param request - page, expected head, and trash or restore selection.
   * @param signal - cancels before admission and before lock-time authorization.
   * @returns the resulting page identity and head.
   */
  @Remote
  async setTrashed(request: DashboardTrashRequest, signal: AbortSignal): Promise<DashboardPageSummary> {
    signal.throwIfAborted()
    const member = this.authenticate()
    this.text(request?.pageId)
    this.text(request.expectedHeadId)
    if (typeof request.trashed !== 'boolean') throw badRequest('Trash selection must be boolean.')
    const page = this.ctx.spaceRegistry.getPage(request.pageId)
    const lifecycle = request.trashed ? 'active' : 'trashed'
    if (page === undefined || page.spaceId !== member.spaceId || page.mediaType !== DASHBOARD_MEDIA_TYPE
      || page.lifecycle !== lifecycle || !this.can(page.id, member.principalId, 'read')) throw notFound('page')
    if (!this.can(page.id, member.principalId, 'write')) throw forbidden('write')
    const preconditions = { authorize: () => {
      signal.throwIfAborted()
      this.ctx.spaceRegistry.assertPageAction(page.id, member.principalId, 'write')
      const latest = this.ctx.spaceRegistry.getPage(page.id)
      if (latest?.lifecycle !== lifecycle || latest.headRevisionId !== request.expectedHeadId) {
        throw new RemoteError('dashboard/conflict', 'The dashboard changed.', {})
      }
    } }
    const result = await this.guard(() => request.trashed ? this.ctx.spaceRegistry.trashPage(page.id, preconditions)
      : this.ctx.spaceRegistry.untrashPage(page.id, preconditions))
    return summary(result)
  }

  private async setSharing(member: VerifiedSpaceMember, pageId: string, expectedHeadId: string,
    { shared, expectedShared }: Extract<DashboardEditRequest['edit'], { kind: 'set-sharing' }>, signal: AbortSignal): Promise<DashboardView> {
    if (typeof shared !== 'boolean' || typeof expectedShared !== 'boolean') throw badRequest('Sharing selections must be boolean.')
    const registry = this.ctx.spaceRegistry
    const authorize = (): void => {
      signal.throwIfAborted()
      const active = this.authenticate()
      if (active.principalId !== member.principalId) throw forbidden('share')
      const page = this.writable(active, pageId)
      registry.assertPageAction(pageId, active.principalId, 'share')
      const audience = registry.pageAudience(pageId)
      if (audience === 'team' || shared && !canInheritSpaceAccess(this.ctx.spaceRegistry, page)) throw refused('share-policy')
      if (page.headRevisionId !== expectedHeadId || (audience === 'space') !== expectedShared) throw conflict()
    }
    await this.guard(() => registry.setAudience(pageId, shared ? 'space' : 'private', member.principalId, authorize))
    signal.throwIfAborted()
    return this.read(member, pageId, signal)
  }

  private isShared(page: {
    readonly id: string
    readonly parentId: string | null
    readonly spaceId: string
    readonly aclMode: string
  }): boolean {
    return this.ctx.spaceRegistry.pageAudience(page.id) === 'space' && canInheritSpaceAccess(this.ctx.spaceRegistry, page)
  }

  private limits(): DashboardLimits {
    return {
      maxCards: this.config.maxCards, maxTitleLength: this.config.maxTitleLength,
      maxSummaryLength: this.config.maxSummaryLength, maxSources: this.config.maxSources,
    }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('missing-invocation')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('missing-member')
    if (this.config.localSpaceOnly === true && (member.spaceId !== this.config.spaceId || !canServeLocalSpace(this.ctx, this.config))) throw forbidden('space')
    const active = this.ctx.spaceRegistry.listMembers(member.spaceId)
      .some(row => row.principalId === member.principalId && row.status === 'active')
    if (!active) throw forbidden('inactive-member')
    const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
    if (principal === undefined || !PRINCIPAL_KINDS.has(principal.kind)) throw forbidden('principal-kind')
    return member
  }

  private read(member: VerifiedSpaceMember, pageId: string, signal: AbortSignal): DashboardView {
    const page = this.dashboard(member, pageId)
    const document = this.parseHead(page)
    const shared = this.isShared(page)
    const canEdit = this.can(page.id, member.principalId, 'write')
    const audience = this.ctx.spaceRegistry.pageAudience(page.id)
    return {
      page: { ...summary(page, document), shared },
      cards: projectCards(document, this.gather(member, signal, document), signal),
      canEdit,
      canShare: canEdit && audience !== 'team' && canInheritSpaceAccess(this.ctx.spaceRegistry, page)
        && this.can(page.id, member.principalId, 'share'),
      ...(shared ? { reference: contentReferenceLink({ type: 'page', spaceId: page.spaceId, pageId: page.id }) } : {}),
    }
  }

  private dashboard(member: VerifiedSpaceMember, pageId: string) {
    this.text(pageId)
    const page = this.ctx.spaceRegistry.getPage(pageId)
    if (page === undefined || page.spaceId !== member.spaceId || page.mediaType !== DASHBOARD_MEDIA_TYPE
      || page.lifecycle !== 'active' || !this.can(page.id, member.principalId, 'read')) throw notFound('page')
    return page
  }

  private writable(member: VerifiedSpaceMember, pageId: string) {
    const page = this.dashboard(member, pageId)
    if (!this.can(page.id, member.principalId, 'write')) throw forbidden('write')
    return page
  }

  private parseHead(page: { readonly id: string; readonly headRevisionId: string }): DashboardDocument {
    const head = this.ctx.spaceRegistry.listRevisions(page.id).find(row => row.id === page.headRevisionId)
    if (head?.text == null) throw invalidDocument('empty')
    try {
      return parseDashboardDocument(head.text, this.limits())
    } catch (invalid: unknown) {
      if (invalid instanceof DashboardDocumentError) throw invalidDocument(invalid.reason)
      throw invalid
    }
  }

  private documentText(document: DashboardDocument): string {
    let text: string
    try {
      const encoded = JSON.stringify(document)
      if (typeof encoded !== 'string') throw invalidDocument('json')
      text = encoded
    } catch (invalid: unknown) {
      if (invalid instanceof RemoteError) throw invalid
      if (invalid instanceof TypeError) throw invalidDocument('json')
      throw invalid
    }
    try {
      return serializeDashboardDocument(parseDashboardDocument(text, this.limits()), this.limits())
    } catch (invalid: unknown) {
      if (invalid instanceof DashboardDocumentError) throw invalidDocument(invalid.reason)
      throw invalid
    }
  }

  private write(pageId: string, expectedHeadId: string, text: string, actorId: string): Promise<unknown> {
    return this.guard(() => this.ctx.spaceRegistry.appendRevision(pageId, expectedHeadId, { text }, {
      mediaType: DASHBOARD_MEDIA_TYPE,
      authorPrincipalId: actorId,
      preconditions: { authorize: () => { this.ctx.spaceRegistry.assertPageAction(pageId, actorId, 'write') } },
    }))
  }

  private gather(member: VerifiedSpaceMember, signal: AbortSignal, document: DashboardDocument): ProjectInput {
    const tasks = this.tasks(member, signal)
    const objectives = this.objectives(member, signal, document.cards.some(card => card.kind === 'line' && card.source === 'goal-history'))
    const workforce = this.workforce(member, signal)
    const stories = this.stories(member, signal)
    const registry = this.ctx.spaceRegistry
    const roster = new Map<string, string | undefined>(registry.listMembers(member.spaceId)
      .filter(row => row.status === 'active')
      .map(row => [row.principalId, registry.getPrincipal(row.principalId)?.displayName]))
    return {
      tasks: tasks.tasks, tasksTruncated: tasks.truncated, sampledAt: Date.now(),
      ...objectives,
      workforce: workforce.counts, workforceStatus: workforce.workforceStatus,
      stories: stories.stories, storiesTruncated: stories.storiesTruncated, storiesStatus: stories.storiesStatus,
      lanes: [...roster].map(([id, name]) => ({ id, name: name ?? id })),
      page: pageId => this.pageAccess(member, pageId),
      memberName: id => registry.getPrincipal(id)?.displayName ?? id,
      summaryAuthorName: id => roster.get(id),
    }
  }

  private tasks(member: VerifiedSpaceMember, signal: AbortSignal): { readonly tasks: ProjectTask[]; readonly truncated: boolean } {
    const tasks: ProjectTask[] = []
    let truncated = false
    for (const page of this.ctx.spaceRegistry.listPages(member.spaceId)) {
      signal.throwIfAborted()
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null) continue
      if (!this.can(page.id, member.principalId, 'read')) continue
      if (tasks.length >= this.config.taskSampleLimit) {
        truncated = true
        break
      }
      tasks.push({ id: page.id, title: page.title, status: page.status, assigneeId: page.assigneeAgentId, createdAt: page.createdAt })
    }
    return { tasks, truncated }
  }

  private objectives(
    member: VerifiedSpaceMember, signal: AbortSignal, history = false,
  ): { readonly objectives: ProjectObjective[]; readonly objectivesStatus: 'ok' | 'unavailable'; readonly goalHistory?: GoalHistory } {
    if (member.spaceId !== this.config.spaceId) return { objectives: [], objectivesStatus: 'unavailable' }
    try {
      const objectives: ProjectObjective[] = []
      const results: KeyResultView[] = []
      const walk = (nodes: readonly ObjectiveBranch[], root: boolean): void => {
        for (const node of nodes) {
          signal.throwIfAborted()
          objectives.push({ id: node.objective.id, title: node.objective.title, progress: node.progress, root })
          if (history && root && node.keyResults !== undefined) results.push(...node.keyResults)
          walk(node.children, false)
        }
      }
      walk(this.ctx.objectives.tree(), true)
      return { objectives, objectivesStatus: 'ok', ...(history ? { goalHistory: goalHistoryPoints(results, Date.now(), signal) } : {}) }
    } catch (error: unknown) {
      if (isAbort(error)) throw error
      return { objectives: [], objectivesStatus: 'unavailable' }
    }
  }

  private workforce(member: VerifiedSpaceMember, signal: AbortSignal): WorkforceCounts {
    try {
      const counts = new Map<string, number>()
      for (const record of this.ctx.workforce.records()) {
        signal.throwIfAborted()
        const resident = this.ctx.residents.get(record.residentId)
        if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) continue
        if (!this.can(resident.charter.personaPage.pageId, member.principalId, 'read')) continue
        counts.set(record.state, (counts.get(record.state) ?? 0) + 1)
      }
      return { counts: [...counts].map(([state, count]) => ({ state, count })), workforceStatus: 'ok' }
    } catch (error: unknown) {
      if (isAbort(error)) throw error
      return { counts: [], workforceStatus: 'unavailable' }
    }
  }

  private stories(member: VerifiedSpaceMember, signal: AbortSignal): StoryRows {
    try {
      signal.throwIfAborted()
      if (this.visibility.denial(member) !== undefined) return { stories: [], storiesTruncated: false, storiesStatus: 'unavailable' }
      const all = this.ctx.signals.stories().filter((story) => {
        signal.throwIfAborted()
        return this.visibility.readable(story) !== undefined
      })
      const limited = all.slice(0, this.config.storySampleLimit)
      return {
        storiesStatus: 'ok',
        storiesTruncated: all.length > limited.length,
        stories: limited.map(story => ({
          id: story.id, title: story.title, relevance: story.score.relevance, cosine: story.score.cosine,
          credibility: story.score.credibility, novelty: story.score.novelty,
          routedResidents: this.visibility.routes(story, member).map(route => route.residentId),
        })),
      }
    } catch (error: unknown) {
      if (isAbort(error)) throw error
      return { stories: [], storiesTruncated: false, storiesStatus: 'unavailable' }
    }
  }

  private pageAccess(member: VerifiedSpaceMember, pageId: string): PageAccess {
    const page = this.ctx.spaceRegistry.getPage(pageId)
    if (page === undefined || page.spaceId !== member.spaceId || page.lifecycle !== 'active') return { access: 'missing' }
    if (!this.can(page.id, member.principalId, 'read')) return { access: 'denied' }
    return { access: 'visible', title: page.title }
  }

  private can(pageId: string, actorId: string, action: 'read' | 'write' | 'share'): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(pageId, actorId, action)
      return true
    } catch (error: unknown) {
      const code = spaceCode(error)
      if (code === 'page/forbidden' || code === 'page/not-found' || code === 'forbidden') return false
      throw error
    }
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      const code = spaceCode(error)
      if (code === 'page/revision-conflict') throw conflict()
      if (code === 'page/forbidden' || code === 'forbidden' || code === 'space/not-member') throw forbidden(code)
      if (code === 'page/not-found') throw notFound(code)
      if (code !== undefined) throw refused(code)
      throw error
    }
  }

  private text(value: unknown): string {
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > this.config.maxTitleLength) {
      throw badRequest('a required text field is empty or longer than the configured limit')
    }
    return value
  }
}

function summary(
  page: { readonly id: string; readonly title: string; readonly headRevisionId: string },
  document?: DashboardDocument,
): DashboardPageSummary {
  const note = document?.cards.find(card => card.kind === 'agent-summary')
  return {
    id: page.id, title: page.title, headRevisionId: page.headRevisionId,
    ...(document === undefined ? {} : { cardKinds: document.cards.map(card => card.kind) }),
    ...(note === undefined ? {} : { summary: note.body }),
  }
}

function spaceCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('name' in error)) return undefined
  if (error.name === 'SpaceRevisionConflictError') return 'page/revision-conflict'
  if (error.name !== 'SpaceStateError' || !('code' in error) || typeof error.code !== 'string') return undefined
  return error.code
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function badRequest(message: string): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {})
}

function unauthenticated(reason: string): RemoteError<'dashboard/unauthenticated'> {
  return new RemoteError('dashboard/unauthenticated', 'Sign in as a Space member.', { reason })
}

function forbidden(reason: string): RemoteError<'dashboard/forbidden'> {
  return new RemoteError('dashboard/forbidden', 'Dashboard access was denied.', { reason })
}

function notFound(reason: string): RemoteError<'dashboard/not-found'> {
  return new RemoteError('dashboard/not-found', 'The dashboard page is unavailable.', { reason })
}

function invalidDocument(reason: string): RemoteError<'dashboard/invalid-document'> {
  return new RemoteError('dashboard/invalid-document', 'The dashboard document is not valid.', { reason })
}

function conflict(): RemoteError<'dashboard/conflict'> {
  return new RemoteError('dashboard/conflict', 'The dashboard changed. Refresh and try again.', {})
}

function refused(reason: string): RemoteError<'dashboard/refused'> {
  return new RemoteError('dashboard/refused', 'The dashboard write was refused.', { reason })
}

export default DashboardsController
