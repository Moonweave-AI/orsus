/**
 * Host controller for dashboard pages under the `dashboardPage` Remote namespace.
 * Card documents stay in ordinary content-page revisions. Every read rechecks the caller's access.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/dashboards/controller
 */

import { Context } from '@moonweaveai/cordis'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-experimental-objectives'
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
import type { GoalsConfig } from '../goals/controller.ts'
import type { SignalsControllerConfig } from '../signals/controller.ts'
import { SignalVisibility } from '../signals/visibility.ts'
import { projectCards, type ProjectInput, type ProjectObjective, type ProjectStory, type ProjectTask } from './project.ts'
import type { DashboardDocument, DashboardPageSummary, DashboardView, RewriteRequest } from './types.ts'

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
  constructor(ctx: Context, private readonly config: DashboardsConfig & GoalsConfig & SignalsControllerConfig) {
    super(ctx, 'dashboardPage')
    this.visibility = new SignalVisibility(ctx, config.signals.spaceId)
  }

  /**
   * List dashboard pages in the caller's Space that the caller can read now.
   * @param signal - cancels the scan.
   * @returns page identity and current head, without card bodies.
   */
  @Remote
  async list(signal: AbortSignal): Promise<readonly DashboardPageSummary[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const rows: DashboardPageSummary[] = []
    for (const page of this.ctx.spaceRegistry.listPages(member.spaceId)) {
      signal.throwIfAborted()
      if (page.mediaType !== DASHBOARD_MEDIA_TYPE || page.lifecycle !== 'active') continue
      if (!this.can(page.id, member.principalId, 'read')) continue
      rows.push(summary(page))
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
      text, parentId, actorId: member.principalId,
    }))
    return summary(created.page)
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
    const active = this.ctx.spaceRegistry.listMembers(member.spaceId)
      .some(row => row.principalId === member.principalId && row.status === 'active')
    if (!active) throw forbidden('inactive-member')
    const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
    if (principal === undefined || !PRINCIPAL_KINDS.has(principal.kind)) throw forbidden('principal-kind')
    return member
  }

  private read(member: VerifiedSpaceMember, pageId: string, signal: AbortSignal): DashboardView {
    const page = this.dashboard(member, pageId)
    return {
      page: summary(page),
      cards: projectCards(this.parseHead(page), this.gather(member, signal), signal),
      reference: contentReferenceLink({ type: 'page', spaceId: page.spaceId, pageId: page.id }),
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

  private gather(member: VerifiedSpaceMember, signal: AbortSignal): ProjectInput {
    const tasks = this.tasks(member, signal)
    const objectives = this.objectives(member, signal)
    const workforce = this.workforce(member, signal)
    const stories = this.stories(member, signal)
    return {
      tasks: tasks.tasks, tasksTruncated: tasks.truncated,
      objectives: objectives.objectives, objectivesStatus: objectives.objectivesStatus,
      workforce: workforce.counts, workforceStatus: workforce.workforceStatus,
      stories: stories.stories, storiesTruncated: stories.storiesTruncated, storiesStatus: stories.storiesStatus,
      lanes: this.lanes(member),
      page: pageId => this.pageAccess(member, pageId),
      memberName: id => this.ctx.spaceRegistry.getPrincipal(id)?.displayName ?? id,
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
      tasks.push({ id: page.id, title: page.title, status: page.status, assigneeId: page.assigneeAgentId })
    }
    return { tasks, truncated }
  }

  private objectives(
    member: VerifiedSpaceMember, signal: AbortSignal,
  ): { readonly objectives: ProjectObjective[]; readonly objectivesStatus: 'ok' | 'unavailable' } {
    if (member.spaceId !== this.config.spaceId) return { objectives: [], objectivesStatus: 'unavailable' }
    try {
      const objectives: ProjectObjective[] = []
      const walk = (nodes: readonly ObjectiveBranch[], root: boolean): void => {
        for (const node of nodes) {
          signal.throwIfAborted()
          objectives.push({ id: node.objective.id, title: node.objective.title, progress: node.progress, root })
          walk(node.children, false)
        }
      }
      walk(this.ctx.objectives.tree(), true)
      return { objectives, objectivesStatus: 'ok' }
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

  private lanes(member: VerifiedSpaceMember): { readonly id: string; readonly name: string }[] {
    const lanes: { id: string; name: string }[] = []
    for (const row of this.ctx.spaceRegistry.listMembers(member.spaceId)) {
      if (row.status !== 'active') continue
      lanes.push({ id: row.principalId, name: this.ctx.spaceRegistry.getPrincipal(row.principalId)?.displayName ?? row.principalId })
    }
    return lanes
  }

  private pageAccess(member: VerifiedSpaceMember, pageId: string): PageAccess {
    const page = this.ctx.spaceRegistry.getPage(pageId)
    if (page === undefined || page.spaceId !== member.spaceId || page.lifecycle !== 'active') return { access: 'missing' }
    if (!this.can(page.id, member.principalId, 'read')) return { access: 'denied' }
    return { access: 'visible', title: page.title }
  }

  private can(pageId: string, actorId: string, action: 'read' | 'write'): boolean {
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

function summary(page: { readonly id: string; readonly title: string; readonly headRevisionId: string }): DashboardPageSummary {
  return { id: page.id, title: page.title, headRevisionId: page.headRevisionId }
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
