/** Authorized task and milestone rows for recorded-date and dependency timelines. */
import type { PageRecord, ProjectOverview, StructuredPlanState, TaskRelations, TeamTask } from '@moonweaveai/cantilune-space/types'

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

/**
 * Project actual dependencies, formal phase ordering, and milestone mappings without fetching missing items.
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
    const phase = phases.find(phase => phase.taskIds.includes(task.id))
    const attention = project.attentionTaskIds.includes(task.id) || task.group === 'needsAttention'
    return { id: `task:${task.id}`, taskId: task.id, kind: 'task', title: task.title,
      phaseId: phase?.id ?? null, phaseTitle: phase?.title ?? null,
      tone: phase === undefined ? -1 : phases.indexOf(phase) % 5,
      completion: task.status === 'done' && !attention ? 1
        : task.startedAt !== null || task.group === 'inProgress' || task.status === 'done' ? 0.5 : 0,
      state: task.status, stage: 0, cycle: false, attention, acceptance: [], acceptanceBasis: null, acceptanceRecordedAt: null,
      startedAt: timestamp(task.startedAt),
      activityAt: task.startedAt === null || task.acceptedAt !== null ? null : timestamp(task.updatedAt),
      finishedAt: attention ? null : timestamp(task.acceptedAt), dueAt: timestamp(pageById.get(task.id)?.dueAt ?? null) }
  })
  for (const milestone of project.milestones) {
    const declared = active?.milestones.find(item => item.id === milestone.id)
    const phase = phases.find(phase => phase.id === declared?.phaseId)
    const acceptance = plan?.milestoneAcceptances.find(item => item.version === plan.activeVersion && item.milestoneId === milestone.id)
    nodes.push({ id: `milestone:${milestone.id}`, taskId: null, kind: 'milestone', title: milestone.title,
      phaseId: phase?.id ?? null, phaseTitle: phase?.title ?? null,
      tone: phase === undefined ? -1 : phases.indexOf(phase) % 5,
      completion: milestone.state === 'accepted' ? 1 : milestone.taskCounts.total === 0 ? 0
        : Math.min(0.95, milestone.taskCounts.completed / milestone.taskCounts.total),
      state: milestone.state, stage: 0, cycle: false, attention: milestone.state === 'needs_attention', acceptance: declared?.acceptance ?? [],
      acceptanceBasis: acceptance?.basis ?? null, acceptanceRecordedAt: timestamp(acceptance?.acceptedAt ?? null),
      startedAt: null, activityAt: null, finishedAt: milestone.state === 'accepted' ? timestamp(milestone.acceptedAt) : null, dueAt: null })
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
  const links = [...edges.values()]
  const layout = dependencyStages(nodes.map(node => node.id), links)
  const projected = nodes.map(node => ({ ...node, stage: layout.stages.get(node.id) ?? 0, cycle: layout.cycles.has(node.id) }))
    .toSorted((a, b) => a.stage - b.stage || a.tone - b.tone || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title))
  const dates = projected.flatMap(node => [node.startedAt, node.activityAt, node.finishedAt, node.dueAt].filter(value => value !== null))
  const first = dates.length === 0 ? null : Math.min(...dates)
  const last = dates.length === 0 ? null : Math.max(...dates)
  return { nodes: projected, edges: links, unavailable: unavailable.size,
    stages: Math.max(1, ...projected.map(node => node.stage + 1)),
    dates: first === null || last === null ? null : { start: first, end: last === first ? last + 86_400_000 : last } }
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

function dependencyStages(ids: readonly string[], edges: readonly ProjectMapEdge[]): {
  stages: Map<string, number>
  cycles: Set<string>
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
  return { stages: new Map(ids.map(id => [id, ranks[component.get(id) as number] as number])), cycles }
}
