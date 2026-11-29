/**
 * Planner Host controller for task date properties and persistent member-owned calendar blocks.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/planner/controller
 */

import { randomUUID } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { setAuthorizedSpaceProperty, STANDARD_TASK_PROPERTY_IDS } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { blockOf, canonicalInstant } from './schedule.ts'
import { canReadResident, currentResidentRows, type ResidentProjection } from '../current-residents.ts'
import type { DomainTransactionTable, TableKeyOf, TableValueOf } from '@moonweaveai/dsh-storage-domain'
import type { PlannerBlockDomain, plannerBlockDomain } from './block-storage.ts'
import { PlannerBlockId } from './types.ts'
import type {
  PlannerBlock, PlannerBlockKind, PlannerCreateBlockRequest, PlannerDeleteBlockRequest, PlannerLane,
  PlannerDueTask, PlannerMilestone, PlannerPlaceRequest, PlannerPlacement, PlannerTask, PlannerTaskSummary,
  PlannerUpdateBlockRequest, PlannerView,
} from './types.ts'

type BlockTable = DomainTransactionTable<TableKeyOf<typeof plannerBlockDomain, 'blocks'>, BlockRow>
type BlockRow = TableValueOf<typeof plannerBlockDomain, 'blocks'>

/** Host services the controller reads. The package inject already provides them. */
export const inject = ['spaceRegistry', 'residents', 'duties', 'verifiedSpaceMember'] as const

/** The two date property ids, as written under `planner` in the plugin configuration. */
export interface PlannerConfig {
  /** Property that stores the block start. An empty string means the id is not set. */
  readonly blockStartPropertyId: string
  /** Property that stores the block end. An empty string means the id is not set. */
  readonly blockEndPropertyId: string
}

/** Both ids default to empty, which schedules tasks on the member's own calendar. */
export const plannerConfig = z.object({
  planner: z.object({
    blockStartPropertyId: z.string().default(''),
    blockEndPropertyId: z.string().default(''),
  }).default({}),
})

/** Configuration the controller reads. Ledger reads use Home's scan limit. */
export interface PlannerControllerConfig {
  /** Home tunables. Only `ledgerReadLimit` is read. */
  readonly home: {
    /** Most duty ledger records read per resident for today's cost. */
    readonly ledgerReadLimit: number
  }
  /** Planner property ids. */
  readonly planner: PlannerConfig
}

const SKIPPED_STATUS = new Set(['done', 'cancelled'])

interface PropertyDefinition {
  readonly id: string
  readonly type: string
}

interface PageRow {
  readonly id: string
  readonly kind: string
  readonly lifecycle: string
  readonly status: string | null
  readonly title: string
  readonly parentId: string | null
  readonly assigneeAgentId: string | null
  readonly dueAt: string | null
}

interface SnapshotRows {
  readonly pages: readonly PageRow[]
  readonly agents?: readonly { readonly id: string; readonly name: string }[]
  readonly taskMeta: readonly { readonly pageId: string; readonly ownerPrincipalId?: string | null; readonly verificationFor?: unknown }[]
  readonly projects: readonly {
    readonly projectId: string
    readonly title: string
    readonly purpose?: 'inbox' | undefined
    readonly milestones: readonly {
      readonly id: string
      readonly title: string
      readonly acceptedAt: string | null
      readonly taskIds: readonly string[]
      readonly taskCounts: { readonly total: number; readonly completed: number }
    }[]
  }[]
  readonly taskRelations: readonly { readonly taskPageId: string; readonly primaryProjectId: string | null }[]
  readonly principals: readonly { readonly id: string; readonly kind: string; readonly displayName: string }[]
  readonly directoryAgents?: readonly { readonly id: string; readonly name: string }[]
  readonly propertyValues: readonly { readonly pageId: string; readonly propertyId: string; readonly text: string }[]
  readonly pageMeta: readonly {
    readonly pageId: string
    readonly createdBy?: string | null
    readonly properties?: readonly PropertyDefinition[]
  }[]
  readonly databases: readonly { readonly pageId: string; readonly properties: readonly PropertyDefinition[] }[]
}

