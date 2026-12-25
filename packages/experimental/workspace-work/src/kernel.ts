/**
 * Shared machinery of the work kinds: reading a kind page, staging a checked multi-row write, and turning rows into
 * entities.
 * @module @moonweaveai/orsus-experimental-workspace-work/kernel
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  WorkspaceActionInvalid, EntityId,
  type ApplyOutcome, type EntityFilter, type EntityPage, type EntityPatch, type EntityRefResolution, type EntitySummary,
  type KindAdapter, type KindDescriptor, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey, scopedTxTable, type Domain } from '@moonweaveai/orsus-storage-domain'
import type {
  AutomationRecord, BlockRecord, CounterRecord, MilestoneRecord, ProjectRecord, RunRecord, ScheduleRecord, TaskRecord, ViewRecord,
  workDomainSpec,
} from './schema.ts'

/** The open work domain. */
export type WorkDomain = Domain<typeof workDomainSpec>

/** Transaction of the work domain. */
export type WorkTx = Parameters<Parameters<WorkDomain['transaction']>[0]>[0]

/** Row fields every table shares. */
export interface Row { readonly id: string; readonly spaceId: string; readonly rev: number }

/** Minimal task fields inspected by {@link isActiveWorkTask}. */
export interface WorkTaskActivityFields {
  readonly trashed?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly status?: string | undefined
}

/**
 * Whether a task counts as active work (neither trashed, archived, nor canceled/cancelled).
 * Shared across project task counts, goal project rollups, and KR task-rate aggregations.
 * @param task - stored task row or projected task entity.
 * @returns true when the task is active.
 */
export function isActiveWorkTask(task: WorkTaskActivityFields): boolean {
  return task.trashed !== true
    && task.archived !== true
    && task.status !== 'canceled'
    && task.status !== 'cancelled'
}

/** Reads and staged writes of one table, so helpers stay generic over all tables without unsafe casts. */
export interface Access<R extends Row> {
  /**
   * Read one row from the domain or from a transaction.
   * @param source - open domain or active transaction.
   * @param spaceId - Space owning the row.
   * @param id - logical entity id within the Space.
   * @returns the row, or undefined when absent.
   */
  get(source: WorkDomain | WorkTx, spaceId: string, id: string): R | undefined
  /**
   * Stage a full replacement of one row under its Space-scoped key.
   * @param tx - active transaction.
   * @param row - row to persist.
   */
  put(tx: WorkTx, row: R): void
}

/** Access to a table that clients list and rows can leave. */
export interface ListedAccess<R extends Row> extends Access<R> {
  /**
   * Snapshot of every row, optionally filtered to one Space.
   * @param source - open domain or active transaction.
   * @param spaceId - optional Space filter.
   * @returns matching rows.
   */
  rows(source: WorkDomain | WorkTx, spaceId?: string): R[]
  /**
   * Snapshot of every row, optionally filtered to one Space.
   * @param source - open domain or active transaction.
   * @param spaceId - optional Space filter.
   * @returns matching rows.
   */
  values(source: WorkDomain | WorkTx, spaceId?: string): R[]
  /**
   * Stage the removal of one row under its Space-scoped key.
   * @param tx - active transaction.
   * @param spaceId - Space owning the row.
   * @param id - logical entity id within the Space.
   */
  remove(tx: WorkTx, spaceId: string, id: string): void
}

function scopedValues<R extends Row>(entries: IterableIterator<[string, R]>, spaceId?: string): R[] {
  if (spaceId === undefined) return [...entries].map(([, row]) => row)
  const prefix = scopedKey(spaceId, '')
  const out: R[] = []
  for (const [key, row] of entries) {
    if (key.startsWith(prefix)) out.push(row)
  }
  return out
}

