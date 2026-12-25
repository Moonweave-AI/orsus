/** Pure Gantt model: date bars, finish-to-start blockers, and the critical path. */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/orsus-client-ui-space/client'

/** Saved view passed to the renderer. */
export type GanttSourceView = SpaceViewOwnerProps['view']
/** One database column definition. */
export type GanttProperty = SpaceViewOwnerProps['properties'][number]
/** Milliseconds in one UTC day. Day numbers use this scale. */
export const GANTT_DAY_MS = 86_400_000
/** `config.dependencies` value that reads the project-graph blockedBy list. */
export const GANTT_PROJECT_GRAPH = 'project-graph'

/** Saves one cell value and resolves false when the value was not saved. */
export type GanttCellSaver = (
  pageId: string,
  propertyId: string,
  text: string,
  expectedText: string | null,
) => Promise<boolean>

/** Start, due, and dependency references read from a saved Gantt view. */
export interface GanttSettings {
  /** Property id of the start date, or null when the saved value is missing. */
  readonly start: string | null
  /** Property id of the due date, or null when the saved value is missing. */
  readonly due: string | null
  /** `project-graph` or the property id that stores blockers, or null when missing. */
  readonly dependencies: string | null
}

/** One page and the pages that block it. */
export interface GanttBlocker {
  /** Page that cannot start until its blockers finish. */
  readonly pageId: string
  /** Pages that block `pageId`, from the project graph or a relation cell. */
  readonly blockerIds: readonly string[]
}

/** One row of the chart. `dated` is false when either date is missing or reversed. */
export type GanttRowModel = {
  readonly id: string
  readonly title: string
  readonly critical: boolean
} & (
  | { readonly dated: false }
  | {
    readonly dated: true
    readonly start: number
    readonly due: number
    readonly startText: string
    readonly dueText: string
  }
)

/** Finish-to-start link: `fromId` blocks `toId`. */
export interface GanttLink {
  readonly fromId: string
  readonly toId: string
}

/** A drag that breaks a finish-to-start link. */
export interface GanttConflict {
  readonly pageId: string
  readonly otherId: string
}

/** Why the chart cannot place bars, or null when it can. */
export type GanttProblem = 'invalid' | 'missing-dates' | null

/** Schedule derived from the saved view. */
export interface GanttModel {
  readonly problem: GanttProblem
  /** True when `dependencies` names a property that is no longer on the database. */
  readonly missingDependencies: boolean
  /** True when a dependency cycle was dropped before the critical path was walked. */
  readonly cycle: boolean
  /** Local calendar day the today marker uses. */
  readonly today: number
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly rows: readonly GanttRowModel[]
  readonly links: readonly GanttLink[]
}

/** Inputs of {@link buildGantt}. */
export interface GanttBuildInput {
  readonly rows: readonly SpaceViewRow[]
  readonly properties: readonly GanttProperty[]
  readonly values: SpaceViewOwnerProps['values']
  readonly settings: GanttSettings
  /** Blockers used when `settings.dependencies` is `project-graph`. */
  readonly blockedBy: readonly GanttBlocker[]
  /** Local calendar day number for the today marker. */
  readonly today: number
}

const SEPARATOR = '\u0000'

/**
 * Read a non-empty string field from a saved view configuration.
 * @param config - stored configuration object.
 * @param key - field name.
 * @returns the string, or null when the field is missing, empty, or not a string.
 */
export function configString(config: NonNullable<GanttSourceView['config']>, key: string): string | null {
  const value = config[key]
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Read the Gantt references stored on a view.
 * @param view - saved view.
 * @returns start, due, and dependency references. Each missing field is null.
 */
export function ganttSettings(view: GanttSourceView): GanttSettings {
  const config = view.config
  if (config === null) return { start: null, due: null, dependencies: null }
  return {
    start: configString(config, 'start'),
    due: configString(config, 'due'),
    dependencies: configString(config, 'dependencies'),
  }
}

/**
 * Parse a calendar day from cell text.
 * Accepts `YYYY-MM-DD` and the same prefix before `T` or a space.
 * @param text - stored cell text.
 * @returns the UTC day number, or null when the text is not that calendar date.
 */
export function parseDay(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text.trim())
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return Math.floor(utc / GANTT_DAY_MS)
}

/**
 * Format a day number as `YYYY-MM-DD`.
 * @param day - UTC day number produced by {@link parseDay}.
 * @returns the calendar date.
 */
