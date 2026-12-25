/**
 * Pure time-grid helpers for Calendar: hour formatting, recurrence matching, side-by-side overlap lanes,
 * same-owner conflict detection, and working-hour free-slot proposals for "Find times".
 */

import type { Block, Id, Person, Task } from '../projects/model.tsx'
import type { PlannedScheduleRun } from './schedules.ts'

const DAY_MS = 86_400_000
const WORK_START = 9
const WORK_END = 18
const STEP_HOURS = 0.5

/** A time interval on one day. */
export interface TimedSpan {
  readonly id: string
  readonly from: number
  readonly to: number
}

/** Calendar zoom. */
export type CalMode = 'month' | 'week' | 'day'

/** One proposed free slot for an unscheduled task in the "To plan" tray. */
export interface SlotProposal {
  readonly taskId: Id
  readonly day: number
  readonly from: number
  readonly to: number
  readonly kind: 'focus' | 'run'
  readonly who: Id | null
}

/**
 * Format a fractional hour of the day as `HH:MM`.
 * @param hour - fractional hour (`0..24`).
 * @returns zero-padded `HH:MM`.
 */
export function fmtHour(hour: number): string {
  const totalMinutes = Math.round(hour * 60)
  const hh = Math.floor(totalMinutes / 60)
  const mm = totalMinutes % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/**
 * Format a task duration in hours using localized short units.
 * @param hours - duration in hours.
 * @param labels - localized formatters.
 * @returns compact duration label (e.g. `2 h` or `1 h 30`).
 */
export function fmtDuration(
  hours: number,
  labels: {
    readonly hours: (h: number) => string
    readonly hoursMins: (h: number, m: number) => string
    readonly mins: (m: number) => string
  },
): string {
  const totalMins = Math.max(30, Math.round(hours * 60))
  const h = Math.floor(totalMins / 60)
  const m = totalMins % 60
  if (h === 0) return labels.mins(m)
  if (m === 0) return labels.hours(h)
  return labels.hoursMins(h, m)
}

/**
 * Whether a block is an editable plan rather than a running or finished run history record.
 * @param block - calendar block.
 * @returns true when the block can be edited, moved, or resized.
 */
export function isEditableBlock(block: Pick<Block, 'kind' | 'state'>): boolean {
  return block.kind !== 'run' || block.state === undefined || block.state === 'planned'
}

/**
 * UTC weekday (`0` Sunday through `6` Saturday) for an offset from `today`.
 * @param today - UTC epoch day of today.
 * @param offset - day offset from `today`.
 * @returns weekday index `0..6`.
 */
export function weekdayAt(today: number, offset: number): number {
  return new Date((today + offset) * DAY_MS).getUTCDay()
}

/**
 * Whether a block occurs on a given day offset from `today`, including weekly and weekday repeats.
 * @param block - calendar block (with `day` as offset from `today`).
 * @param offset - target day offset from `today`.
 * @param today - UTC epoch day of today.
 * @returns true when the block occupies that day.
 */
export function blockOccursOn(
  block: Pick<Block, 'day' | 'repeat' | 'state' | 'startedDays'>,
  offset: number,
  today: number,
): boolean {
  if (block.state === 'canceled' || block.startedDays?.includes(offset) === true) return false
  if (block.day === offset) return true
  if (block.repeat === undefined || offset < block.day) return false
  if (block.repeat === 'weekly') return (offset - block.day) % 7 === 0
  const wd = weekdayAt(today, offset)
  return wd >= 1 && wd <= 5
}

/**
 * Assign side-by-side column lanes to overlapping timed spans within one day lane.
 * @param items - timed items on one day.
 * @returns map from item id to `{ lane, n }`.
 */
export function layoutTimeLanes(items: readonly TimedSpan[]): Map<string, { readonly lane: number; readonly n: number }> {
  const out = new Map<string, { readonly lane: number; readonly n: number }>()
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to || a.id.localeCompare(b.id))
  let cluster: TimedSpan[] = []
  let clusterEnd = -1
  const flush = (): void => {
    const ends: number[] = []
    const assigned = new Map<string, number>()
    for (const item of cluster) {
      let lane = ends.findIndex(end => end <= item.from)
      if (lane < 0) {
        lane = ends.length
        ends.push(0)
      }
      ends[lane] = item.to
      assigned.set(item.id, lane)
    }
    for (const item of cluster) {
      out.set(item.id, { lane: assigned.get(item.id) ?? 0, n: ends.length })
    }
    cluster = []
  }
  for (const item of sorted) {
    if (cluster.length > 0 && item.from >= clusterEnd) flush()
    cluster.push(item)
    clusterEnd = cluster.length === 1 ? item.to : Math.max(clusterEnd, item.to)
  }
  if (cluster.length > 0) flush()
  return out
}

