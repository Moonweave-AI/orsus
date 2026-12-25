/** Authorized task and milestone rows for recorded-date timelines and untangled layered dependency columns. */
import { layeredGraph, type LayeredGraphLayout } from '@moonweaveai/orsus-client-ui-primitives'
import type { PageRecord, ProjectOverview, StructuredPlanState, TaskRelations, TeamTask } from '@moonweaveai/orsus-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'

/** A visible project item; dates are recorded facts, never estimated schedule values. */
export type ProjectMapNode = {
  readonly id: string
  readonly taskId: string | null
  readonly title: string
  readonly phaseId: string | null
  readonly phaseTitle: string | null
  readonly tone: number
  readonly completion: number
  readonly stage: number
  readonly cycle: boolean
  readonly attention: boolean
  readonly acceptance: readonly string[]
  readonly acceptanceBasis: string | null
  readonly acceptanceRecordedAt: number | null
  readonly startedAt: number | null
  readonly activityAt: number | null
  readonly finishedAt: number | null
  readonly dueAt: number | null
} & ({ readonly kind: 'task'; readonly state: TeamTask['status'] }
  | { readonly kind: 'milestone'; readonly state: ProjectOverview['milestones'][number]['state'] })

/** A prerequisite arrow or an explicit plan mapping. */
export interface ProjectMapEdge {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly kind: 'dependency' | 'phase' | 'milestone'
}

/** One complete display projection over the authorized items supplied by its owner. */
export interface ProjectMap {
  readonly nodes: readonly ProjectMapNode[]
  readonly edges: readonly ProjectMapEdge[]
  readonly unavailable: number
  readonly stages: number
  readonly dates: { readonly start: number; readonly end: number } | null
}

/** One card placed inside an untangled left-to-right column layout, including folded column summaries. */
export interface ProjectLayeredCard {
  readonly id: string
  readonly title: string
  readonly kind: 'task' | 'milestone' | 'fold-done' | 'fold-more' | 'group'
  readonly tone: number
  readonly completion: number
  readonly attention: boolean
  readonly cycle: boolean
  readonly memberIds: readonly string[]
  readonly expandKey?: string
}

/** Untangled left-to-right layered projection of a {@link ProjectMap}. */
export interface ProjectLayeredProjection {
  readonly cards: readonly ProjectLayeredCard[]
  readonly edges: readonly ProjectMapEdge[]
  readonly layout: LayeredGraphLayout
  readonly grouped: boolean
}

const CARD_WIDTH = 176
const CARD_HEIGHT = 44
const MAX_COLUMN_CARDS = 7
const GROUP_THRESHOLD = 60

/**
 * Project actual dependencies, formal phase ordering, and milestone mappings without fetching missing items.
 * Implied transitive edges between acyclic stages are omitted so dependency graphs stay untangled.
 * @param input - current project, tasks, active plan, relation sets, and readable task pages.
 * @returns stable nodes and arrows, dependency stages, and the extent of recorded dates.
 */