/** Access to every table of the work domain. */
export const ACCESS = {
  project: {
    get: (source, spaceId, id) => source.table('project').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('project').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('project').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('project'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('project'), spaceId).delete(id) },
  } satisfies ListedAccess<ProjectRecord>,
  task: {
    get: (source, spaceId, id) => source.table('task').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('task').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('task').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('task'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('task'), spaceId).delete(id) },
  } satisfies ListedAccess<TaskRecord>,
  milestone: {
    get: (source, spaceId, id) => source.table('milestone').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('milestone').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('milestone').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('milestone'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('milestone'), spaceId).delete(id) },
  } satisfies ListedAccess<MilestoneRecord>,
  view: {
    get: (source, spaceId, id) => source.table('view').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('view').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('view').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('view'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('view'), spaceId).delete(id) },
  } satisfies ListedAccess<ViewRecord>,
  block: {
    get: (source, spaceId, id) => source.table('block').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('block').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('block').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('block'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('block'), spaceId).delete(id) },
  } satisfies ListedAccess<BlockRecord>,
  run: {
    get: (source, spaceId, id) => source.table('run').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('run').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('run').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('run'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('run'), spaceId).delete(id) },
  } satisfies ListedAccess<RunRecord>,
  schedule: {
    get: (source, spaceId, id) => source.table('schedule').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('schedule').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('schedule').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('schedule'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('schedule'), spaceId).delete(id) },
  } satisfies ListedAccess<ScheduleRecord>,
  automation: {
    get: (source, spaceId, id) => source.table('automation').get(scopedKey(spaceId, id)),
    rows: (source, spaceId?: string) => scopedValues(source.table('automation').entries(), spaceId),
    values: (source, spaceId?: string) => scopedValues(source.table('automation').entries(), spaceId),
    put: (tx, row) => { scopedTxTable(tx.table('automation'), row.spaceId).put(row.id, row) },
    remove: (tx, spaceId, id) => { scopedTxTable(tx.table('automation'), spaceId).delete(id) },
  } satisfies ListedAccess<AutomationRecord>,
  counter: {
    get: (source, spaceId, _id) => source.table('counter').get(spaceId),
    put: (tx, row) => { tx.table('counter').put(row.spaceId, row) },
  } satisfies Access<CounterRecord>,
}

/**
 * Serve a row as an entity: the row without its Space.
 * @param row - stored row.
 * @returns the entity with its id and revision.
 */
export function entityOf(row: Row): WorkspaceEntity {
  const { spaceId: _space, ...fields } = row
  return fields as WorkspaceEntity
}

/**
 * Build the adapter of one table. `where` fields are exact matches on the row; rows are served in id order.
 * @param domain - the open work domain.
 * @param access - table to serve.
 * @param visible - extra rule a row must satisfy for the viewer.
 * @param descriptor - optional declarative kind descriptor for human summaries and reference resolution.
 * @param serve - how a row is served; the row without its Space when omitted.
 * @returns the kind adapter.
 */