export function formatDay(day: number): string {
  const date = new Date(day * GANTT_DAY_MS)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dateNumber = String(date.getUTCDate()).padStart(2, '0')
  return `${String(date.getUTCFullYear())}-${month}-${dateNumber}`
}

/**
 * Day number of a viewer's local calendar date.
 * @param now - clock reading. Its local year, month, and date are used.
 * @returns the day number on the same scale as {@link parseDay}.
 */
export function localToday(now: Date): number {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / GANTT_DAY_MS)
}

/**
 * Index stored cell values. A later value for the same cell replaces an earlier one.
 * @param values - stored cell values of the view's rows.
 * @returns cell text addressed by page id and property id.
 */
export function indexValues(values: SpaceViewOwnerProps['values']): ReadonlyMap<string, string> {
  return new Map(values.map(value => [`${value.pageId}${SEPARATOR}${value.propertyId}`, value.text]))
}

/**
 * Page ids in a dependency cell. Empty pieces and repeated ids are dropped.
 * @param text - stored cell text. Ids are separated by commas.
 * @returns blocker page ids in first-seen order.
 */
export function blockerIds(text: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const part of text.split(',')) {
    const id = part.trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * List stored for an id, or an empty list when the walk has no entry.
 * @param value - stored list, or undefined when the id was not recorded.
 * @returns the stored list, or an empty list.
 */
export function listed(value: readonly string[] | undefined): readonly string[] {
  return value === undefined ? [] : value
}

/**
 * Number stored for an id, or a fallback when the walk has no entry.
 * @param value - stored number, or undefined when the id was not recorded.
 * @param fallback - value used when nothing is stored.
 * @returns the stored number, or `fallback`.
 */
export function storedNumber(value: number | undefined, fallback: number): number {
  return value === undefined ? fallback : value
}

/**
 * Record an id on a list once.
 * @param list - destination, or undefined when the id was not recorded.
 * @param id - id to record.
 * @returns false when the list is missing or already contains the id.
 */
export function appendId(list: string[] | undefined, id: string): boolean {
  if (list === undefined || list.includes(id)) return false
  list.push(id)
  return true
}

/**
 * Property id used for a date write. An absent reference writes nothing meaningful and the saver rejects it.
 * @param value - property id, or null when the saved view omitted it.
 * @returns the id, or an empty string when it is absent.
 */
export function textId(value: string | null): string {
  return value === null ? '' : value
}

/**
 * Inclusive duration in days. A reversed interval still lasts one day.
 * @param start - first day.
 * @param due - last day.
 * @returns a positive day count.
 */
export function durationOf(start: number, due: number): number {
  const span = due - start + 1
  return span > 0 ? span : 1
}

/**
 * Links that close a cycle, found depth first in the order of the ids.
 * The walk keeps its own stack, so a dependency chain of any length does not overflow the call stack.
 */
function backEdgesOf(ids: readonly string[], adjacent: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
  const color = new Map<string, number>(ids.map(id => [id, 0]))
  const closing = new Set<string>()
  const walk = (root: string): void => {
    const stack: { readonly id: string; next: number }[] = [{ id: root, next: 0 }]
    color.set(root, 1)
    for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
      const target = listed(adjacent.get(frame.id))[frame.next]
      if (target === undefined) {
        color.set(frame.id, 2)
        stack.pop()
        continue
      }
      frame.next += 1
      const state = storedNumber(color.get(target), 0)
      if (state === 1) closing.add(`${frame.id}${SEPARATOR}${target}`)
      else if (state === 0) {
        color.set(target, 1)
        stack.push({ id: target, next: 0 })
      }
    }
  }
  for (const id of ids) if (storedNumber(color.get(id), 0) === 0) walk(id)
  return closing
}

interface CriticalWalk {
  readonly ids: ReadonlySet<string>
  readonly cycle: boolean
}

/**
 * Bars with zero total slack on the finish-to-start graph.
 * A back edge is dropped and reported as a cycle so the walk finishes.
 * Slack uses each bar's inclusive duration, not its calendar position.
 * @param bars - dated bars.
 * @param links - blocker-to-blocked links. Unknown ends and self-links are ignored.
 * @returns the critical bar ids and whether a cycle was dropped.
 */