/** Width in pixels of one agent strip beside a person's event in Week view. */
export const AGENT_STRIP_WIDTH = 28

/** Horizontal place of one span inside a day column. */
export interface DayPlace {
  /** Column index inside its group. */
  readonly lane: number
  /** Number of columns in its group. */
  readonly n: number
  /** Whether the span is a narrow strip at the end of the day column. */
  readonly strip: boolean
  /** Pixels kept free at the end of the day column for strips beside this span. */
  readonly reserve: number
}

/**
 * Place the spans of one day in Week view. An agent run that overlaps a person's event becomes a narrow strip at the
 * end of the column, so the event keeps a readable width; every other overlap shares the width evenly.
 * @param people - events and suggested times of people.
 * @param agents - recorded and planned agent runs.
 * @returns map from span id to its place.
 */
export function layoutWeekDay(people: readonly TimedSpan[], agents: readonly TimedSpan[]): Map<string, DayPlace> {
  const overlaps = (a: TimedSpan, b: TimedSpan): boolean => a.from < b.to && b.from < a.to
  const strips = agents.filter(agent => people.some(person => overlaps(agent, person)))
  const wide = [...people, ...agents.filter(agent => !strips.includes(agent))]
  const stripLanes = layoutTimeLanes(strips)
  const out = new Map<string, DayPlace>()
  for (const strip of strips) {
    const place = stripLanes.get(strip.id) ?? { lane: 0, n: 1 }
    out.set(strip.id, { ...place, strip: true, reserve: 0 })
  }
  const groups: TimedSpan[][] = []
  let end = -1
  for (const span of [...wide].sort((a, b) => a.from - b.from)) {
    const group = groups.at(-1)
    if (group === undefined || span.from >= end) {
      groups.push([span])
      end = span.to
    } else {
      group.push(span)
      end = Math.max(end, span.to)
    }
  }
  const wideLanes = layoutTimeLanes(wide)
  for (const group of groups) {
    const beside = strips.filter(strip => group.some(span => overlaps(strip, span)))
    const reserve = AGENT_STRIP_WIDTH * Math.max(0, ...beside.map(strip => stripLanes.get(strip.id)?.n ?? 1))
    for (const span of group) out.set(span.id, { ...(wideLanes.get(span.id) ?? { lane: 0, n: 1 }), strip: false, reserve })
  }
  return out
}

/**
 * Find other blocks on `dayOffset` that overlap `target` in time for the same owner (`who`).
 * Accounts for recurring blocks on `dayOffset`.
 * @param target - candidate or selected block.
 * @param blocks - all non-canceled calendar blocks.
 * @param dayOffset - day offset on which the check runs.
 * @param today - UTC epoch day of today.
 * @returns overlapping blocks belonging to the same owner.
 */
export function findOwnerConflicts(
  target: Pick<Block, 'id' | 'from' | 'to' | 'who'>,
  blocks: readonly Block[],
  dayOffset: number,
  today: number,
): readonly Block[] {
  if (target.who === null) return []
  return blocks.filter(other =>
    other.id !== target.id
    && other.who === target.who
    && blockOccursOn(other, dayOffset, today)
    && other.from < target.to
    && target.from < other.to)
}

/**
 * Clamp and round a task's estimated hours to a practical calendar slot duration (`0.5..3` hours, default `1`).
 * @param est - task estimate in hours, if set.
 * @returns slot duration in half-hour increments.
 */
export function slotDurationOf(est: number | null | undefined): number {
  if (est == null || !Number.isFinite(est) || est <= 0) return 1
  const rounded = Math.round(est * 2) / 2
  return Math.max(0.5, Math.min(3, rounded))
}

/**
 * Search working hours (`09:00–18:00`) across upcoming days for free slots for unscheduled tasks.
 * Prefers weekdays before weekends, respects today's current clock time, and avoids conflicts with existing
 * blocks, recurring blocks, scheduled automations, and earlier proposals in the same batch.
 * @param options - tasks to place, existing blocks/schedules, people, actor, anchor day offset, today, and current hour.
 * @returns one non-overlapping proposal per placeable task.
 */
