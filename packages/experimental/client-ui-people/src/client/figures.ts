/**
 * Recorded figures, recent work, and files for Org & agents and individual member pages.
 * Follows the exact 7-day / 14-day window rules of Home figures without inventing or padding unrecorded values.
 * @module @moonweaveai/orsus-experimental-client-ui-people/client/figures
 */

import { figureDays, weekFigure, type DayAmount, type WeekFigure } from '@moonweaveai/orsus-client-ui-primitives'
import type { PersonEntity } from './types.ts'

/** Fourteen-day finished-run count and daily series for one agent row in the org chart. */
export interface AgentRunSpark {
  /** Total finished runs recorded in the last fourteen days. */
  readonly total: number
  /** Daily finished runs from the agent's first recorded run onward inside the fourteen-day window. */
  readonly days: readonly DayAmount[]
}

/** Recorded figures for one agent or person; any quantity without a record in the last fourteen days is omitted. */
export interface MemberFigures {
  /** Runs finished in the last seven days. */
  readonly finished?: WeekFigure | undefined
  /** Milliseconds worked across ended runs in the last seven days. */
  readonly worked?: WeekFigure | undefined
  /** Tasks marked done in the last seven days. */
  readonly tasks?: WeekFigure | undefined
  /** Median milliseconds taken to answer Inbox items in the last seven days. */
  readonly answer?: WeekFigure | undefined
}

/** Workspace slices consulted for org and member figures, work, and files. */
export interface PeopleDataSlices {
  readonly runs?: readonly Record<string, unknown>[] | undefined
  readonly tasks?: readonly Record<string, unknown>[] | undefined
  readonly inbox?: readonly Record<string, unknown>[] | undefined
  readonly files?: readonly Record<string, unknown>[] | undefined
  readonly docs?: readonly Record<string, unknown>[] | undefined
}

/** One recorded work row shown on a person or agent page. */
export interface MemberWorkRow {
  readonly id: string
  readonly kind: 'run' | 'task' | 'decision'
  readonly title: string
  readonly status: string
  readonly at?: number | undefined
  readonly durationMs?: number | undefined
  readonly filesChanged?: number | undefined
  readonly taskKey?: string | undefined
  readonly sessionId?: string | undefined
}

/** One recorded file or document touched or owned by a person or agent. */
export interface MemberFileRow {
  readonly id: string
  readonly entityKind: 'file' | 'doc' | 'path'
  readonly name: string
  readonly size?: number | undefined
  readonly added?: number | undefined
  readonly deleted?: number | undefined
  readonly at?: number | undefined
}

const numberOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const stringOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

function readEndedRun(run: Record<string, unknown>): {
  readonly agent: string | undefined
  readonly at: number
  readonly done: boolean
  readonly durationMs: number | undefined
} | undefined {
  const result = run['result']
  const at = result !== null && typeof result === 'object' && 'endedAt' in result
    ? numberOf((result as Record<string, unknown>)['endedAt'])
    : undefined
  if (at === undefined) return undefined
  const startedAt = numberOf(run['startedAt'])
  return {
    agent: stringOf(run['agent']),
    at,
    done: run['status'] === 'done',
    durationMs: startedAt === undefined || startedAt > at ? undefined : at - startedAt,
  }
}

/**
 * Compute organization-wide finished runs over the last seven days with a fourteen-day daily series.
 * @param runs - recorded workspace run rows.
 * @param now - present instant in epoch milliseconds.
 * @returns the figure, or `undefined` when no finished run was recorded in the last fourteen days.
 */
export function orgFinishedRunsFigure(
  runs: readonly Record<string, unknown>[] | undefined,
  now: number,
): WeekFigure | undefined {
  if (runs === undefined || runs.length === 0) return undefined
  const finished = runs.flatMap((run) => {
    const ended = readEndedRun(run)
    return ended === undefined || !ended.done ? [] : [{ at: ended.at, amount: 1 }]
  })
  return weekFigure(finished, now, 'sum')
}

/**
 * Compute fourteen-day finished run sparklines keyed by agent id.
 * Agents without any finished run in the last fourteen days are omitted.
 * @param runs - recorded workspace run rows.
 * @param now - present instant in epoch milliseconds.
 * @returns map from agent id to fourteen-day total and daily amounts.
 */
