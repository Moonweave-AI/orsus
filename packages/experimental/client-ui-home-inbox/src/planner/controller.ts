/**
 * Host controller of the Planner page. A time block is two date property values. Dragging writes them with
 * the authorized Space property writer. The page does not create property definitions and does not change `dueAt`.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/planner/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { setAuthorizedSpaceProperty } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { blockOf, canonicalInstant } from './schedule.ts'
import { canReadResident, currentResidentRows, type ResidentProjection } from '../current-residents.ts'
import type { PlannerLane, PlannerPlaceRequest, PlannerPlacement, PlannerTask, PlannerView } from './types.ts'

/** Host services the controller reads. The package inject already provides them. */
export const inject = ['spaceRegistry', 'residents', 'duties', 'verifiedSpaceMember'] as const

/** The two date property ids, as written under `planner` in the plugin configuration. */
export interface PlannerConfig {
  /** Property that stores the block start. An empty string means the id is not set. */
  readonly blockStartPropertyId: string
  /** Property that stores the block end. An empty string means the id is not set. */
  readonly blockEndPropertyId: string
}

/** Validated `planner` object. Both ids default to empty, which fails a drag instead of inventing a property. */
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

const SKIPPED_STATUS = new Set(['done', 'cancelled', 'draft'])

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
}

interface SnapshotRows {
  readonly pages: readonly PageRow[]
  readonly taskMeta: readonly { readonly pageId: string; readonly ownerPrincipalId?: string | null; readonly verificationFor?: unknown }[]
  readonly principals: readonly { readonly id: string; readonly kind: string }[]
  readonly propertyValues: readonly { readonly pageId: string; readonly propertyId: string; readonly text: string }[]
  readonly pageMeta: readonly { readonly pageId: string; readonly properties?: readonly PropertyDefinition[] }[]
  readonly databases: readonly { readonly pageId: string; readonly properties: readonly PropertyDefinition[] }[]
}

/**
 * Remote controller serving the Planner page. Every call needs a verified Space member Peer.
 */
export class PlannerController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - Home ledger limit and the two date property ids.
   */
  constructor(ctx: Context, private readonly config: PlannerControllerConfig) {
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
      lanes,
      propertiesConfigured: this.propertyIds() !== undefined,
    }
  }

  /**
   * Write the block start and end onto the task's configured date properties.
   * A missing property or a property that is not type `date` fails before either write.
   * @param request - the task, the two instants, and the texts the page displayed.
   * @param signal - cancels pending writes when the member loses access. A committed start stays written.
   * @returns the canonical instants that were stored.
   */
  @Remote
  async place(request: PlannerPlaceRequest, signal: AbortSignal): Promise<PlannerPlacement> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const parsed = parsePlace(request)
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
      await this.writeProperty(parsed.pageId, ids.start, parsed.start, member.principalId, parsed.expectedStart, () => authorize(ids.start))
      signal.throwIfAborted()
      await this.writeProperty(parsed.pageId, ids.end, parsed.end, member.principalId, parsed.expectedEnd, () => authorize(ids.end))
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      if (error instanceof Error && error.name === 'SpaceStateError') {
        throw new RemoteError('planner/place-failed', error.message, { message: error.message })
      }
      throw error
    }
    return { pageId: parsed.pageId, start: parsed.start, end: parsed.end }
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
      const block = blockOf(startText, endText)
      tasks.push({
        id: page.id,
        title: page.title,
        startText,
        endText,
        ...(block === undefined ? {} : { start: block.start, end: block.end }),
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
      role: resident.charter.role.title,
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
  if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || SKIPPED_STATUS.has(page.status)) return false
  const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
  if (meta === undefined || meta.verificationFor != null) return false
  if (meta.ownerPrincipalId !== principalId) return false
  const owner = snapshot.principals.find(person => person.id === principalId)
  return owner !== undefined && (owner.kind === 'local-user' || owner.kind === 'account')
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

export default PlannerController