export function projectMap(input: {
  readonly project: ProjectOverview
  readonly tasks: readonly TeamTask[]
  readonly plan: StructuredPlanState | undefined
  readonly relations: readonly TaskRelations[]
  readonly pages: readonly (PageRecord & { readonly id: string })[]
}): ProjectMap {
  const { project, tasks, plan, relations, pages } = input
  const active = plan?.versions.find(version => version.version === plan.activeVersion)?.plan
  const members = new Set(project.taskIds)
  const visibleTasks = tasks.filter(task => members.has(task.id))
  const readable = new Set(visibleTasks.map(task => task.id))
  const unavailable = new Set(project.taskIds.filter(id => !readable.has(id)))
  const pageById = new Map(pages.map(page => [page.id, page]))
  const phases = project.phases
  const nodes: ProjectMapNode[] = visibleTasks.map((task) => {
    const phase = phases.find(item => item.taskIds.includes(task.id))
    const attention = project.attentionTaskIds.includes(task.id) || task.group === 'needsAttention'
    return {
      id: `task:${task.id}`,
      taskId: task.id,
      kind: 'task',
      title: task.title,
      phaseId: phase?.id ?? null,
      phaseTitle: phase?.title ?? null,
      tone: phase === undefined ? -1 : phases.indexOf(phase) % 5,
      completion: task.status === 'done' && !attention ? 1
        : task.startedAt !== null || task.group === 'inProgress' || task.status === 'done' ? 0.5 : 0,
      state: task.status,
      stage: 0,
      cycle: false,
      attention,
      acceptance: [],
      acceptanceBasis: null,
      acceptanceRecordedAt: null,
      startedAt: timestamp(task.startedAt),
      activityAt: task.startedAt === null || task.acceptedAt !== null ? null : timestamp(task.updatedAt),
      finishedAt: attention ? null : timestamp(task.acceptedAt),
      dueAt: timestamp(pageById.get(task.id)?.dueAt ?? null),
    }
  })
  for (const milestone of project.milestones) {
    const declared = active?.milestones.find(item => item.id === milestone.id)
    const phase = phases.find(item => item.id === declared?.phaseId)
    const acceptance = plan?.milestoneAcceptances.find(
      item => item.version === plan.activeVersion && item.milestoneId === milestone.id,
    )
    nodes.push({
      id: `milestone:${milestone.id}`,
      taskId: null,
      kind: 'milestone',
      title: milestone.title,
      phaseId: phase?.id ?? null,
      phaseTitle: phase?.title ?? null,
      tone: phase === undefined ? -1 : phases.indexOf(phase) % 5,
      completion: milestone.state === 'accepted' ? 1 : milestone.taskCounts.total === 0 ? 0
        : Math.min(0.95, milestone.taskCounts.completed / milestone.taskCounts.total),
      state: milestone.state,
      stage: 0,
      cycle: false,
      attention: milestone.state === 'needs_attention',
      acceptance: declared?.acceptance ?? [],
      acceptanceBasis: acceptance?.basis ?? null,
      acceptanceRecordedAt: timestamp(acceptance?.acceptedAt ?? null),
      startedAt: null,
      activityAt: null,
      finishedAt: milestone.state === 'accepted' ? timestamp(milestone.acceptedAt) : null,
      dueAt: null,
    })
  }
  const edges = new Map<string, ProjectMapEdge>()
  const add = (source: string, target: string, kind: ProjectMapEdge['kind']): void => {
    const id = JSON.stringify([source, target, kind])
    edges.set(id, { id, source, target, kind })
  }
  for (const relation of relations) {
    if (!readable.has(relation.taskPageId)) continue
    for (const dependency of relation.dependencies) {
      if (readable.has(dependency.taskId)) add(`task:${dependency.taskId}`, `task:${relation.taskPageId}`, 'dependency')
      else unavailable.add(dependency.taskId)
    }
  }
  for (const milestone of project.milestones) {
    for (const id of milestone.taskIds) {
      if (readable.has(id)) add(`task:${id}`, `milestone:${milestone.id}`, 'milestone')
      else unavailable.add(id)
    }
  }
  const phaseItems = (phaseId: string): string[] => {
    const taskIds = phases.find(item => item.id === phaseId)?.taskIds.filter(id => readable.has(id)) ?? []
    return taskIds.length > 0 ? taskIds.map(id => `task:${id}`) : nodes
      .filter(node => node.kind === 'milestone' && node.phaseId === phaseId).map(node => node.id)
  }
  for (const phase of active?.phases ?? []) {
    const target = phases.find(item => item.id === phase.id)
    if (target === undefined) continue
    for (const predecessorId of phase.dependsOn) {
      for (const source of phaseItems(predecessorId)) for (const destination of phaseItems(target.id)) {
        if (source !== destination) add(source, destination, 'phase')
      }
    }
  }
  const rawLinks = [...edges.values()]
  const layout = dependencyStages(nodes.map(node => node.id), rawLinks)
  const links = dropImpliedEdges(rawLinks, layout.components)
  const projected = nodes.map(node => ({ ...node, stage: layout.stages.get(node.id) ?? 0, cycle: layout.cycles.has(node.id) }))
    .toSorted((a, b) => a.stage - b.stage || a.tone - b.tone || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title))
  const dates = projected.flatMap(node => [node.startedAt, node.activityAt, node.finishedAt, node.dueAt].filter(value => value !== null))
  const first = dates.length === 0 ? null : Math.min(...dates)
  const last = dates.length === 0 ? null : Math.max(...dates)
  return {
    nodes: projected,
    edges: links,
    unavailable: unavailable.size,
    stages: Math.max(1, ...projected.map(node => node.stage + 1)),
    dates: first === null || last === null ? null : { start: first, end: last === first ? last + 86_400_000 : last },
  }
}