export function agentRunSparksByAgent(
  runs: readonly Record<string, unknown>[] | undefined,
  now: number,
): ReadonlyMap<string, AgentRunSpark> {
  const out = new Map<string, AgentRunSpark>()
  if (runs === undefined || runs.length === 0) return out
  const starts = figureDays(now)
  const from = starts[0] ?? now
  const byAgent = new Map<string, number[]>()
  for (const run of runs) {
    const ended = readEndedRun(run)
    if (ended === undefined || !ended.done || ended.agent === undefined || ended.at > now) continue
    const list = byAgent.get(ended.agent)
    if (list === undefined) byAgent.set(ended.agent, [ended.at])
    else list.push(ended.at)
  }
  for (const [agentId, known] of byAgent) {
    const recent = known.filter(at => at >= from)
    if (recent.length === 0) continue
    const first = Math.min(...known)
    const days = starts.flatMap((day, index) => {
      const end = starts[index + 1] ?? Infinity
      if (end <= first) return []
      const count = recent.filter(at => at >= day && at < end).length
      return [{ day, value: count }]
    })
    out.set(agentId, { total: recent.length, days })
  }
  return out
}

/**
 * Compute recorded seven-day figures for a single agent or person.
 * @param slices - live workspace slices.
 * @param person - target agent or human member.
 * @param now - present instant in epoch milliseconds.
 * @returns recorded figures; unrecorded quantities are omitted.
 */
export function memberFigures(slices: PeopleDataSlices, person: PersonEntity, now: number): MemberFigures {
  const ended = (slices.runs ?? []).flatMap((run) => {
    const item = readEndedRun(run)
    return item === undefined || item.agent !== person.id ? [] : [item]
  })
  const doneTasks = (slices.tasks ?? []).flatMap((task) => {
    const at = numberOf(task['completedAt'])
    if (at === undefined || task['trashed'] === true) return []
    const assignee = stringOf(task['assignee'])
    const lastBy = stringOf(task['lastBy'])
    return assignee === person.id || lastBy === person.id ? [{ at, amount: 1 }] : []
  })
  const answers = (slices.inbox ?? []).flatMap((item) => {
    const decidedAt = numberOf(item['decidedAt'])
    const askedAt = numberOf(item['at']) ?? numberOf(item['createdAt'])
    const decidedBy = stringOf(item['decidedBy'])
    if (decidedAt === undefined || askedAt === undefined || decidedBy !== person.id || askedAt > decidedAt) return []
    return [{ at: decidedAt, amount: decidedAt - askedAt }]
  })
  return {
    finished: weekFigure(ended.filter(run => run.done).map(run => ({ at: run.at, amount: 1 })), now, 'sum'),
    worked: weekFigure(
      ended.flatMap(run => run.durationMs === undefined ? [] : [{ at: run.at, amount: run.durationMs }]),
      now,
      'sum',
    ),
    tasks: weekFigure(doneTasks, now, 'sum'),
    answer: weekFigure(answers, now, 'median'),
  }
}

const MAX_RECENT_ITEMS = 8

/**
 * List the newest recorded runs, tasks, and decisions of one agent or person.
 * @param slices - live workspace slices.
 * @param person - target agent or human member.
 * @returns newest work items, or an empty array when none are recorded.
 */