/**
 * Remote controller serving the Planner page. Every call needs a verified Space member Peer.
 */
export class PlannerController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - Home ledger limit, date property ids, and durable block storage.
   */
  constructor(ctx: Context, private readonly config: PlannerControllerConfig & { readonly blocks: PlannerBlockDomain }) {
    super(ctx, 'planner')
  }

  /**
   * Assemble the member's tasks and resident capacity lanes.
   * @param signal - cancels the call when the page unmounts.
   * @returns tasks with their stored date texts, and one lane per readable resident.
   */
  @Remote
  async getView(signal: AbortSignal): Promise<PlannerView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const now = new Date()
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    const projected = await this.lanes(member, dayStart)
    signal.throwIfAborted()
    const current = this.authenticate()
    const lanes = currentResidentRows(this.ctx.spaceRegistry, current, this.ctx.residents.list(), projected)
    const snapshot = this.snapshot(current)
    return {
      generatedAt: now.getTime(),
      tasks: this.tasks(current, snapshot),
      dueTasks: dueTasks(current.spaceId, snapshot),
      milestones: milestones(snapshot),
      lanes,
      propertiesConfigured: this.propertyIds() !== undefined,
      ...(this.usesPersonalTaskBlocks() ? { personalTaskBlocks: true } : {}),
    }
  }

  /**
   * Read one task the member may read, for a preview.
   * @param pageId - task page id.
   * @param signal - cancels the call when the preview closes.
   * @returns the task's status, due date, project and responsible person.
   */
  @Remote
  async getTask(pageId: string, signal: AbortSignal): Promise<PlannerTaskSummary> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const snapshot = this.snapshot(member)
    const page = snapshot.pages.find(row => row.id === pageId)
    if (page === undefined || !readableTask(page)) {
      throw new RemoteError('planner/not-found', 'No readable task has this id', { pageId })
    }
    return await Promise.resolve(taskSummary(member.spaceId, snapshot, page))
  }

  /**
   * Place a task on the member's own calendar or write its configured date properties.
   * Partially configured or invalid properties fail before either property write.
   * @param request - the task, the two instants, and the texts the page displayed.
   * @param signal - cancels pending writes when the member loses access. A committed start stays written.
   * @returns the canonical instants that were stored.
   */
  @Remote
  async place(request: PlannerPlaceRequest, signal: AbortSignal): Promise<PlannerPlacement> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const parsed = parsePlace(request)
    if (this.usesPersonalTaskBlocks()) {
      await this.placePersonalTask(member, parsed, signal)
      return { pageId: parsed.pageId, start: parsed.start, end: parsed.end }
    }
    const snapshot = this.snapshot(member)
    const row = this.requirePlaceTask(snapshot, parsed.pageId, member.principalId)
    try {
      const ids = this.requireIds()
      this.requireDate(snapshot, row, ids.start)
      this.requireDate(snapshot, row, ids.end)
      const authorize = (propertyId: string): void => {
        signal.throwIfAborted()
        const current = this.authenticate()
        if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
          throw unauthenticated('authenticated Space member peer changed')
        }
        const currentSnapshot = this.snapshot(current)
        const currentTask = this.requirePlaceTask(currentSnapshot, parsed.pageId, current.principalId)
        this.requireDate(currentSnapshot, currentTask, propertyId)
      }
      await this.writeProperty(parsed.pageId, ids.start, parsed.start, member.principalId, parsed.expectedStart,
        () => { authorize(ids.start) })
      signal.throwIfAborted()
      await this.writeProperty(parsed.pageId, ids.end, parsed.end, member.principalId, parsed.expectedEnd, () => { authorize(ids.end) })
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      if (error instanceof Error && error.name === 'SpaceStateError') {
        throw new RemoteError('planner/place-failed', error.message, { message: error.message })
      }
      throw error
    }
    return { pageId: parsed.pageId, start: parsed.start, end: parsed.end }
  }

  /**
   * List the calling member's planner time blocks in start-time order.
   * @param signal - cancels the call when the page unmounts.
   * @returns member-scoped time blocks sorted by start instant.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async listBlocks(signal: AbortSignal): Promise<readonly PlannerBlock[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const rows = [...this.config.blocks.table('blocks').entries()]
      .flatMap(([, row]) => belongsTo(row, member) ? [row] : [])
    const snapshot = rows.some(row => row.taskId !== undefined) ? this.snapshot(member) : undefined
    return rows
      .filter(row => row.taskId === undefined || (snapshot !== undefined
        && this.visibleLinkedTask(snapshot, row.taskId, row.placement, member.principalId)))
      .map((row) => {
        const proposedByName = row.proposedBy === undefined ? undefined : snapshot?.agents?.find(agent => agent.id === row.proposedBy)?.name
        return { ...publicBlock(row), ...(proposedByName === undefined ? {} : { proposedByName }) }
      })
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id))
  }

  /**
   * Create a new planner time block for the calling member.
   * @param request - title, kind, instants, and optional task link.
   * @param signal - cancels the call when the page unmounts.
   * @returns the newly stored time block.
   */
  @Remote
  async createBlock(request: PlannerCreateBlockRequest, signal: AbortSignal): Promise<PlannerBlock> {
    signal.throwIfAborted()
    const member = this.authenticate()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const title = typeof request?.title === 'string' ? request.title.trim() : ''
    if (title.length === 0) throw invalidRequest('title')
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (!isScheduledKind(request?.kind)) throw invalidRequest('kind')
    const start = canonicalInstant(request.start)
    const end = canonicalInstant(request.end)
    if (start === undefined || end === undefined) throw invalidRequest('instant')
    if (Date.parse(end) <= Date.parse(start)) throw invalidRequest('order')
    const taskId = request.taskId?.trim()
    if (taskId === '') throw invalidRequest('task')
    const block: PlannerBlock = {
      id: PlannerBlockId(randomUUID()),
      title,
      kind: request.kind,
      start,
      end,
      ...(taskId === undefined ? {} : { taskId }),
      revision: 1,
    }
    return await this.config.blocks.transaction((transaction) => {
      this.assertMember(member, signal)
      if (taskId !== undefined && !this.visibleLinkedTask(this.snapshot(member), taskId, undefined, member.principalId)) {
        throw invalidRequest('task')
      }
      transaction.table('blocks').put(block.id, { ...block, spaceId: member.spaceId, principalId: member.principalId })
      return block
    })
  }

  /**
   * Update an existing planner time block (move, resize, rename, or promote a proposal).
   * @param request - block id, the revision the caller edited, and fields to change.
   * @param signal - cancels the call when the page unmounts.
   * @returns the updated time block at its next revision.
   * @throws RemoteError `planner/block-conflict` with the stored block when it changed after the caller read it.
   */
  @Remote
  async updateBlock(request: PlannerUpdateBlockRequest, signal: AbortSignal): Promise<PlannerBlock> {
    return await this.changeOwnBlock(request.id, signal, (table, existing, member) => {
      if (existing.taskId !== undefined
        && !this.visibleLinkedTask(this.snapshot(member), existing.taskId, existing.placement, member.principalId)) {
        throw invalidRequest('task')
      }
      if (request.expectedRevision !== existing.revision) {
        throw new RemoteError('planner/block-conflict', 'The time block changed after it was read; review it before saving again',
          { current: publicBlock(existing) })
      }
      const title = request.title === undefined ? existing.title : request.title.trim()
      if (title.length === 0) throw invalidRequest('title')
      const kind = request.kind ?? existing.kind
      const start = request.start === undefined ? existing.start : canonicalInstant(request.start)
      const end = request.end === undefined ? existing.end : canonicalInstant(request.end)
      if (!isScheduledKind(kind)) throw invalidRequest('kind')
      if (existing.placement === true && kind !== 'task') throw invalidRequest('kind')
      if (start === undefined || end === undefined) throw invalidRequest('instant')
      if (Date.parse(end) <= Date.parse(start)) throw invalidRequest('order')
      const updated = { ...existing, title, kind, start, end, revision: existing.revision + 1 }
      table.put(existing.id, updated)
      return publicBlock(updated)
    })
  }

  /**
   * Delete a planner time block owned by the calling member.
   * @param request - block id to remove.
   * @param signal - cancels the call when the page unmounts.
   * @returns the removed block identifier.
   */
  @Remote
  async deleteBlock(request: PlannerDeleteBlockRequest, signal: AbortSignal): Promise<{ readonly id: PlannerBlockId }> {
    return await this.changeOwnBlock(request.id, signal, (table, existing) => {
      table.delete(existing.id)
      return { id: existing.id }
    })
  }

  /** Run one transaction on a block the authenticated member owns, rechecking the member inside it. */
  private changeOwnBlock<T>(
    id: PlannerBlockId, signal: AbortSignal,
    change: (table: BlockTable, existing: BlockRow, member: VerifiedSpaceMember) => T & (T extends PromiseLike<unknown> ? never : unknown),
  ): Promise<T> {
    signal.throwIfAborted()
    const member = this.authenticate()
    return this.config.blocks.transaction((transaction) => {
      this.assertMember(member, signal)
      const table = transaction.table('blocks')
      const existing = table.get(id)
      if (existing === undefined || !belongsTo(existing, member)) throw invalidRequest('block')
      return change(table, existing, member)
    })
  }

  private assertMember(member: VerifiedSpaceMember, signal: AbortSignal): void {
    signal.throwIfAborted()
    if (!belongsTo(member, this.authenticate())) throw unauthenticated('authenticated Space member peer changed')
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return member
  }

  private snapshot(member: VerifiedSpaceMember): SnapshotRows {
    return this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
  }

  private usesPersonalTaskBlocks(): boolean {
    return this.config.planner.blockStartPropertyId.trim() === '' && this.config.planner.blockEndPropertyId.trim() === ''
  }

  private async placePersonalTask(
    member: VerifiedSpaceMember, placement: ReturnType<typeof parsePlace>, signal: AbortSignal,
  ): Promise<void> {
    await this.config.blocks.transaction((transaction) => {
      this.assertMember(member, signal)
      const task = this.requirePlaceTask(this.snapshot(member), placement.pageId, member.principalId)
      const table = transaction.table('blocks')
      const existing = [...table.entries()]
        .find(([, row]) => row.placement === true && row.taskId === task.id && belongsTo(row, member))?.[1]
      if (existing?.start === placement.start && existing.end === placement.end) return
      if ((existing?.start ?? null) !== placement.expectedStart || (existing?.end ?? null) !== placement.expectedEnd) {
        throw invalidRequest('stale-placement')
      }
      const id = existing?.id ?? PlannerBlockId(randomUUID())
      table.put(id, { id, taskId: task.id, title: task.title, start: placement.start, end: placement.end,
        kind: 'task', placement: true, revision: (existing?.revision ?? 0) + 1, spaceId: member.spaceId, principalId: member.principalId })
    })
  }

  private visibleLinkedTask(snapshot: SnapshotRows, id: string, placement: true | undefined, principalId: string): boolean {
    const task = snapshot.pages.find(page => page.id === id)
    return task !== undefined && (placement === true ? eligible(task, snapshot, principalId) : activeTask(task)
      && snapshot.taskMeta.find(meta => meta.pageId === id)?.verificationFor == null)
  }

  private propertyIds(): { readonly start: string; readonly end: string } | undefined {
    const start = this.config.planner.blockStartPropertyId.trim()
    const end = this.config.planner.blockEndPropertyId.trim()
    if (start === '' || end === '' || start === end) return undefined
    return { start, end }
  }

  private requireIds(): { readonly start: string; readonly end: string } {
    const start = this.config.planner.blockStartPropertyId.trim()
    const end = this.config.planner.blockEndPropertyId.trim()
    if (start === '') throw spaceFailure(`property '${start}' does not belong to this page`)
    if (end === '') throw spaceFailure(`property '${end}' does not belong to this page`)
    if (start === end) throw invalidRequest('properties')
    return { start, end }
  }

  private tasks(member: VerifiedSpaceMember, snapshot: SnapshotRows): PlannerTask[] {
    const ids = this.propertyIds()
    const tasks: PlannerTask[] = []
    for (const page of snapshot.pages) {
      if (!eligible(page, snapshot, member.principalId)) continue
      const startText = ids === undefined ? null : storedText(snapshot, page.id, ids.start)
      const endText = ids === undefined ? null : storedText(snapshot, page.id, ids.end)
      // Without configured ids a block runs from the standard Start property to the due date.
      const block = ids === undefined
        ? blockOf(storedText(snapshot, page.id, STANDARD_TASK_PROPERTY_IDS.start), dueInstant(page.dueAt) ?? null)
        : blockOf(startText, endText)
      const estimate = Number(storedText(snapshot, page.id, STANDARD_TASK_PROPERTY_IDS.estimate))
      tasks.push({
        id: page.id,
        title: page.title,
        startText,
        endText,
        ...(block === undefined ? {} : { start: block.start, end: block.end }),
        ...(Number.isFinite(estimate) && estimate > 0 ? { estimate } : {}),
      })
    }
    return tasks.toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  }

  private requireDate(snapshot: SnapshotRows, page: PageRow, propertyId: string): void {
    const definition = definitions(snapshot, page).find(item => item.id === propertyId)
    if (definition === undefined) throw spaceFailure(`property '${propertyId}' does not belong to this page`)
    if (definition.type !== 'date') throw spaceFailure(`property '${propertyId}' is not a date`)
  }

  private requirePlaceTask(snapshot: SnapshotRows, pageId: string, principalId: string): PageRow {
    const row = snapshot.pages.find(item => item.id === pageId)
    if (row === undefined || !eligible(row, snapshot, principalId)) throw invalidRequest('task')
    return row
  }

  private async writeProperty(
    pageId: string, propertyId: string, text: string, actorId: string, expected: string | null, authorize: () => void,
  ): Promise<void> {
    const written = await this.ctx.spaceRegistry[setAuthorizedSpaceProperty](pageId, propertyId, text, actorId, expected, null, authorize)
    if (!written.stored) {
      throw new RemoteError('planner/not-stored', 'property edit is waiting for confirmation', { previewId: written.previewId })
    }
  }

  private async lanes(member: VerifiedSpaceMember, dayStart: Date): Promise<ResidentProjection<PlannerLane>[]> {
    const limit = this.concurrencyLimit()
    const rows: Promise<ResidentProjection<PlannerLane>>[] = []
    for (const resident of this.ctx.residents.list()) {
      if (!canReadResident(this.ctx.spaceRegistry, member, resident)) continue
      rows.push(this.lane(resident, dayStart, limit).then(row => ({ resident, row })))
    }
    return await Promise.all(rows)
  }

  private async lane(resident: ResidentView, dayStart: Date, limit: number | undefined): Promise<PlannerLane> {
    const records = await this.ctx.duties.ledger(resident.id, { since: dayStart, limit: this.config.home.ledgerReadLimit })
    const spentUsd = records.reduce((sum, record) => sum + (record.cost ?? 0), 0)
    const { dailyCostLimitUsd, dailyTokenLimit } = resident.charter.budget
    const openThreads = this.ctx.residents.threads(resident.id)
      .filter(thread => thread.state === 'open' && thread.kind === 'work').length
    const budget = {
      ...(dailyCostLimitUsd === undefined ? {} : { limitUsd: dailyCostLimitUsd }),
      ...(dailyTokenLimit === undefined ? {} : { limitTokens: dailyTokenLimit }),
      spentUsd,
    }
    return {
      id: resident.id,
      name: resident.name,
      role: resident.charter.role?.title ?? '',
      openThreads,
      budget,
      ...(limit === undefined ? {} : { concurrencyLimit: limit }),
    }
  }

  private concurrencyLimit(): number | undefined {
    for (const runtime of this.ctx.registry.values()) {
      if (runtime.name !== 'duty') continue
      for (const fiber of runtime.fibers) {
        const limit = threadLimit(fiber.config)
        if (limit !== undefined) return limit
      }
    }
    return undefined
  }
}

