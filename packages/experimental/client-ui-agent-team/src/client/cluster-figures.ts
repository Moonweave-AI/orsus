/**
 * Figures on top of the Agent cluster page, computed only from recorded runs.
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/cluster-figures
 */

import type { OrgRunRecord } from './org-swarm-store.ts'

/** Days the picture of finished runs covers. */
export const CLUSTER_FIGURE_DAYS = 14
/** Rows of the time list; with more agents the last row joins the rest. */
const TIME_ROWS = 3

/** Runs finished on one local day. */
export interface ClusterDayCount {
  /** Local midnight in epoch milliseconds. */
  readonly day: number
  /** Runs that ended on that day with status done. */
  readonly count: number
}

/** The figures of the page; a quantity without any record is absent. */
export interface ClusterFigureData {
  /** Runs finished in the last fourteen days, with every day since the first record, oldest first. */
  readonly finished?: { readonly total: number; readonly days: readonly ClusterDayCount[] } | undefined
  /** Recorded run time of today by agent, largest first; `id` is absent for the joined rest. */
  readonly time?: {
    readonly ms: number
    /** Agents with recorded time today. */
    readonly agents: number
    readonly parts: readonly { readonly id?: string | undefined; readonly ms: number }[]
  } | undefined
  /** Files of the runs that ended today; line counts are absent unless every file of those runs is listed with them. */
  readonly files?: { readonly count: number; readonly added?: number | undefined; readonly deleted?: number | undefined } | undefined
}

/** Local midnight some whole days before an instant. */
function midnight(at: number, back = 0): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - back)
  return date.getTime()
}

const endOf = (run: OrgRunRecord): number | undefined => run.result?.endedAt ?? run.endedAt

/** Line total over listed files; absent when no file states it. */
function lines(files: readonly { readonly added?: number; readonly deleted?: number }[], side: 'added' | 'deleted'): number | undefined {
  const known = files.flatMap(file => file[side] === undefined ? [] : [file[side]])
  return known.length === 0 ? undefined : known.reduce((sum, value) => sum + value, 0)
}

/** Count the changed files of ended runs; a path that several runs changed counts once. */
function changedFiles(runs: readonly OrgRunRecord[]): ClusterFigureData['files'] {
  const listed = runs.flatMap(run => run.result?.files ?? [])
  const unlisted = runs.reduce((sum, run) => sum + Math.max(0, (run.result?.filesTotal ?? 0) - (run.result?.files?.length ?? 0)), 0)
  const count = new Set(listed.map(file => file.path)).size + unlisted
  if (count === 0) return undefined
  if (unlisted > 0) return { count }
  return { count, added: lines(listed, 'added'), deleted: lines(listed, 'deleted') }
}

/**
 * Compute the figures of the page.
 * @param runs - recorded agent runs within the page's scope.
 * @param now - present instant.
 * @returns every quantity that has a record.
 */
export function clusterFigures(runs: readonly OrgRunRecord[], now: number): ClusterFigureData {
  const today = midnight(now)
  const ended = runs.flatMap((run) => {
    const at = endOf(run)
    return at === undefined || at > now ? [] : [{ run, at }]
  })
  const endedToday = ended.filter(entry => entry.at >= today)

  const done = ended.filter(entry => entry.run.status === 'done' || entry.run.status === 'succeeded')
  const starts = Array.from({ length: CLUSTER_FIGURE_DAYS }, (_, index) => midnight(now, CLUSTER_FIGURE_DAYS - 1 - index))
  const first = Math.min(...done.map(entry => entry.at))
  const days = starts.flatMap((day, index) => {
    const end = starts[index + 1] ?? Infinity
    return end <= first ? [] : [{ day, count: done.filter(entry => entry.at >= day && entry.at < end).length }]
  })
  const finishedTotal = days.reduce((sum, day) => sum + day.count, 0)
  const finished = finishedTotal === 0 ? undefined : { total: finishedTotal, days }

  const byAgent = new Map<string, number>()
  for (const { run, at } of endedToday) {
    if (run.startedAt === undefined || run.startedAt >= at) continue
    byAgent.set(run.agent, (byAgent.get(run.agent) ?? 0) + at - Math.max(run.startedAt, today))
  }
  const ranked = [...byAgent].map(([id, ms]) => ({ id, ms })).sort((a, b) => b.ms - a.ms)
  const total = ranked.reduce((sum, part) => sum + part.ms, 0)
  const parts = ranked.length <= TIME_ROWS
    ? ranked
    : [...ranked.slice(0, TIME_ROWS - 1), { ms: ranked.slice(TIME_ROWS - 1).reduce((sum, part) => sum + part.ms, 0) }]
  const time = total === 0 ? undefined : { ms: total, agents: ranked.length, parts }

  return { finished, time, files: changedFiles(endedToday.map(entry => entry.run)) }
}
