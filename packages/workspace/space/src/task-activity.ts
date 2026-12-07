/**
 * Per-task activity: audit rows, attempts, and comments merged into one newest-first list.
 * @module @moonweaveai/cantilune-space/src/task-activity
 */

/** One entry of a task's activity. `id` is unique within the task and serves as the pagination cursor. */
export type TaskActivityItem =
  | {
    readonly kind: 'audit'
    readonly id: string
    readonly at: string
    readonly actorId: string
    readonly action: string
    readonly detail: string
    readonly result: 'applied' | 'pending' | 'denied' | 'refused' | 'undone'
    readonly allowedBy: string | null
    readonly source: 'ui' | 'agent' | 'system' | null
  }
  | {
    readonly kind: 'run'
    readonly id: string
    readonly at: string
    readonly runId: string
    readonly attempt: number
    readonly phase: string
    readonly ownerPrincipalId: string
    readonly failure: { readonly code: string; readonly message: string } | null
  }
  | {
    readonly kind: 'comment'
    readonly id: string
    readonly at: string
    readonly authorId: string
    readonly body: string
    readonly resolved: boolean
  }

/** One page of a task's activity. */
export interface TaskActivityPage {
  readonly items: readonly TaskActivityItem[]
  /** Id of the first entry of the next page, or null at the end. */
  readonly nextCursor: string | null
}

/**
 * Merge activity sources, newest first.
 * @param items - entries from every source, in any order.
 * @param limit - page size, at least 1.
 * @param cursor - `nextCursor` of the previous page, or null for the first page.
 * @returns the page that starts at the cursor entry. An unknown cursor starts from the newest entry.
 */
export function pageTaskActivity(items: readonly TaskActivityItem[], limit: number, cursor: string | null): TaskActivityPage {
  const sorted = items.toSorted((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  const start = Math.max(0, sorted.findIndex(item => item.id === cursor))
  return { items: sorted.slice(start, start + limit), nextCursor: sorted[start + limit]?.id ?? null }
}
