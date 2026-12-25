/**
 * The Memory map as a property graph: names and memories are nodes, stored relations and mentions are links.
 * Nothing is inferred here. A link exists only because a relation was stored or a memory names an entity.
 */
import type { CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import { iconForObjectKind, type MemoryIconName } from '../design/icons.tsx'
import { normalizeEntityKey, type MemoryWorkspaceModel } from '../state/model.ts'

/** Kinds of node on the map; each has one colour and one icon. */
export type MapKind = 'person' | 'agent' | 'project' | 'task' | 'document' | 'technology' | 'concept' | 'memory'

/** Kinds in legend order. */
export const MAP_KINDS: readonly MapKind[] = ['person', 'agent', 'project', 'task', 'document', 'technology', 'concept', 'memory']

/** Colour, icon and names of one kind. */
export interface MapKindMeta {
  readonly hue: CategoryHue
  readonly icon: MemoryIconName
  readonly one: KnowledgeKey
  readonly many: KnowledgeKey
}

const KIND_META: Readonly<Record<MapKind, MapKindMeta>> = {
  person: { hue: 'rose', icon: 'user', one: 'memory.map.kind.person', many: 'memory.map.kinds.person' },
  agent: { hue: 'indigo', icon: 'bot', one: 'memory.map.kind.agent', many: 'memory.map.kinds.agent' },
  project: { hue: 'orange', icon: 'folder-kanban', one: 'memory.map.kind.project', many: 'memory.map.kinds.project' },
  task: { hue: 'amber', icon: 'check-circle', one: 'memory.map.kind.task', many: 'memory.map.kinds.task' },
  document: { hue: 'sky', icon: 'doc', one: 'memory.map.kind.document', many: 'memory.map.kinds.document' },
  technology: { hue: 'violet', icon: 'puzzle', one: 'memory.map.kind.technology', many: 'memory.map.kinds.technology' },
  concept: { hue: 'emerald', icon: 'tag', one: 'memory.map.kind.concept', many: 'memory.map.kinds.concept' },
  memory: { hue: 'slate', icon: 'book-open', one: 'memory.map.kind.memory', many: 'memory.map.kinds.memory' },
}

/**
 * Colour, icon and names of a kind.
 * @param kind - node kind.
 * @returns its presentation.
 */
export function mapKindMeta(kind: MapKind): MapKindMeta {
  return KIND_META[kind]
}

/** One node of the map. */
export interface MapNode {
  readonly id: string
  readonly kind: MapKind
  readonly title: string
  readonly icon: MemoryIconName
  /** Description stored for a name, or the statement of a memory. */
  readonly text: string
  /** Earliest stored date in milliseconds; `0` when none is stored. */
  readonly fromMs: number
  /** Latest stored date in milliseconds; `0` when none is stored. */
  readonly changedMs: number
  /** Number of links, which decides the size. */
  readonly degree: number
  /** Memory behind a `memory` node. */
  readonly factId?: string
  /** Memories that name this entity. */
  readonly factIds: readonly string[]
}

/** One link of the map. */
export interface MapLink {
  readonly id: string
  readonly source: string
  readonly target: string
  /** Stored relation in plain words; absent for a memory that names its target. */
  readonly relation?: string
  /** Stored relation record, which a person can end. */
  readonly edgeId?: string
  readonly fromMs: number
  /** Set when the relation is stored as ended. */
  readonly untilMs?: number
  /** Memory the relation was learned from. */
  readonly factId?: string
}

/** One column of the time strip. */
export interface MapTimeStep {
  readonly startMs: number
  readonly endMs: number
  readonly total: number
}

/** The whole map. */
export interface MapGraph {
  readonly nodes: readonly MapNode[]
  readonly nodeById: ReadonlyMap<string, MapNode>
  readonly links: readonly MapLink[]
  readonly linksOf: ReadonlyMap<string, readonly MapLink[]>
  readonly kindCounts: Readonly<Record<MapKind, number>>
  /** Stored relation words with their number of current links, most frequent first. */
  readonly relations: readonly { readonly name: string; readonly count: number }[]
  readonly steps: readonly MapTimeStep[]
}

/** Kinds a person can give a name. */
export const NAME_KINDS: readonly MapKind[] = MAP_KINDS.filter(kind => kind !== 'memory')

/**
 * Kind of a stored entity type; a type Orsus does not know is a topic.
 * @param objectType - stored type.
 * @returns the kind it is shown as.
 */
export function kindOf(objectType: string): MapKind {
  const type = objectType.toLowerCase()
  switch (type) {
    case 'person':
    case 'agent':
    case 'project':
    case 'task':
    case 'document':
    case 'technology':
      return type
    default:
      return 'concept'
  }
}

/** A stored relation such as `works_on` in plain words. */
const relationWords = (raw: string): string => raw.replace(/[_-]+/gu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase()

const dateMs = (value: string | undefined): number => value === undefined ? 0 : Date.parse(value) || 0

const STEPS = 24

function timeSteps(stamps: readonly number[]): readonly MapTimeStep[] {
  const known = stamps.filter(ms => ms > 0).sort((a, b) => a - b)
  const first = known[0]
  if (first === undefined) return []
  const last = Math.max(first + 86_400_000, known.at(-1) ?? first)
  const span = (last - first) / STEPS
  const undated = stamps.length - known.length
  return Array.from({ length: STEPS }, (_, index) => {
    const endMs = index === STEPS - 1 ? last : Math.round(first + (index + 1) * span)
    return {
      startMs: Math.round(first + index * span),
      endMs,
      total: undated + known.filter(ms => ms <= endMs).length,
    }
  })
}

/**
 * Build the map from the stored memories, names and relations.
 * @param model - workspace model projected with ended relations included.
 * @param facts - memories that are currently kept.
 * @returns nodes, links, legend counts and time steps.
 */
export function buildMapGraph(model: MemoryWorkspaceModel, facts: readonly MemoryExplorerFact[]): MapGraph {
  const kept = new Set(facts.map(fact => fact.id))
  const links: MapLink[] = []
  const related = new Set<string>()
  const pair = (a: string, b: string): string => a < b ? `${a}|${b}` : `${b}|${a}`
  for (const edge of model.edges) {
    const relation = relationWords(edge.predicate)
    const untilMs = dateMs(edge.invalidatedAt) || dateMs(edge.validTo)
    links.push({
      id: edge.id, source: edge.source, target: edge.target, edgeId: edge.id, fromMs: dateMs(edge.validFrom),
      ...(relation === '' ? {} : { relation }),
      ...(untilMs === 0 ? {} : { untilMs }),
      ...(edge.factId === undefined || !kept.has(edge.factId) ? {} : { factId: edge.factId }),
    })
    if (untilMs === 0) related.add(pair(edge.source, edge.target))
  }
  for (const fact of facts) {
    const named = [...new Set([fact.entity, ...fact.entities]
      .filter((name): name is string => name !== undefined && name.trim() !== '')
      .map(name => `ent:${normalizeEntityKey(name)}`))].filter(id => model.nodeById.has(id))
    const [main, ...others] = named
    if (main === undefined) continue
    const mention = (target: string): void => {
      links.push({ id: `mention:${fact.id}:${target}`, source: fact.id, target, fromMs: dateMs(fact.validFrom), factId: fact.id })
    }
    mention(main)
    // A further name that already has a stored relation to the main one is reached through that relation.
    for (const other of others) if (!related.has(pair(main, other))) mention(other)
  }

  const linksOf = new Map<string, MapLink[]>()
  const degree = new Map<string, number>()
  const firstMs = new Map<string, number>()
  for (const link of links) {
    for (const id of [link.source, link.target]) {
      const list = linksOf.get(id)
      if (list === undefined) linksOf.set(id, [link])
      else list.push(link)
      if (link.untilMs === undefined) degree.set(id, (degree.get(id) ?? 0) + 1)
      if (link.fromMs > 0) firstMs.set(id, Math.min(firstMs.get(id) ?? Infinity, link.fromMs))
    }
  }

  const nodes: MapNode[] = []
  for (const entity of model.nodes) {
    const kind = kindOf(entity.objectType)
    nodes.push({
      id: entity.id, kind, title: entity.title, icon: KIND_META[kind].icon, text: entity.summary,
      fromMs: firstMs.get(entity.id) ?? entity.updatedAt, changedMs: entity.updatedAt,
      degree: degree.get(entity.id) ?? 0, factIds: entity.factIds.filter(id => kept.has(id)),
    })
  }
  for (const fact of facts) {
    const recorded = dateMs(fact.recordedFrom) || dateMs(fact.validFrom)
    nodes.push({
      id: fact.id, kind: 'memory', title: fact.statement.trim().replace(/\.$/u, ''),
      icon: iconForObjectKind(fact.kind), text: fact.statement,
      fromMs: recorded, changedMs: dateMs(fact.validFrom), degree: degree.get(fact.id) ?? 0, factId: fact.id, factIds: [],
    })
  }

  const kindCounts: Record<MapKind, number> = {
    person: 0, agent: 0, project: 0, task: 0, document: 0, technology: 0, concept: 0, memory: 0,
  }
  for (const node of nodes) kindCounts[node.kind] += 1
  const relationCounts = new Map<string, number>()
  for (const link of links) {
    if (link.relation !== undefined && link.untilMs === undefined) {
      relationCounts.set(link.relation, (relationCounts.get(link.relation) ?? 0) + 1)
    }
  }
  return {
    nodes,
    nodeById: new Map(nodes.map(node => [node.id, node])),
    links,
    linksOf,
    kindCounts,
    relations: [...relationCounts].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    steps: timeSteps(facts.map(fact => dateMs(fact.recordedFrom) || dateMs(fact.validFrom))),
  }
}

/** Which part of the map is shown. */
export interface MapScope {
  readonly hiddenKinds: ReadonlySet<MapKind>
  /** Memories stay folded into their names, except those of `opened` nodes. */
  readonly foldMemories: boolean
  readonly opened: ReadonlySet<string>
  /** Only this node and what is linked to it within `steps` links. */
  readonly around?: { readonly id: string; readonly steps: number }
  /** State of the map at this moment; the present when absent. */
  readonly atMs?: number
  /** Most names shown at once, the most linked first. */
  readonly limit: number
  /** Most memories shown at once, the latest first. */
  readonly memoryLimit: number
}

/** Shown nodes and links. */
export interface MapView {
  readonly nodes: readonly MapNode[]
  readonly links: readonly MapLink[]
  /** Names and memories left out by the limits. */
  readonly more: number
}

const holdsAt = (link: MapLink, atMs: number | undefined): boolean => atMs === undefined
  ? link.untilMs === undefined
  : link.fromMs <= atMs && (link.untilMs === undefined || link.untilMs > atMs)

/**
 * Nodes within a number of links of one node.
 * @param graph - the whole map.
 * @param id - start node.
 * @param steps - most links to follow.
 * @param allowed - whether a link may be followed.
 * @returns ids including the start.
 */
export function neighbourhood(graph: MapGraph, id: string, steps: number, allowed: (link: MapLink) => boolean): ReadonlySet<string> {
  const found = new Set([id])
  let edge = [id]
  for (let step = 0; step < steps && edge.length > 0; step += 1) {
    const next: string[] = []
    for (const from of edge) {
      for (const link of graph.linksOf.get(from) ?? []) {
        if (!allowed(link)) continue
        const other = link.source === from ? link.target : link.source
        if (!found.has(other)) { found.add(other); next.push(other) }
      }
    }
    edge = next
  }
  return found
}

/**
 * Choose what the map shows.
 * @param graph - the whole map.
 * @param scope - filters, folding, neighbourhood and moment.
 * @returns shown nodes and links.
 */
export function viewOf(graph: MapGraph, scope: MapScope): MapView {
  const near = scope.around === undefined
    ? undefined
    : neighbourhood(graph, scope.around.id, scope.around.steps, link => holdsAt(link, scope.atMs))
  const wanted = (node: MapNode): boolean => !scope.hiddenKinds.has(node.kind)
    && (near === undefined || near.has(node.id))
    && (scope.atMs === undefined || node.fromMs <= scope.atMs)
  const names = graph.nodes.filter(node => node.kind !== 'memory' && wanted(node))
  const kept = new Set((near === undefined
    ? [...names].sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title)).slice(0, scope.limit)
    : names).map(node => node.id))
  for (const id of scope.opened) {
    const node = graph.nodeById.get(id)
    if (node !== undefined && wanted(node)) kept.add(id)
  }
  const memoryShown = (node: MapNode): boolean => !scope.foldMemories || near !== undefined || scope.opened.has(node.id)
    || (graph.linksOf.get(node.id) ?? []).some(link => scope.opened.has(link.target))
  const memories = graph.nodes.filter(node => node.kind === 'memory' && wanted(node) && memoryShown(node))
  const latest = new Set([...memories].sort((a, b) => Number(scope.opened.has(b.id)) - Number(scope.opened.has(a.id))
    || Number(b.id === scope.around?.id) - Number(a.id === scope.around?.id) || b.changedMs - a.changedMs)
    .slice(0, scope.memoryLimit).map(node => node.id))
  const nodes = graph.nodes.filter(node => node.kind === 'memory' ? latest.has(node.id) : kept.has(node.id))
  const shown = new Set(nodes.map(node => node.id))
  return {
    nodes,
    links: graph.links.filter(link => holdsAt(link, scope.atMs) && shown.has(link.source) && shown.has(link.target)),
    more: names.filter(node => !kept.has(node.id)).length + memories.length - latest.size,
  }
}
