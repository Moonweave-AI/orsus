/**
 * Outcome facts of a task attempt: changed-line counts per output page and a check-report summary.
 * @module @moonweaveai/cantilune-space/src/task-outcome
 */

import { diffLines } from 'diff'

/** Changed lines of one output revision against its baseline. */
export interface LineChangeCounts {
  readonly added: number
  readonly removed: number
}

/**
 * Count the lines an output revision added and removed.
 * @param before - baseline text, or null when the page had no earlier revision or its text is not stored.
 * @param after - output text, or null for a file whose bytes are not text.
 * @returns line counts; a null side counts as empty, so a new page reports only additions and a binary output reports none.
 */
export function countLineChanges(before: string | null, after: string | null): LineChangeCounts {
  if (after === null) return { added: 0, removed: 0 }
  let added = 0
  let removed = 0
  for (const part of diffLines(before ?? '', after)) {
    if (part.added) added += part.count
    else if (part.removed) removed += part.count
  }
  return { added, removed }
}

/** One check failure recorded for an attempt. */
export interface CheckFact {
  readonly code: string
  readonly message: string
  readonly createdAt: string
}

/** Check-report summary of an attempt. */
export interface CheckSummary {
  readonly total: number
  /** Failure count by check code, most frequent first. */
  readonly byCode: readonly { readonly code: string; readonly count: number }[]
  /** Most recent report, or null when none was recorded. */
  readonly latest: CheckFact | null
}

/**
 * Summarize the check reports of one attempt.
 * @param reports - reports in any order.
 * @returns totals, counts by code, and the newest report.
 */
export function summarizeChecks(reports: readonly CheckFact[]): CheckSummary {
  const counts = new Map<string, number>()
  for (const report of reports) counts.set(report.code, (counts.get(report.code) ?? 0) + 1)
  const latest = reports.reduce<CheckFact | null>((best,
    report) => best === null || report.createdAt > best.createdAt ? report : best, null)
  return {
    total: reports.length,
    byCode: [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    latest,
  }
}

/** Facts shown on a finished or submitted task attempt. */
export interface TaskOutcomeFacts {
  readonly taskId: string
  /** Attempt the facts describe, or null when the task has no attempt. */
  readonly runId: string | null
  readonly outputs: readonly {
    readonly pageId: string
    readonly revisionId: string
    readonly title: string
    readonly added: number
    readonly removed: number
    /** True when the output has no stored text, so no line counts exist. */
    readonly binary: boolean
  }[]
  readonly checks: CheckSummary
}
