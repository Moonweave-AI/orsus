/** Exact, permission-filtered task output versions for current and historical presentation. */
import type { RunArtifactRecord } from './run-resources.ts'

/** One readable output version; acceptance belongs to the selected evidence, not its working head. */
export interface TaskOutputView {
  readonly taskId: string
  readonly spaceId: string
  readonly pageId: string
  readonly revisionId: string
  readonly title: string
  readonly kind: RunArtifactRecord['kind']
  readonly selected: boolean
  readonly accepted: boolean
  readonly submittedAt: string
  readonly workingCopyChanged: boolean
}

/** A bounded history of exact output versions, excluding the current selection. */
export interface TaskOutputHistoryPage {
  readonly items: readonly TaskOutputView[]
  readonly nextCursor: string | null
}

/**
 * Group repeated registrations of a version without merging different revisions.
 * @param items - already authorized output versions from immutable candidates and historical receipts.
 * @returns stable version rows with accumulated selection and approval facts.
 */
export function distinctTaskOutputs(items: readonly TaskOutputView[]): TaskOutputView[] {
  const rows = new Map<string, TaskOutputView>()
  for (const item of items) {
    const key = JSON.stringify([item.taskId, item.spaceId, item.pageId, item.revisionId])
    const previous = rows.get(key)
    rows.set(key, previous === undefined ? item : { ...previous,
      selected: previous.selected || item.selected,
      accepted: previous.accepted || item.accepted,
      submittedAt: previous.submittedAt > item.submittedAt ? previous.submittedAt : item.submittedAt })
  }
  return [...rows.values()].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)
    || a.pageId.localeCompare(b.pageId) || a.revisionId.localeCompare(b.revisionId))
}
