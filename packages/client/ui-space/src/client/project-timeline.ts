/** Calendar and compact phase layout for recorded project dates; dependency stages remain undated. */
import type { ProjectMap, ProjectMapNode } from './project-map.ts'

/** Number of calendar months shown at one time. */
export type ProjectTimelineScale = 'month' | 'quarter'
/** Browser-local calendar days with fixed display widths, independent of daylight-saving duration. */
export interface ProjectTimelineWindow {
  readonly start: number
  readonly end: number
  readonly dayWidth: number
  readonly width: number
  readonly days: readonly { readonly at: number; readonly number: number; readonly weekend: boolean }[]
  readonly months: readonly { readonly at: number; readonly start: number; readonly count: number }[]
}
/** Visible items grouped by their declared phase, including an explicit unassigned group. */
export interface ProjectTimelineGroup {
  readonly id: string
  readonly title: string | null
  readonly tone: number
  readonly nodes: readonly ProjectMapNode[]
}
/** Compact group headers and item rows use the same coordinates as their connecting arrows. */
export interface ProjectTimelineRows {
  readonly headers: readonly { readonly group: ProjectTimelineGroup; readonly y: number; readonly expanded: boolean }[]
  readonly items: readonly { readonly node: ProjectMapNode; readonly y: number }[]
  readonly height: number
}
/** A factual interval or single recorded date, independent of a due-date estimate. */
export interface ProjectTimelineDates {
  readonly start: number
  readonly end: number
  readonly at: number
}

/**
 * Identify a local calendar day without assuming every local day has 24 elapsed hours.
 * @param at - Recorded or current timestamp in milliseconds.
 * @returns Consecutive integer calendar-day identity.
 */
export function projectTimelineDay(at: number): number {
  const date = new Date(at)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

/**
 * Open the calendar at its earliest recorded activity before considering future deadlines.
 * @param nodes - Current authorized project tasks and milestones, in any display order.
 * @param today - Current timestamp used only when no item has a recorded activity date or deadline.
 * @returns Earliest start or completion timestamp, otherwise earliest deadline, otherwise today.
 */
export function projectTimelineAnchor(nodes: readonly ProjectMapNode[], today: number): number {
  const activity = nodes.flatMap(node => [node.startedAt, node.finishedAt].filter(at => at !== null))
  if (activity.length > 0) return Math.min(...activity)
  const deadlines = nodes.flatMap(node => node.dueAt === null ? [] : [node.dueAt])
  return deadlines.length > 0 ? Math.min(...deadlines) : today
}

/**
 * Keep explicit links visible and reveal nonduplicate phase links only for the selected endpoint.
 * @param edges - Complete authorized task, milestone, and derived phase relations.
 * @param selected - Selected item identity, or null when no item is selected.
 * @returns Display links without removing or changing the underlying relations.
 */
export function projectTimelineEdges(edges: ProjectMap['edges'], selected: string | null): ProjectMap['edges'] {
  const dependencies = new Set(edges.filter(edge => edge.kind === 'dependency')
    .map(edge => JSON.stringify([edge.source, edge.target])))
  return edges.filter(edge => edge.kind !== 'phase' || (edge.source === selected || edge.target === selected)
    && !dependencies.has(JSON.stringify([edge.source, edge.target])))
}

/**
 * Build a rolling month or quarter starting two days before the focused activity.
 * @param anchor - Activity or navigation timestamp kept near the left edge of the visible calendar.
 * @param scale - One or three consecutive calendar months.
 * @returns Calendar days, month boundaries, and their drawing coordinates.
 */
export function projectTimelineWindow(anchor: number, scale: ProjectTimelineScale): ProjectTimelineWindow {
  const date = new Date(anchor), count = scale === 'month' ? 1 : 3
  const first = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 2)
  const duration = projectTimelineDay(new Date(date.getFullYear(), date.getMonth() + count, 1).getTime())
    - projectTimelineDay(new Date(date.getFullYear(), date.getMonth(), 1).getTime())
  const last = new Date(first.getFullYear(), first.getMonth(), first.getDate() + duration)
  const days: { at: number; number: number; weekend: boolean }[] = []
  const months: { at: number; start: number; count: number }[] = []
  for (const cursor = new Date(first); cursor < last; cursor.setDate(cursor.getDate() + 1)) {
    if (days.length === 0 || cursor.getDate() === 1) months.push({ at: cursor.getTime(), start: days.length, count: 0 })
    const month = months.at(-1)
    if (month !== undefined) month.count++
    days.push({ at: cursor.getTime(), number: cursor.getDate(), weekend: cursor.getDay() === 0 || cursor.getDay() === 6 })
  }
  const dayWidth = scale === 'month' ? 32 : 16
  return { start: projectTimelineDay(first.getTime()), end: projectTimelineDay(last.getTime()),
    days, months, dayWidth, width: days.length * dayWidth }
}

/**
 * Read actual start and acceptance dates; a due-only item is a single deadline, never an estimated duration.
 * @param node - Project task or milestone.
 * @returns Recorded date range, or null when the item has no scheduling facts.
 */
export function projectTimelineDates(node: ProjectMapNode): ProjectTimelineDates | null {
  const at = node.startedAt ?? node.finishedAt ?? node.dueAt
  if (at === null) return null
  const end = node.finishedAt ?? at
  return { start: Math.min(projectTimelineDay(at), projectTimelineDay(end)),
    end: Math.max(projectTimelineDay(at), projectTimelineDay(end)), at }
}

/**
 * Group dated or undated items without changing their dependency order.
 * @param nodes - Current authorized project items.
 * @param dated - True for items carrying recorded start, acceptance, or deadline dates.
 * @returns Phase groups in their first observed order.
 */
export function projectTimelineGroups(nodes: readonly ProjectMapNode[], dated: boolean): ProjectTimelineGroup[] {
  const groups = new Map<string, { id: string; title: string | null; tone: number; nodes: ProjectMapNode[] }>()
  for (const node of nodes) {
    if ((projectTimelineDates(node) !== null) !== dated) continue
    const id = JSON.stringify([dated, node.phaseId])
    let group = groups.get(id)
    if (group === undefined) {
      group = { id, title: node.phaseTitle, tone: node.tone, nodes: [] }
      groups.set(id, group)
    }
    group.nodes.push(node)
  }
  return [...groups.values()]
}

/**
 * Place compact phase headers and their expanded rows before drawing dependency curves.
 * @param groups - Ordered dated or undated phase groups.
 * @param collapsed - Explicitly collapsed group identities.
 * @returns Row coordinates shared by task bars and dependency arrows.
 */
export function projectTimelineRows(groups: readonly ProjectTimelineGroup[], collapsed: ReadonlySet<string>): ProjectTimelineRows {
  const headers: { group: ProjectTimelineGroup; y: number; expanded: boolean }[] = []
  const items: { node: ProjectMapNode; y: number }[] = []
  let y = 0
  for (const group of groups) {
    const expanded = !collapsed.has(group.id)
    headers.push({ group, y, expanded }); y += 34
    if (expanded) for (const node of group.nodes) { items.push({ node, y }); y += 36 }
    y += 8
  }
  return { headers, items, height: y }
}