function definitions(snapshot: SnapshotRows, page: PageRow): readonly PropertyDefinition[] {
  const own = snapshot.pageMeta.find(item => item.pageId === page.id)?.properties ?? []
  const inherited = page.parentId === null ? [] : snapshot.databases.find(item => item.pageId === page.parentId)?.properties ?? []
  return [...own, ...inherited]
}

function storedText(snapshot: SnapshotRows, pageId: string, propertyId: string): string | null {
  const text = snapshot.propertyValues.find(item => item.pageId === pageId && item.propertyId === propertyId)?.text
  if (text === undefined || text === '') return null
  return text
}

function eligible(page: PageRow, snapshot: SnapshotRows, principalId: string): boolean {
  if (!activeTask(page)) return false
  const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
  if (meta === undefined || meta.verificationFor != null) return false
  if (meta.ownerPrincipalId !== principalId
    && (meta.ownerPrincipalId != null || !ownInboxCapture(page, snapshot, principalId))) return false
  const owner = snapshot.principals.find(person => person.id === principalId)
  return owner !== undefined && (owner.kind === 'local-user' || owner.kind === 'account')
}

function ownInboxCapture(page: PageRow, snapshot: SnapshotRows, principalId: string): boolean {
  if (page.assigneeAgentId !== null || snapshot.pageMeta.find(item => item.pageId === page.id)?.createdBy !== principalId) return false
  const inbox = snapshot.projects.find(project => project.purpose === 'inbox')
  return inbox !== undefined
    && snapshot.taskRelations.find(item => item.taskPageId === page.id)?.primaryProjectId === inbox.projectId
}

