/** What a reload shows after a calendar write did not complete normally. */

import type { PlannerBlock, PlannerView } from './types.ts'

/** Stored times of one calendar entry, as texts; null where nothing is stored. */
export interface StoredInterval {
  readonly start: string | null
  readonly end: string | null
}

/** One interrupted calendar write to compare with the next successful load. */
export interface ScheduleCheck {
  /** `block` names a time block id; `task` names a task page id. */
  readonly target: 'block' | 'task'
  /** Id of the written entry. */
  readonly id: string
  /** Times shown before the write. */
  readonly before: StoredInterval
  /** Times the write asked for, in epoch milliseconds. */
  readonly wanted: { readonly start: number; readonly end: number }
}

/** `unconfirmed` means no load has answered since the write. */
export type ScheduleOutcome = 'schedule.reverted' | 'schedule.savedAfterError' | 'schedule.differs' | 'schedule.unconfirmed'

const instant = (text: string | null): number | null => text === null ? null : Date.parse(text)

function stored(check: ScheduleCheck, view: PlannerView, blocks: readonly PlannerBlock[]): StoredInterval | undefined {
  const block = check.target === 'block' ? blocks.find(row => row.id === check.id)
    : view.personalTaskBlocks === true ? blocks.find(row => row.taskId === check.id && row.kind === 'task') : undefined
  if (block !== undefined) return block
  if (check.target === 'block') return undefined
  const task = view.tasks.find(row => row.id === check.id)
  return task === undefined ? undefined : { start: task.startText, end: task.endText }
}

/**
 * Compare a fresh load with the times before the write and the times it asked for.
 * @param check - the interrupted write.
 * @param view - freshly loaded Planner view.
 * @param blocks - freshly loaded time blocks.
 * @returns whether the stored times are the previous ones, the requested ones, or neither. A missing entry is neither.
 */
export function scheduleOutcome(
  check: ScheduleCheck, view: PlannerView, blocks: readonly PlannerBlock[],
): Exclude<ScheduleOutcome, 'schedule.unconfirmed'> {
  const found = stored(check, view, blocks)
  if (found === undefined) return 'schedule.differs'
  const start = instant(found.start)
  const end = instant(found.end)
  if (start === check.wanted.start && end === check.wanted.end) return 'schedule.savedAfterError'
  return start === instant(check.before.start) && end === instant(check.before.end) ? 'schedule.reverted' : 'schedule.differs'
}