export function findFreeSlots(options: {
  readonly tasks: readonly Task[]
  readonly blocks: readonly Block[]
  readonly schedules: readonly PlannedScheduleRun[]
  readonly people: readonly Person[]
  readonly actor: Id
  readonly anchorOffset: number
  readonly today: number
  readonly nowHour: number
}): readonly SlotProposal[] {
  const { tasks, blocks, schedules, people, actor, anchorOffset, today, nowHour } = options
  if (tasks.length === 0) return []
  const agentIds = new Set(people.filter(person => person.kind === 'agent').map(person => person.id))
  const startBase = Math.max(0, anchorOffset)
  const candidateDays: number[] = []
  const weekendDays: number[] = []
  for (let i = 0; i < 14; i += 1) {
    const off = startBase + i
    const wd = weekdayAt(today, off)
    if (wd === 0 || wd === 6) weekendDays.push(off)
    else candidateDays.push(off)
  }
  const orderedDays = [...candidateDays, ...weekendDays]
  const placed: { readonly day: number; readonly from: number; readonly to: number; readonly who: Id }[] = []
  const proposals: SlotProposal[] = []

  const isBusy = (who: Id, day: number, from: number, to: number): boolean => {
    for (const b of blocks) {
      if (!blockOccursOn(b, day, today)) continue
      const ownerMatches = b.who === who || b.who === null
      if (ownerMatches && b.from < to && from < b.to) return true
    }
    for (const s of schedules) {
      if (s.day === day && s.owner === who && s.from < to && from < s.to) return true
    }
    for (const p of placed) {
      if (p.day === day && p.who === who && p.from < to && from < p.to) return true
    }
    return false
  }

  for (const task of tasks) {
    const who = task.assignee ?? actor
    const isAgent = task.assignee !== null && agentIds.has(task.assignee)
    const duration = slotDurationOf(task.est)
    // Prefer days on or before due date when the task has an upcoming due date; fall back to any free day.
    const dueFirst = task.due !== null && task.due >= startBase
      ? [
        ...orderedDays.filter(off => off <= (task.due as number)),
        ...orderedDays.filter(off => off > (task.due as number)),
      ]
      : orderedDays

    let found: SlotProposal | undefined
    for (const day of dueFirst) {
      const earliest = day === 0
        ? Math.max(WORK_START, Math.ceil((nowHour + 0.25) * 2) / 2)
        : WORK_START
      for (let from = earliest; from + duration <= WORK_END; from += STEP_HOURS) {
        const to = from + duration
        if (!isBusy(who, day, from, to)) {
          found = {
            taskId: task.id,
            day,
            from,
            to,
            kind: isAgent ? 'run' : 'focus',
            who,
          }
          break
        }
      }
      if (found !== undefined) break
    }
    if (found !== undefined) {
      placed.push({ day: found.day, from: found.from, to: found.to, who })
      proposals.push(found)
    }
  }
  return proposals
}

/**
 * Next half hour a new entry can start at, counted from the present.
 * @param nowHour - current local clock hour.
 * @returns day offset and hours of a one-hour entry; tomorrow at 9:00 when today has no hour left.
 */
export function nextFreeStart(nowHour: number): { readonly day: number; readonly from: number; readonly to: number } {
  const from = Math.floor(nowHour * 2 + 1) / 2
  return from + 1 <= 24 ? { day: 0, from, to: from + 1 } : { day: 1, from: 9, to: 10 }
}

/**
 * Group suggested times that overlap, so that a narrow day column can draw each group once.
 * @param proposals - suggested times of one day.
 * @returns groups in order of their start, each with the hours it covers.
 */
export function groupProposals(proposals: readonly SlotProposal[]): readonly {
  readonly id: string
  readonly from: number
  readonly to: number
  readonly items: readonly SlotProposal[]
}[] {
  const groups: { from: number; to: number; items: SlotProposal[] }[] = []
  for (const proposal of [...proposals].sort((a, b) => a.from - b.from || b.to - a.to)) {
    const open = groups.at(-1)
    if (open !== undefined && proposal.from < open.to) {
      open.items.push(proposal)
      open.to = Math.max(open.to, proposal.to)
    } else groups.push({ from: proposal.from, to: proposal.to, items: [proposal] })
  }
  return groups.flatMap(group => group.items.length > 2
    ? [{ id: `group:${String(group.from)}`, ...group }]
    : group.items.map(item => ({ id: `prop:${item.taskId}`, from: item.from, to: item.to, items: [item] })))
}
