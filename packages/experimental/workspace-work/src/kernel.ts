/**
 * Shared machinery of the work kinds: reading a kind page, staging a checked multi-row write, and turning rows into
 * entities.
 * @module @moonweaveai/dsh-experimental-workspace-work/kernel
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import {
  WorkspaceActionInvalid, EntityId,
  type ApplyOutcome, type EntityFilter, type EntityPage, type EntityPatch, type EntityRefResolution, type EntitySummary,
  type KindAdapter, type KindDescriptor, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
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

/** Reads and staged writes of one table, so helpers stay generic over the six tables without unsafe casts. */
export interface Access<R extends Row> {
  /** Read one row from the domain or from a transaction. */
  get(source: WorkDomain | WorkTx, id: string): R | undefined
  /** Stage a full replacement of one row. */
  put(tx: WorkTx, row: R): void
}

/** Access to a table that clients list and rows can leave. */
export interface ListedAccess<R extends Row> extends Access<R> {
  /** Snapshot of every row. */
  rows(source: WorkDomain | WorkTx): R[]
  /** Stage the removal of one row. */
  remove(tx: WorkTx, id: string): void
}

/** Access to every table of the work domain. */
export const ACCESS = {
  project: {
    get: (source, id) => source.table('project').get(id),
    rows: source => [...source.table('project').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('project').put(row.id, row) },
    remove: (tx, id) => { tx.table('project').delete(id) },
  } satisfies ListedAccess<ProjectRecord>,
  task: {
    get: (source, id) => source.table('task').get(id),
    rows: source => [...source.table('task').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('task').put(row.id, row) },
    remove: (tx, id) => { tx.table('task').delete(id) },
  } satisfies ListedAccess<TaskRecord>,
  milestone: {
    get: (source, id) => source.table('milestone').get(id),
    rows: source => [...source.table('milestone').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('milestone').put(row.id, row) },
    remove: (tx, id) => { tx.table('milestone').delete(id) },
  } satisfies ListedAccess<MilestoneRecord>,
  view: {
    get: (source, id) => source.table('view').get(id),
    rows: source => [...source.table('view').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('view').put(row.id, row) },
    remove: (tx, id) => { tx.table('view').delete(id) },
  } satisfies ListedAccess<ViewRecord>,
  block: {
    get: (source, id) => source.table('block').get(id),
    rows: source => [...source.table('block').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('block').put(row.id, row) },
    remove: (tx, id) => { tx.table('block').delete(id) },
  } satisfies ListedAccess<BlockRecord>,
  run: {
    get: (source, id) => source.table('run').get(id),
    rows: source => [...source.table('run').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('run').put(row.id, row) },
    remove: (tx, id) => { tx.table('run').delete(id) },
  } satisfies ListedAccess<RunRecord>,
  schedule: {
    get: (source, id) => source.table('schedule').get(id),
    rows: source => [...source.table('schedule').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('schedule').put(row.id, row) },
    remove: (tx, id) => { tx.table('schedule').delete(id) },
  } satisfies ListedAccess<ScheduleRecord>,
  automation: {
    get: (source, id) => source.table('automation').get(id),
    rows: source => [...source.table('automation').entries()].map(([, row]) => row),
    put: (tx, row) => { tx.table('automation').put(row.id, row) },
    remove: (tx, id) => { tx.table('automation').delete(id) },
  } satisfies ListedAccess<AutomationRecord>,
  counter: {
    get: (source, id) => source.table('counter').get(id),
    put: (tx, row) => { tx.table('counter').put(row.id, row) },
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
 * @returns the kind adapter.
 */
export function adapterOf<R extends Row>(
  domain: WorkDomain,
  access: ListedAccess<R>,
  visible: (row: R) => boolean = () => true,
  descriptor?: KindDescriptor,
): KindAdapter {
  const rows = (actor: WorkspaceActor): R[] => access.rows(domain).filter(row => row.spaceId === actor.spaceId && visible(row))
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
      return { items: page.map(entityOf), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id, actor) {
      const row = access.get(domain, id)
      return row !== undefined && row.spaceId === actor.spaceId && visible(row) ? entityOf(row) : undefined
    },
  }
}

/**
 * Resolve a user or model query string (raw ID, `dsh://<kind>/<id>` URI, case-insensitive ID, exact title/name, or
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
  const uriPrefix = `dsh://${kind}/`
  const normalized = raw.toLowerCase().startsWith(uriPrefix) ? raw.slice(uriPrefix.length).trim() : raw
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
    this.checks.push(tx => access.get(tx, before.id)?.rev === before.rev)
    this.writes.push((tx) => { access.remove(tx, before.id) })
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
    this.checks.push(tx => access.get(tx, after.id)?.rev === before?.rev)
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
  const row = access.get(domain, id)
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
  return access.rows(domain).filter(row => row.spaceId === actor.spaceId).toSorted((a, b) => a.id.localeCompare(b.id))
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