function readableTask(page: PageRow): page is PageRow & { readonly status: string } {
  return page.kind === 'task' && page.lifecycle === 'active' && page.status !== null
}

/** Canonical form of a stored due date, which may hold any ISO-8601 text. */
function dueInstant(value: string | null): string | undefined {
  const epoch = value === null ? Number.NaN : Date.parse(value)
  return Number.isNaN(epoch) ? undefined : new Date(epoch).toISOString()
}

function taskSummary(spaceId: string, snapshot: SnapshotRows, page: PageRow & { readonly status: string }): PlannerTaskSummary {
  const projectId = snapshot.taskRelations.find(row => row.taskPageId === page.id)?.primaryProjectId
  const project = snapshot.projects.find(row => row.projectId === projectId && row.purpose !== 'inbox')
  const ownerId = snapshot.taskMeta.find(row => row.pageId === page.id)?.ownerPrincipalId
  const ownerName = snapshot.principals.find(row => row.id === ownerId)?.displayName
    ?? snapshot.directoryAgents?.find(row => row.id === ownerId)?.name
  const due = dueInstant(page.dueAt)
  const ownerKind = page.assigneeAgentId !== null || snapshot.directoryAgents?.some(row => row.id === ownerId) === true ? 'agent' as const
    : ownerName === undefined ? undefined : 'person' as const
  return {
    id: page.id, spaceId, title: page.title, status: page.status,
    ...(due === undefined ? {} : { due }),
    ...(project === undefined ? {} : { projectTitle: project.title, projectId: project.projectId }),
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(ownerKind === undefined ? {} : { ownerKind }),
  }
}