/**
 * Build an untangled left-to-right column projection of a {@link ProjectMap} using {@link layeredGraph}.
 * Groups graphs over 60 items by phase first, folds two or more finished cards in a column into `"N finished"`,
 * and caps columns at 7 cards with `"N more"`, all expandable in place via `expanded`.
 * @param map - complete project dependency map.
 * @param t - localized Space translator.
 * @param expanded - optional set of expanded group or column fold keys.
 * @returns cards, reduced edges, and deterministic left-to-right {@link LayeredGraphLayout}.
 */
export function projectLayeredMap(
  map: ProjectMap,
  t: SpaceTranslate,
  expanded: ReadonlySet<string> = new Set(),
): ProjectLayeredProjection {
  if (map.nodes.length > GROUP_THRESHOLD && !expanded.has('all')) {
    const groups = new Map<string, { title: string; tone: number; members: ProjectMapNode[] }>()
    for (const node of map.nodes) {
      const key = node.phaseId ?? 'unassigned'
      const title = node.phaseTitle ?? t('workbench.projectMap.unassigned')
      const existing = groups.get(key)
      if (existing === undefined) groups.set(key, { title, tone: node.tone, members: [node] })
      else existing.members.push(node)
    }
    const groupByNode = new Map<string, string>()
    const cards: ProjectLayeredCard[] = []
    for (const [key, entry] of groups) {
      const id = `group:${key}`
      for (const member of entry.members) groupByNode.set(member.id, id)
      const done = entry.members.filter(m => m.completion >= 1 && !m.attention).length
      cards.push({
        id,
        title: t('workbench.projectMap.groupCount', { title: entry.title, count: entry.members.length }),
        kind: 'group',
        tone: entry.tone,
        completion: entry.members.length === 0 ? 0 : done / entry.members.length,
        attention: entry.members.some(m => m.attention),
        cycle: entry.members.some(m => m.cycle),
        memberIds: entry.members.map(m => m.id),
        expandKey: 'all',
      })
    }
    const groupEdges = rewireEdges(map.edges, groupByNode)
    const layout = layeredGraph(
      cards.map(c => ({ id: c.id, width: CARD_WIDTH, height: CARD_HEIGHT })),
      groupEdges.map(e => ({ from: e.source, to: e.target })),
    )
    return { cards, edges: keepLayeredEdges(groupEdges, layout), layout, grouped: true }
  }

  const initial = layeredGraph(
    map.nodes.map(n => ({ id: n.id, width: CARD_WIDTH, height: CARD_HEIGHT })),
    map.edges.map(e => ({ from: e.source, to: e.target })),
  )
  const byColumn = new Map<number, ProjectMapNode[]>()
  for (const node of map.nodes) {
    const col = initial.nodes.get(node.id)?.column ?? node.stage
    const bucket = byColumn.get(col)
    if (bucket === undefined) byColumn.set(col, [node])
    else bucket.push(node)
  }

  const cards: ProjectLayeredCard[] = []
  const redirect = new Map<string, string>()
  for (const [col, bucket] of [...byColumn.entries()].toSorted((a, b) => a[0] - b[0])) {
    const doneKey = `done:${String(col)}`
    const moreKey = `more:${String(col)}`
    const finished = bucket.filter(n => n.completion >= 1 && !n.attention)
    const active = bucket.filter(n => !(n.completion >= 1 && !n.attention))
    let columnCards: ProjectLayeredCard[] = []

    if (finished.length >= 2 && !expanded.has(doneKey)) {
      const foldId = `fold:done:${String(col)}`
      for (const n of finished) redirect.set(n.id, foldId)
      columnCards = [
        ...active.map(toCard),
        {
          id: foldId,
          title: t('workbench.projectMap.finishedFold', { count: finished.length }),
          kind: 'fold-done',
          tone: finished[0]?.tone ?? -1,
          completion: 1,
          attention: false,
          cycle: finished.some(n => n.cycle),
          memberIds: finished.map(n => n.id),
          expandKey: doneKey,
        },
      ]
    } else {
      columnCards = bucket.map(toCard)
    }

    if (columnCards.length > MAX_COLUMN_CARDS && !expanded.has(moreKey)) {
      const kept = columnCards.slice(0, MAX_COLUMN_CARDS - 1)
      const hidden = columnCards.slice(MAX_COLUMN_CARDS - 1)
      const foldId = `fold:more:${String(col)}`
      const hiddenMembers = hidden.flatMap(c => c.memberIds)
      for (const memberId of hiddenMembers) redirect.set(memberId, foldId)
      for (const c of hidden) redirect.set(c.id, foldId)
      columnCards = [
        ...kept,
        {
          id: foldId,
          title: t('workbench.projectMap.moreFold', { count: hiddenMembers.length }),
          kind: 'fold-more',
          tone: hidden[0]?.tone ?? -1,
          completion: hidden.every(c => c.completion >= 1) ? 1 : 0.5,
          attention: hidden.some(c => c.attention),
          cycle: hidden.some(c => c.cycle),
          memberIds: hiddenMembers,
          expandKey: moreKey,
        },
      ]
    }

    for (const c of columnCards) {
      if (!redirect.has(c.id)) redirect.set(c.id, c.id)
      cards.push(c)
    }
  }

  const rewired = rewireEdges(map.edges, redirect)
  const layout = layeredGraph(
    cards.map(c => ({ id: c.id, width: CARD_WIDTH, height: CARD_HEIGHT })),
    rewired.map(e => ({ from: e.source, to: e.target })),
  )
  return { cards, edges: keepLayeredEdges(rewired, layout), layout, grouped: false }
}