export function criticalIds(
  bars: readonly { readonly id: string; readonly start: number; readonly due: number }[],
  links: readonly GanttLink[],
): CriticalWalk {
  const ids = bars.map(bar => bar.id)
  const known = new Set(ids)
  const duration = new Map(bars.map(bar => [bar.id, durationOf(bar.start, bar.due)]))
  const adjacent = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const link of links) {
    if (!known.has(link.fromId) || !known.has(link.toId) || link.fromId === link.toId) continue
    appendId(adjacent.get(link.fromId), link.toId)
  }
  const dropped = backEdgesOf(ids, adjacent)

  const succ = new Map<string, string[]>(ids.map(id => [id, []]))
  const pred = new Map<string, string[]>(ids.map(id => [id, []]))
  const indeg = new Map<string, number>(ids.map(id => [id, 0]))
  for (const link of links) {
    if (!known.has(link.fromId) || !known.has(link.toId) || link.fromId === link.toId) continue
    if (dropped.has(`${link.fromId}${SEPARATOR}${link.toId}`)) continue
    if (!appendId(succ.get(link.fromId), link.toId)) continue
    appendId(pred.get(link.toId), link.fromId)
    indeg.set(link.toId, storedNumber(indeg.get(link.toId), 0) + 1)
  }
  const queue: string[] = []
  for (const id of ids) if (storedNumber(indeg.get(id), 0) === 0) queue.push(id)
  const order: string[] = []
  for (const id of queue) {
    order.push(id)
    for (const next of listed(succ.get(id))) {
      const left = storedNumber(indeg.get(next), 1) - 1
      indeg.set(next, left)
      if (left === 0) queue.push(next)
    }
  }
  const earliestFinish = new Map<string, number>()
  for (const id of order) {
    let start = 0
    for (const previous of listed(pred.get(id))) start = Math.max(start, storedNumber(earliestFinish.get(previous), 0))
    earliestFinish.set(id, start + storedNumber(duration.get(id), 1))
  }
  let projectEnd = 0
  for (const id of order) {
    const finish = storedNumber(earliestFinish.get(id), 0)
    if (finish > projectEnd) projectEnd = finish
  }
  const latestStart = new Map<string, number>()
  for (const id of [...order].reverse()) {
    const followers = listed(succ.get(id))
    let finish = projectEnd
    if (followers.length > 0) {
      finish = Number.POSITIVE_INFINITY
      for (const follower of followers) finish = Math.min(finish, storedNumber(latestStart.get(follower), projectEnd))
    }
    latestStart.set(id, finish - storedNumber(duration.get(id), 1))
  }
  const critical = new Set<string>()
  for (const id of order) {
    const earliest = storedNumber(earliestFinish.get(id), 0) - storedNumber(duration.get(id), 1)
    if (earliest === storedNumber(latestStart.get(id), earliest)) critical.add(id)
  }
  return { ids: critical, cycle: dropped.size > 0 }
}

/**
 * Finish-to-start breaks after moving one bar.
 * The moved bar may start the day after a blocker is due, and must be due the day before a follower starts.
 * @param bars - dated bars before the move.
 * @param links - blocker-to-blocked links.
 * @param movedId - bar being moved.
 * @param start - proposed first day.
 * @param due - proposed last day.
 * @returns one conflict per broken link. The other id is the bar that conflicts.
 */
export function dependencyConflicts(
  bars: readonly { readonly id: string; readonly start: number; readonly due: number }[],
  links: readonly GanttLink[],
  movedId: string,
  start: number,
  due: number,
): GanttConflict[] {
  const byId = new Map(bars.map(bar => [bar.id, bar]))
  const conflicts: GanttConflict[] = []
  for (const link of links) {
    if (link.toId === movedId) {
      const blocker = byId.get(link.fromId)
      if (blocker !== undefined && start <= blocker.due) conflicts.push({ pageId: movedId, otherId: link.fromId })
    }
    if (link.fromId === movedId) {
      const follower = byId.get(link.toId)
      if (follower !== undefined && due >= follower.start) conflicts.push({ pageId: movedId, otherId: link.toId })
    }
  }
  return conflicts
}

/** Outcome of {@link writeDates}. */
export type GanttDateWrite = 'saved' | 'unchanged' | 'partial'

/**
 * Write the shifted start and due dates. The due write is skipped when both fields are one property.
 * When the due write fails or rejects after a successful start write, the previous start is restored.
 * A restore that fails leaves the new start stored.
 * @param save - cell saver.
 * @param pageId - row being rescheduled.
 * @param startId - start property id.
 * @param dueId - due property id.
 * @param startText - stored start text the write replaces.
 * @param dueText - stored due text the write replaces.
 * @param nextStart - new start text.
 * @param nextDue - new due text.
 * @returns `saved` when every required write is stored, `unchanged` when the previous pair remains,
 * and `partial` when start is stored and due is not.
 */
