/**
 * Figures of the last seven days on Home, computed only from recorded runs, decisions, and tasks.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/figures
 */

import { weekFigure, type WeekFigure } from '@moonweaveai/orsus-client-ui-primitives'
import type { HomeWorkspaceSlices } from './workspace-types.ts'

/** The figures Home can show; a quantity without any record is absent. */
export interface HomeFigures {
  /** Runs agents finished. */
  readonly finished?: WeekFigure | undefined
  /** Milliseconds agents worked in ended runs. */
  readonly worked?: WeekFigure | undefined
  /** Tasks set to done. */
  readonly tasks?: WeekFigure | undefined
  /** Milliseconds the member typically took to answer a request; the days without an answer are left out. */
  readonly answer?: WeekFigure | undefined
}

const numberOf = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

/**
 * Compute the figures of the last seven days.
 * @param slices - live workspace rows.
 * @param viewer - person id of the member who looks at Home.
 * @param now - present instant.
 * @returns every quantity that has a record in the last fourteen days.
 */
export function homeFigures(slices: Pick<HomeWorkspaceSlices, 'runs' | 'tasks' | 'inbox'>, viewer: string, now: number): HomeFigures {
  const ended = slices.runs.flatMap((run) => {
    const result = run['result']
    const at = result !== null && typeof result === 'object' && 'endedAt' in result ? numberOf(result.endedAt) : undefined
    const startedAt = numberOf(run['startedAt'])
    if (at === undefined) return []
    return [{ at, done: run['status'] === 'done', amount: startedAt === undefined || startedAt > at ? undefined : at - startedAt }]
  })
  const done = slices.tasks.flatMap((task) => {
    const at = numberOf(task['completedAt'])
    return at === undefined || task['trashed'] === true ? [] : [{ at, amount: 1 }]
  })
  const answers = slices.inbox.flatMap(item => (
    item.decidedAt === undefined || item.decidedBy !== viewer || item.at > item.decidedAt
      ? []
      : [{ at: item.decidedAt, amount: item.decidedAt - item.at }]
  ))
  return {
    finished: weekFigure(ended.filter(run => run.done).map(run => ({ at: run.at, amount: 1 })), now, 'sum'),
    worked: weekFigure(ended.flatMap(run => run.amount === undefined ? [] : [{ at: run.at, amount: run.amount }]), now, 'sum'),
    tasks: weekFigure(done, now, 'sum'),
    answer: weekFigure(answers, now, 'median'),
  }
}