function toCard(node: ProjectMapNode): ProjectLayeredCard {
  return {
    id: node.id,
    title: node.title,
    kind: node.kind,
    tone: node.tone,
    completion: node.completion,
    attention: node.attention,
    cycle: node.cycle,
    memberIds: [node.id],
  }
}

function rewireEdges(edges: readonly ProjectMapEdge[], redirect: ReadonlyMap<string, string>): ProjectMapEdge[] {
  const out = new Map<string, ProjectMapEdge>()
  for (const edge of edges) {
    const source = redirect.get(edge.source) ?? edge.source
    const target = redirect.get(edge.target) ?? edge.target
    if (source === target) continue
    const key = `${source}\u0000${target}`
    if (!out.has(key)) {
      out.set(key, { id: JSON.stringify([source, target, edge.kind]), source, target, kind: edge.kind })
    }
  }
  return [...out.values()]
}

function keepLayeredEdges(edges: readonly ProjectMapEdge[], layout: LayeredGraphLayout): ProjectMapEdge[] {
  const kept = new Set(layout.edges.map(line => `${line.from}\u0000${line.to}`))
  if (kept.size === 0 && edges.length > 0) return [...edges]
  return edges.filter(edge => kept.has(`${edge.source}\u0000${edge.target}`))
}

/**
 * Locate an actual timestamp within the visible date extent.
 * @param at - recorded timestamp.
 * @param dates - nonempty date extent.
 * @returns a bounded percentage suitable for timeline positioning.
 */