export async function writeDates(
  save: GanttCellSaver,
  pageId: string,
  startId: string,
  dueId: string,
  startText: string,
  dueText: string,
  nextStart: string,
  nextDue: string,
): Promise<GanttDateWrite> {
  const restoreStart = async (): Promise<boolean> => {
    try {
      return await save(pageId, startId, startText, nextStart)
    } catch (_error: unknown) {
      return false
    }
  }
  const startOk = await save(pageId, startId, nextStart, startText)
  if (!startOk) return 'unchanged'
  if (dueId === startId) return 'saved'
  let dueOk: boolean
  try {
    dueOk = await save(pageId, dueId, nextDue, dueText)
  } catch (error: unknown) {
    if (!await restoreStart()) return 'partial'
    throw error
  }
  if (dueOk) return 'saved'
  return await restoreStart() ? 'unchanged' : 'partial'
}

function dateText(row: SpaceViewRow, property: GanttProperty, values: ReadonlyMap<string, string>): string {
  if (property.type === 'created-time') return row.createdAt
  if (property.type === 'last-edited') return row.updatedAt
  return values.get(`${row.id}${SEPARATOR}${property.id}`) ?? ''
}

/**
 * Order two strings. Equal strings compare equal.
 * @param left - first string.
 * @param right - second string.
 * @returns a negative number, zero, or a positive number.
 */
