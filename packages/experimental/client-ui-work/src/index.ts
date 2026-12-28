/**
 * Host Loader entry: registers the read-only `work_task_board` kind on `workspaceDomain`. It serves the per-column
 * counts of the task board and one filtered page of one column per query, both under the same filter rule.
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {
  EntityFilter,
  EntityId,
  EntityPage,
  KindAdapter,
  WorkspaceActor,
  WorkspaceChange,
  WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

const BOARD_KIND = 'work_task_board'
const COUNTS_ENTITY_ID = 'counts' as EntityId
const TASK_STATUSES = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled'] as const
const DEFAULT_PAGE_SIZE = 50

/** Place of one row in the board's order, the order the task list uses: creation instant, creation day, then id. */
type Position = readonly [createdAt: number, created: number, id: string]

function toValueList(raw: JsonValue | undefined): readonly JsonValue[] {
  if (raw === undefined) return []
  return Array.isArray(raw) ? raw : [raw]
}

function numberOf(value: JsonValue | undefined): number {
  return typeof value === 'number' ? value : 0
}

function positionOf(row: WorkspaceEntity): Position {
  return [numberOf(row['createdAt']), numberOf(row['created']), row.id]
}

function comparePositions(a: Position, b: Position): number {
  return a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2], 'en', { numeric: true })
}

function scalarText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** Whether a row passes every filter group; an empty group keeps everything, and `none` matches an unset value. */
function matchesWhere(row: WorkspaceEntity, where: Readonly<Record<string, JsonValue>>): boolean {
  if (row['trashed'] === true || row['archived'] === true) return false
  const isAmong = (field: string, values: readonly unknown[]): boolean => {
    const wanted = toValueList(where[field])
    return wanted.length === 0 || values.some(value => wanted.some(one => (
      value === null || value === undefined || value === '' ? one === null || one === 'none' : scalarText(one) === scalarText(value)
    )))
  }
  const labels = Array.isArray(row['labels']) ? row['labels'] : []
  if (!isAmong('status', [row['status']]) || !isAmong('project', [row['project']])) return false
  if (!isAmong('assignee', [row['assignee']]) || !isAmong('prio', [row['prio']])) return false
  if (!isAmong('milestone', [row['milestone']])) return false
  if (toValueList(where['label']).length > 0 && (labels.length === 0 || !isAmong('label', labels))) return false
  const query = typeof where['q'] === 'string' ? where['q'].trim().toLowerCase() : ''
  const title = typeof row['title'] === 'string' ? row['title'] : ''
  return query === '' || `${row.id} ${title}`.toLowerCase().includes(query)
}

/** Order-independent part of a column stamp: FNV-1a of one row's id and revision. */
function rowStamp(row: WorkspaceEntity): number {
  let hash = 0x811c9dc5
  for (const char of `${row.id}:${row.rev}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
  return hash >>> 0
}

/**
 * Register the board kind once `workspaceDomain` is available. A failed task read, including a task kind that is not
 * registered yet, reaches the caller: the board never answers a failure with zero tasks.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['workspaceDomain'], (scope) => {
    const domain = scope.workspaceDomain
    const revisions = new Map<string, number>()
    const revOf = (spaceId: string): number => revisions.get(spaceId) ?? 1

    const tasksWhere = (where: Readonly<Record<string, JsonValue>>, actor: WorkspaceActor): WorkspaceEntity[] => {
      const rows: WorkspaceEntity[] = []
      let cursor: string | undefined
      do {
        const page = domain.query('task', cursor === undefined ? {} : { cursor }, actor)
        for (const row of page.items) if (matchesWhere(row, where)) rows.push(row)
        cursor = page.nextCursor ?? undefined
      } while (cursor !== undefined)
      return rows
    }

    const countsEntity = (where: Readonly<Record<string, JsonValue>>, actor: WorkspaceActor): WorkspaceEntity => {
      const counts: Record<string, number> = {}
      const stamps: Record<string, number> = {}
      for (const status of TASK_STATUSES) { counts[status] = 0; stamps[status] = 0 }
      let total = 0
      for (const row of tasksWhere(where, actor)) {
        const status = row['status']
        if (typeof status !== 'string' || counts[status] === undefined) continue
        counts[status] += 1
        stamps[status] = ((stamps[status] ?? 0) + rowStamp(row)) >>> 0
        total += 1
      }
      return { id: COUNTS_ENTITY_ID, rev: revOf(actor.spaceId), counts, stamps, total }
    }

    // One page of one column; the cursor is the position of the last row served, which may be gone by now.
    const columnPage = (column: string, filter: EntityFilter, actor: WorkspaceActor): EntityPage => {
      const rows = tasksWhere(filter.where ?? {}, actor)
        .filter(row => row['status'] === column)
        .map(row => ({ row, position: positionOf(row) }))
        .sort((a, b) => comparePositions(a.position, b.position))
      const after = filter.cursor === undefined ? undefined : JSON.parse(filter.cursor) as Position
      const rest = after === undefined ? rows : rows.filter(entry => comparePositions(entry.position, after) > 0)
      const page = rest.slice(0, filter.limit ?? DEFAULT_PAGE_SIZE)
      const last = page.at(-1)
      return {
        items: page.map(entry => entry.row),
        nextCursor: last !== undefined && page.length < rest.length ? JSON.stringify(last.position) : null,
      }
    }

    const adapter: KindAdapter = {
      internal: true,
      list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
        const column = filter.where?.['column']
        return typeof column === 'string'
          ? columnPage(column, filter, actor)
          : { items: [countsEntity(filter.where ?? {}, actor)], nextCursor: null }
      },
      get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
        return id === COUNTS_ENTITY_ID ? countsEntity({}, actor) : undefined
      },
    }
    scope.effect(() => domain.registerKind(BOARD_KIND, adapter), 'client-ui-work: work_task_board kind')
    scope.effect(
      () => domain.watch((change: WorkspaceChange) => {
        if (change.beat === true || !change.patches.some(patch => patch.kind === 'task')) return
        const nextRev = revOf(change.spaceId) + 1
        revisions.set(change.spaceId, nextRev)
        domain.announce(change.spaceId, [{ kind: BOARD_KIND, id: COUNTS_ENTITY_ID, rev: nextRev, op: 'put' }])
      }),
      'client-ui-work: work_task_board watcher',
    )
  })
}