export function projectDatePosition(at: number, dates: NonNullable<ProjectMap['dates']>): number {
  return Math.max(0, Math.min(100, (at - dates.start) / (dates.end - dates.start) * 100))
}

function timestamp(value: string | null): number | null {
  if (value === null) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function dropImpliedEdges(edges: readonly ProjectMapEdge[], components: ReadonlyMap<string, number>): ProjectMapEdge[] {
  if (edges.length < 2) return [...edges]
  const compAdj = new Map<number, Set<number>>()
  for (const edge of edges) {
    const fromComp = components.get(edge.source)
    const toComp = components.get(edge.target)
    if (fromComp === undefined || toComp === undefined || fromComp === toComp) continue
    const targets = compAdj.get(fromComp)
    if (targets === undefined) compAdj.set(fromComp, new Set([toComp]))
    else targets.add(toComp)
  }
  const impliedPairs = new Set<string>()
  for (const [startComp, directTargets] of compAdj) {
    if (directTargets.size < 2) continue
    const seen = new Set<number>()
    const queue: number[] = []
    for (const first of directTargets) {
      for (const second of compAdj.get(first) ?? []) {
        if (!seen.has(second)) {
          seen.add(second)
          queue.push(second)
        }
      }
    }
    for (const cur of queue) {
      if (directTargets.has(cur)) impliedPairs.add(`${String(startComp)}->${String(cur)}`)
      for (const next of compAdj.get(cur) ?? []) {
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
  }
  if (impliedPairs.size === 0) return [...edges]
  return edges.filter((edge) => {
    const fromComp = components.get(edge.source)
    const toComp = components.get(edge.target)
    if (fromComp === undefined || toComp === undefined || fromComp === toComp) return true
    return !impliedPairs.has(`${String(fromComp)}->${String(toComp)}`)
  })
}

function dependencyStages(ids: readonly string[], edges: readonly ProjectMapEdge[]): {
  stages: Map<string, number>
  cycles: Set<string>
  components: Map<string, number>
} {
  const outgoing = new Map(ids.map(id => [id, [] as string[]]))
  const incoming = new Map(ids.map(id => [id, [] as string[]]))
  for (const edge of edges) { outgoing.get(edge.source)?.push(edge.target); incoming.get(edge.target)?.push(edge.source) }
  const visited = new Set<string>(), ordered: string[] = []
  for (const id of ids) {
    const stack: { id: string; exit: boolean }[] = [{ id, exit: false }]
    while (stack.length > 0) {
      const item = stack.pop() as { id: string; exit: boolean }
      if (item.exit) { ordered.push(item.id); continue }
      if (visited.has(item.id)) continue
      visited.add(item.id); stack.push({ id: item.id, exit: true })
      for (const next of outgoing.get(item.id) ?? []) if (!visited.has(next)) stack.push({ id: next, exit: false })
    }
  }
  const component = new Map<string, number>(), groups: string[][] = []
  for (const id of ordered.toReversed()) {
    if (component.has(id)) continue
    const group: string[] = [], index = groups.length, stack = [id]
    while (stack.length > 0) {
      const next = stack.pop() as string
      if (component.has(next)) continue
      component.set(next, index); group.push(next)
      for (const previous of incoming.get(next) ?? []) if (!component.has(previous)) stack.push(previous)
    }
    groups.push(group)
  }
  const ranks = groups.map(() => 0), cycles = new Set<string>()
  for (const [index, group] of groups.entries()) {
    if (group.length > 1 || group.some(id => outgoing.get(id)?.includes(id))) for (const id of group) cycles.add(id)
    for (const id of group) for (const target of outgoing.get(id) ?? []) {
      const next = component.get(target) as number
      if (next !== index) ranks[next] = Math.max(ranks[next] as number, (ranks[index] as number) + 1)
    }
  }
  return {
    stages: new Map(ids.map(id => [id, ranks[component.get(id) as number] as number])),
    cycles,
    components: component,
  }
}