export function adapterOf<R extends Row>(
  domain: WorkDomain,
  access: ListedAccess<R>,
  visible: (row: R) => boolean = () => true,
  descriptor?: KindDescriptor,
  serve: (row: R) => WorkspaceEntity = entityOf,
): KindAdapter {
  const rows = (actor: WorkspaceActor): R[] =>
    access.values(domain, actor.spaceId).filter(row => row.spaceId === actor.spaceId && visible(row))
  return {
    ...(descriptor === undefined ? {} : { descriptor }),
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const where = Object.entries(filter.where ?? {})
      const matching = rows(actor)
        .filter(row => where.every(([field, value]) => JSON.stringify((row as Record<string, unknown>)[field]) === JSON.stringify(value)))
        .toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? matching : matching.filter(row => row.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return { items: page.map(serve), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id, actor) {
      const row = access.get(domain, actor.spaceId, id)
      return row !== undefined && row.spaceId === actor.spaceId && visible(row) ? serve(row) : undefined
    },
  }
}

/**
 * Resolve a user or model query string (raw ID, `orsus://<kind>/<id>` or legacy `dsh://<kind>/<id>` URI,
 * case-insensitive ID, exact title/name, or
 * substring match) against rows in one Space.
 * @param rows - candidate rows visible to the viewer.
 * @param kind - registered entity kind name.
 * @param query - raw query string.
 * @param titleOf - extracts the human-readable title or name from one row.
 * @param summarize - summarizes one entity into an {@link EntitySummary}.
 * @returns exact match, ambiguous candidate list, or none.
 */
export function resolveKindRef<R extends Row>(
  rows: readonly R[],
  kind: string,
  query: string,
  titleOf: (row: R) => string,
  summarize: (entity: WorkspaceEntity) => EntitySummary,
): EntityRefResolution {
  const raw = query.trim()
  if (raw === '') return { status: 'none' }
  const lowerRaw = raw.toLowerCase()
  const prefixes = [`orsus://${kind}/`, `cantilune://${kind}/`, `dsh://${kind}/`]
  const matchedPrefix = prefixes.find(prefix => lowerRaw.startsWith(prefix))
  const normalized = matchedPrefix !== undefined ? raw.slice(matchedPrefix.length).trim() : raw
  if (normalized === '') return { status: 'none' }
  const lower = normalized.toLowerCase()

  const exactId = rows.find(row => row.id === normalized) ?? rows.find(row => row.id.toLowerCase() === lower)
  if (exactId !== undefined) {
    return { status: 'exact', id: EntityId(exactId.id), summary: summarize(entityOf(exactId)) }
  }

  const exactTitles = rows.filter(row => titleOf(row).trim().toLowerCase() === lower)
  if (exactTitles.length === 1 && exactTitles[0] !== undefined) {
    return { status: 'exact', id: EntityId(exactTitles[0].id), summary: summarize(entityOf(exactTitles[0])) }
  }
  if (exactTitles.length > 1) {
    return {
      status: 'ambiguous',
      candidates: exactTitles.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarize(entityOf(row)) })),
    }
  }

  const partial = rows.filter(row => titleOf(row).toLowerCase().includes(lower))
  if (partial.length === 1 && partial[0] !== undefined) {
    return { status: 'exact', id: EntityId(partial[0].id), summary: summarize(entityOf(partial[0])) }
  }
  if (partial.length > 1) {
    return {
      status: 'ambiguous',
      candidates: partial.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarize(entityOf(row)) })),
    }
  }

  return { status: 'none' }
}

/**
 * The writes of one action, checked and applied together. Each write names the row as the plan saw it; if any row
 * changed since, nothing is written and the action is `invalid` with `work.changed`.
 */
export class Changes {
  private readonly checks: ((tx: WorkTx) => boolean)[] = []
  private readonly writes: ((tx: WorkTx) => void)[] = []
  private readonly staged: EntityPatch[] = []

  /** @param domain - the open work domain that applies the writes. */
  constructor(private readonly domain: WorkDomain) {}

  /**
   * Stage one row write and its patch.
   * @param kind - kind the patch names.
   * @param access - table of the row.
   * @param before - the row as planned, or undefined for a new row.
   * @param after - the row to store; its `rev` must be `before.rev + 1`, or 1 for a new row.
   * @returns this, for chaining.
   */
  put<R extends Row>(kind: string, access: Access<R>, before: R | undefined, after: R): this {
    this.quiet(access, before, after)
    this.staged.push({ kind, id: EntityId(after.id), rev: after.rev, op: 'put' })
    return this
  }

  /**
   * Stage the removal of one row. The patch carries the next revision, so an undo can tell later writes apart.
   * @param kind - kind the patch names.
   * @param access - table of the row.
   * @param before - the row as planned.
   * @returns this, for chaining.
   */
  removing<R extends Row>(kind: string, access: ListedAccess<R>, before: R): this {
    this.checks.push(tx => access.get(tx, before.spaceId, before.id)?.rev === before.rev)
    this.writes.push((tx) => { access.remove(tx, before.spaceId, before.id) })
    this.staged.push({ kind, id: EntityId(before.id), rev: before.rev + 1, op: 'drop' })
    return this
  }

  /**
   * Stage a write that no client reads, such as a counter.
   * @param access - table of the row.
   * @param before - the row as planned, or undefined for a new row.
   * @param after - the row to store.
   * @returns this, for chaining.
   */
  quiet<R extends Row>(access: Access<R>, before: R | undefined, after: R): this {
    this.checks.push(tx => access.get(tx, after.spaceId, after.id)?.rev === before?.rev)
    this.writes.push((tx) => { access.put(tx, after) })
    return this
  }