function dueTasks(spaceId: string, snapshot: SnapshotRows): PlannerDueTask[] {
  return snapshot.pages.flatMap((page) => {
    if (!readableTask(page) || page.status === 'cancelled') return []
    if (snapshot.taskMeta.find(row => row.pageId === page.id)?.verificationFor != null) return []
    const { due, ...summary } = taskSummary(spaceId, snapshot, page)
    return due === undefined ? [] : [{ ...summary, due }]
  }).toSorted((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

/** A plan stores no milestone due date: an open milestone takes the latest due date among its linked tasks. */
function milestones(snapshot: SnapshotRows): PlannerMilestone[] {
  return snapshot.projects.flatMap(project => project.milestones.flatMap((milestone) => {
    const linked = milestone.taskIds.flatMap(id => snapshot.pages.filter(page => page.id === id && readableTask(page)))
    const accepted = dueInstant(milestone.acceptedAt)
    const date = accepted ?? linked.flatMap(page => dueInstant(page.dueAt) ?? []).toSorted().at(-1)
    if (date === undefined) return []
    return [{
      id: milestone.id, projectId: project.projectId, projectTitle: project.title, title: milestone.title, date,
      basis: accepted === undefined ? 'due' as const : 'accepted' as const,
      total: milestone.taskCounts.total, completed: milestone.taskCounts.completed,
      tasks: linked.map(page => ({ id: page.id, title: page.title })),
    }]
  })).toSorted((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

function activeTask(page: PageRow): boolean {
  return page.kind === 'task' && page.lifecycle === 'active' && page.status !== null && !SKIPPED_STATUS.has(page.status)
}

function threadLimit(config: unknown): number | undefined {
  if (typeof config !== 'object' || config === null || !('maxConcurrentThreads' in config)) return undefined
  const value = config.maxConcurrentThreads
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

function parsePlace(request: PlannerPlaceRequest): {
  readonly pageId: string
  readonly start: string
  readonly end: string
  readonly expectedStart: string | null
  readonly expectedEnd: string | null
} {
  if (request.pageId.trim() === '') throw invalidRequest('task')
  const start = canonicalInstant(request.start)
  const end = canonicalInstant(request.end)
  if (start === undefined || end === undefined) throw invalidRequest('instant')
  if (Date.parse(end) <= Date.parse(start)) throw invalidRequest('order')
  return {
    pageId: request.pageId,
    start,
    end,
    expectedStart: request.expectedStart,
    expectedEnd: request.expectedEnd,
  }
}

function spaceFailure(message: string): Error {
  const error = new Error(message)
  error.name = 'SpaceStateError'
  return error
}

function unauthenticated(reason: string): RemoteError<'planner/unauthenticated'> {
  return new RemoteError('planner/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function invalidRequest(reason: string): RemoteError<'planner/invalid-request'> {
  return new RemoteError('planner/invalid-request', `Planner request was rejected: ${reason}`, { reason })
}

function belongsTo(row: { readonly spaceId: string; readonly principalId: string }, member: VerifiedSpaceMember): boolean {
  return row.spaceId === member.spaceId && row.principalId === member.principalId
}

function publicBlock({
  spaceId: _space, principalId: _principal, placement: _placement, ...block
}: PlannerBlock & { spaceId: string; principalId: string; placement?: true | undefined }): PlannerBlock {
  return block
}

function isScheduledKind(value: unknown): value is Exclude<PlannerBlockKind, 'proposal'> {
  return value === 'task' || value === 'event' || value === 'focus'
}

export default PlannerController