export function textOrder(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function compareDated(
  left: { readonly start: number; readonly due: number; readonly title: string; readonly id: string },
  right: { readonly start: number; readonly due: number; readonly title: string; readonly id: string },
): number {
  if (left.start !== right.start) return left.start - right.start
  if (left.due !== right.due) return left.due - right.due
  const title = textOrder(left.title, right.title)
  if (title !== 0) return title
  return textOrder(left.id, right.id)
}

function compareUndated(
  left: { readonly title: string; readonly id: string },
  right: { readonly title: string; readonly id: string },
): number {
  const title = textOrder(left.title, right.title)
  if (title !== 0) return title
  return textOrder(left.id, right.id)
}

interface DatedDraft {
  readonly id: string
  readonly title: string
  readonly start: number
  readonly due: number
  readonly startText: string
  readonly dueText: string
}

/**
 * Drop implied transitive dependency edges (`u -> w` when a multi-step forward path `u -> v -> ... -> w` exists).
 * Cycle back-edges are ignored during the reachability check so cyclic graphs terminate cleanly.
 * @param ids - dated bar ids in schedule order.
 * @param links - deduplicated blocker-to-blocked links.
 * @returns reduced links without implied shortcuts.
 */
export function dropTransitiveLinks(ids: readonly string[], links: readonly GanttLink[]): GanttLink[] {
  if (links.length < 2) return [...links]
  const known = new Set(ids)
  const adjacent = new Map<string, string[]>(ids.map(id => [id, []]))
  const inDegree = new Map<string, number>(ids.map(id => [id, 0]))
  for (const link of links) {
    if (!known.has(link.fromId) || !known.has(link.toId) || link.fromId === link.toId) continue
    if (appendId(adjacent.get(link.fromId), link.toId)) {
      inDegree.set(link.toId, storedNumber(inDegree.get(link.toId), 0) + 1)
    }
  }
  const backEdges = backEdgesOf(ids, adjacent)

  const implied = new Set<string>()
  for (const id of ids) {
    const outgoing = listed(adjacent.get(id)).filter(target => !backEdges.has(`${id}${SEPARATOR}${target}`))
    if (outgoing.length < 2) continue
    const candidates = new Set(outgoing.filter(target => storedNumber(inDegree.get(target), 0) >= 2))
    if (candidates.size === 0) continue
    const seen = new Set<string>()
    const queue: string[] = []
    for (const first of outgoing) {
      for (const second of listed(adjacent.get(first))) {
        if (backEdges.has(`${first}${SEPARATOR}${second}`) || seen.has(second)) continue
        seen.add(second)
        queue.push(second)
      }
    }
    for (const current of queue) {
      if (candidates.has(current)) implied.add(`${id}${SEPARATOR}${current}`)
      for (const next of listed(adjacent.get(current))) {
        if (backEdges.has(`${current}${SEPARATOR}${next}`) || seen.has(next)) continue
        seen.add(next)
        queue.push(next)
      }
    }
  }
  if (implied.size === 0) return [...links]
  return links.filter(link => !implied.has(`${link.fromId}${SEPARATOR}${link.toId}`))
}

/**
 * Add a finish-to-start link when both ends are dated bars and the link is new.
 * @param links - links collected so far.
 * @param seen - keys of links already collected.
 * @param dated - ids that have a bar.
 * @param fromId - blocker page id.
 * @param toId - blocked page id.
 */
export function pushLink(links: GanttLink[], seen: Set<string>, dated: ReadonlySet<string>, fromId: string, toId: string): void {
  if (fromId === toId) return
  if (!dated.has(fromId) || !dated.has(toId)) return
  const key = `${fromId}${SEPARATOR}${toId}`
  if (seen.has(key)) return
  seen.add(key)
  links.push({ fromId, toId })
}

/**
 * Build the Gantt schedule for one saved view.
 * Rows keep their titles when a date does not parse. Descendants passed in `rows` are included.
 * @param input - rows, properties, cell values, saved references, project-graph blockers, and today's day number.
 * @returns the rows, links, scale, and critical-path marks. `problem` explains a view that cannot place bars.
 */
export function buildGantt(input: GanttBuildInput): GanttModel {
  const { rows, properties, settings, blockedBy, today } = input
  const empty: GanttModel = {
    problem: 'invalid', missingDependencies: false, cycle: false, today,
    rangeStart: today, rangeEnd: today, rows: [], links: [],
  }
  if (settings.start === null || settings.due === null || settings.dependencies === null) return empty
  const startProperty = properties.find(property => property.id === settings.start)
  const dueProperty = properties.find(property => property.id === settings.due)
  if (startProperty === undefined || dueProperty === undefined) {
    return { ...empty, problem: 'missing-dates' }
  }
  const dependencyProperty = settings.dependencies === GANTT_PROJECT_GRAPH
    ? null
    : properties.find(property => property.id === settings.dependencies)
  const missingDependencies = settings.dependencies !== GANTT_PROJECT_GRAPH && dependencyProperty === undefined
  const values = indexValues(input.values)
  const seen = new Set<string>()
  const dated: DatedDraft[] = []
  const undated: { id: string; title: string }[] = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const startText = dateText(row, startProperty, values)
    const dueText = dateText(row, dueProperty, values)
    const start = parseDay(startText)
    const due = parseDay(dueText)
    if (start === null || due === null || due < start) undated.push({ id: row.id, title: row.title })
    else dated.push({ id: row.id, title: row.title, start, due, startText, dueText })
  }
  dated.sort(compareDated)
  undated.sort(compareUndated)
  const datedIds = new Set(dated.map(bar => bar.id))
  const links: GanttLink[] = []
  const linkKeys = new Set<string>()
  if (settings.dependencies === GANTT_PROJECT_GRAPH) {
    for (const blocker of blockedBy) {
      for (const blockerId of blocker.blockerIds) pushLink(links, linkKeys, datedIds, blockerId, blocker.pageId)
    }
  } else if (dependencyProperty !== undefined && dependencyProperty !== null) {
    for (const bar of dated) {
      const text = values.get(`${bar.id}${SEPARATOR}${dependencyProperty.id}`) ?? ''
      for (const blockerId of blockerIds(text)) pushLink(links, linkKeys, datedIds, blockerId, bar.id)
    }
  }
  const reducedLinks = dropTransitiveLinks(dated.map(bar => bar.id), links)
  const critical = criticalIds(dated, reducedLinks)
  let rangeStart = today
  let rangeEnd = today
  for (const bar of dated) {
    if (bar.start < rangeStart) rangeStart = bar.start
    if (bar.due > rangeEnd) rangeEnd = bar.due
  }
  const rowsOut: GanttRowModel[] = [
    ...dated.map(bar => ({
      id: bar.id,
      title: bar.title,
      dated: true as const,
      start: bar.start,
      due: bar.due,
      startText: bar.startText,
      dueText: bar.dueText,
      critical: critical.ids.has(bar.id),
    })),
    ...undated.map(bar => ({ id: bar.id, title: bar.title, dated: false as const, critical: false })),
  ]
  return {
    problem: null,
    missingDependencies,
    cycle: critical.cycle,
    today,
    rangeStart,
    rangeEnd,
    rows: rowsOut,
    links: reducedLinks,
  }
}