export function memberRecentWork(slices: PeopleDataSlices, person: PersonEntity): readonly MemberWorkRow[] {
  const rows: MemberWorkRow[] = []
  const linkedTasks = new Set<string>()
  for (const run of slices.runs ?? []) {
    if (stringOf(run['agent']) !== person.id) continue
    const id = stringOf(run['id'])
    const title = stringOf(run['title'])
    if (id === undefined || title === undefined) continue
    const status = stringOf(run['status']) ?? 'planned'
    const startedAt = numberOf(run['startedAt'])
    const result = run['result'] !== null && typeof run['result'] === 'object'
      ? run['result'] as Record<string, unknown>
      : undefined
    const endedAt = result === undefined ? undefined : numberOf(result['endedAt'])
    const filesArr = result !== undefined && Array.isArray(result['files']) ? result['files'] : undefined
    const filesChanged = (result === undefined ? undefined : numberOf(result['filesTotal'])) ?? filesArr?.length
    const taskKey = stringOf(run['task'])
    if (taskKey !== undefined) linkedTasks.add(taskKey)
    const sessionId = stringOf(run['session'])
    rows.push({
      id: `run:${id}`,
      kind: 'run',
      title,
      status,
      at: endedAt ?? startedAt,
      durationMs: startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt ? endedAt - startedAt : undefined,
      ...(filesChanged !== undefined && filesChanged > 0 ? { filesChanged } : {}),
      ...(taskKey === undefined ? {} : { taskKey }),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  for (const task of slices.tasks ?? []) {
    if (task['trashed'] === true || task['archived'] === true || task['status'] === 'canceled') continue
    const id = stringOf(task['id'])
    const title = stringOf(task['title'])
    if (id === undefined || title === undefined || linkedTasks.has(id)) continue
    const assignee = stringOf(task['assignee'])
    const lastBy = stringOf(task['lastBy'])
    if (assignee !== person.id && !(person.kind === 'human' && lastBy === person.id)) continue
    rows.push({
      id: `task:${id}`,
      kind: 'task',
      title,
      status: stringOf(task['status']) ?? 'todo',
      at: numberOf(task['completedAt']) ?? numberOf(task['createdAt']),
      taskKey: id,
      ...(stringOf(task['sessionId']) === undefined ? {} : { sessionId: stringOf(task['sessionId']) }),
    })
  }
  if (person.kind === 'human') {
    for (const item of slices.inbox ?? []) {
      if (stringOf(item['decidedBy']) !== person.id) continue
      const id = stringOf(item['id'])
      const title = stringOf(item['title'])
      const decidedAt = numberOf(item['decidedAt'])
      if (id === undefined || title === undefined || decidedAt === undefined) continue
      rows.push({
        id: `inbox:${id}`,
        kind: 'decision',
        title,
        status: stringOf(item['status']) ?? 'answered',
        at: decidedAt,
      })
    }
  }
  return rows
    .toSorted((left, right) => (right.at ?? 0) - (left.at ?? 0))
    .slice(0, MAX_RECENT_ITEMS)
}

/**
 * List the newest recorded workspace files, Space documents, and run file diffs touched by one agent or person.
 * @param slices - live workspace slices.
 * @param person - target agent or human member.
 * @returns deduplicated file rows, newest first.
 */
export function memberFiles(slices: PeopleDataSlices, person: PersonEntity): readonly MemberFileRow[] {
  const rows: MemberFileRow[] = []
  const seenNames = new Set<string>()
  for (const file of slices.files ?? []) {
    if (file['kind'] === 'folder' || file['trashed'] === true) continue
    const written = file['written'] !== null && typeof file['written'] === 'object'
      ? file['written'] as Record<string, unknown>
      : undefined
    const owner = stringOf(file['by']) ?? stringOf(file['writing']) ?? (written === undefined ? undefined : stringOf(written['by']))
    if (owner !== person.id) continue
    const id = stringOf(file['id'])
    const name = stringOf(file['name'])
    if (id === undefined || name === undefined) continue
    seenNames.add(name.toLowerCase())
    rows.push({
      id,
      entityKind: 'file',
      name,
      size: numberOf(file['size']),
      at: numberOf(file['mod']),
    })
  }
  for (const doc of slices.docs ?? []) {
    if (doc['trashed'] === true) continue
    const touches = [doc['agent'], doc['owner'], doc['updatedBy'], doc['createdBy']].some(val => stringOf(val) === person.id)
    if (!touches) continue
    const id = stringOf(doc['id'])
    const title = stringOf(doc['title'])
    if (id === undefined || title === undefined || seenNames.has(title.toLowerCase())) continue
    seenNames.add(title.toLowerCase())
    rows.push({
      id,
      entityKind: 'doc',
      name: title,
      at: numberOf(doc['updatedAt']) ?? numberOf(doc['rev']),
    })
  }
  const runPaths = new Map<string, MemberFileRow>()
  for (const run of slices.runs ?? []) {
    if (stringOf(run['agent']) !== person.id) continue
    const result = run['result'] !== null && typeof run['result'] === 'object'
      ? run['result'] as Record<string, unknown>
      : undefined
    if (result === undefined || !Array.isArray(result['files'])) continue
    const endedAt = numberOf(result['endedAt']) ?? numberOf(run['startedAt'])
    for (const raw of result['files']) {
      if (raw === null || typeof raw !== 'object') continue
      const rec = raw as Record<string, unknown>
      const path = stringOf(rec['path'])
      if (path === undefined) continue
      const base = path.split('/').at(-1)?.toLowerCase() ?? path.toLowerCase()
      if (seenNames.has(path.toLowerCase()) || seenNames.has(base)) continue
      const prev = runPaths.get(path)
      if (prev !== undefined && (prev.at ?? 0) >= (endedAt ?? 0)) continue
      runPaths.set(path, {
        id: `path:${path}`,
        entityKind: 'path',
        name: path,
        added: numberOf(rec['added']),
        deleted: numberOf(rec['deleted']),
        at: endedAt,
      })
    }
  }
  rows.push(...runPaths.values())
  return rows
    .toSorted((left, right) => (right.at ?? 0) - (left.at ?? 0))
    .slice(0, MAX_RECENT_ITEMS)
}