  /**
   * Write everything staged, or nothing.
   * @param value - value the action returns.
   * @returns the outcome with every patch.
   * @throws WorkspaceActionInvalid with `work.changed` when a row moved on after the plan.
   */
  async apply<R>(value: R): Promise<ApplyOutcome<R>> {
    const done = await this.domain.transaction((tx) => {
      if (!this.checks.every(check => check(tx))) return false
      for (const write of this.writes) write(tx)
      return true
    })
    if (!done) throw new WorkspaceActionInvalid({ key: 'work.changed' })
    return { value, patches: this.staged }
  }
}

/**
 * Read a row of the actor's Space.
 * @param domain - the open work domain.
 * @param access - table to read.
 * @param id - row id.
 * @param actor - acting member or agent.
 * @param missing - dictionary key of the failure when the row does not exist.
 * @returns the row.
 * @throws WorkspaceActionInvalid with `missing` when the row is absent or belongs to another Space.
 */
export function ownRow<R extends Row>(domain: WorkDomain, access: Access<R>, id: string, actor: WorkspaceActor, missing: string): R {
  const row = access.get(domain, actor.spaceId, id)
  if (row === undefined || row.spaceId !== actor.spaceId) throw new WorkspaceActionInvalid({ key: missing })
  return row
}

/**
 * All rows of a table in the actor's Space.
 * @param domain - the open work domain.
 * @param access - table to read.
 * @param actor - acting member or agent.
 * @returns the rows in id order.
 */
export function spaceRows<R extends Row>(domain: WorkDomain, access: ListedAccess<R>, actor: WorkspaceActor): R[] {
  return access.values(domain, actor.spaceId).filter(row => row.spaceId === actor.spaceId).toSorted((a, b) => a.id.localeCompare(b.id))
}

/**
 * Apply a patch to a row: values replace fields, and `null` removes a field unless it may hold `null`.
 * @param row - row before the patch.
 * @param patch - validated patch.
 * @param nullable - fields whose `null` is a stored value.
 * @returns the patched row.
 */
export function applyPatch<T extends object>(row: T, patch: object, nullable: readonly string[] = []): T {
  const merged = { ...Object.fromEntries(Object.entries(row)), ...patch }
  return Object.fromEntries(Object.entries(merged).filter(([field, value]) => value !== null || nullable.includes(field))) as T
}

const jsonValue = z.json()

/**
 * Check that a stored field value is plain JSON, as an action input must be.
 * @param value - value read from a row.
 * @returns the same value typed as JSON.
 * @throws ZodError when the value is not JSON, which a stored row never is.
 */
export function toJson(value: unknown): JsonValue {
  return jsonValue.parse(value)
}

/**
 * Read the fields of a row a patch touches, so the inverse patch can restore them.
 * @param row - row before the patch.
 * @param patch - the patch that will apply.
 * @returns a patch that sets every touched field back, with `null` for a field the row did not have.
 */
export function undoPatch(row: object, patch: object): Record<string, JsonValue> {
  const before = Object.fromEntries(Object.entries(row))
  return Object.fromEntries(Object.keys(patch).map(field => [field, toJson(before[field] ?? null)]))
}

/**
 * Rewrite rows outside an action, one checked write per Space, and announce each Space's patches. A Space whose rows
 * changed in the meantime is skipped.
 * @param workspace - workspace domain service announcing entity patches.
 * @param domain - the open work domain.
 * @param kind - kind the patches name.
 * @param access - table of the rows.
 * @param bySpace - the planned writes of each Space.
 * @returns number of rows written.
 */
export async function rewriteBySpace<R extends Row>(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  kind: string,
  access: Access<R>,
  bySpace: ReadonlyMap<string, readonly { readonly before: R; readonly after: R }[]>,
): Promise<number> {
  let updated = 0
  for (const [spaceId, entries] of bySpace) {
    const changes = new Changes(domain)
    for (const entry of entries) changes.put(kind, access, entry.before, entry.after)
    try {
      const outcome = await changes.apply(null)
      workspace.announce(spaceId, outcome.patches)
      updated += entries.length
    } catch (error: unknown) {
      if (!(error instanceof WorkspaceActionInvalid)) throw error
    }
  }
  return updated
}
