/**
 * Pure data projection and filtering model for the production Memory Workspace.
 * Converts live `MemoryExplorerSnapshot` (+ optional bi-temporal `MemoryExplorerGraphQueryResult`)
 * into unified nodes, aggregated edges, communities, adjacency maps, and filtered List/Graph slices.
 */

import type {
  MemoryExplorerClientAcl,
  MemoryExplorerClientAnalytics,
  MemoryExplorerConsolidationRun,
  MemoryExplorerEdge,
  MemoryExplorerEntityAlias,
  MemoryExplorerEntitySummary,
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerGovernanceItem,
  MemoryExplorerGraphQueryResult,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerLifecycleEvent,
  MemoryExplorerProceduralSkill,
  MemoryExplorerSnapshot,
  MemoryExplorerTrust,
  MemoryExplorerVault,
} from '../../../types.ts'
import {
  extractEmbeddedObjectReference,
  formatCleanMemoryText,
  isOpaqueIdentifier,
  type EmbeddedObjectReferenceKind,
} from '../../../text-sanitize.ts'
import { iconForObjectKind, type MemoryIconName } from '../design/icons.tsx'

export { extractEmbeddedObjectReference, formatCleanMemoryText, isOpaqueIdentifier }

/** Sidebar navigation slice identifier. */
export type MemoryNavSection =
  | 'all'
  | 'models'
  | 'recent'
  | 'pinned'
  | 'review'
  | 'procedures'
  | 'entities'
  | 'sources'
  | `layer:${MemoryExplorerLayer}`
  | `comm:${string}`

/** Top-level workspace view mode (`List` or `Graph`). */
export type MemoryViewMode = 'list' | 'graph'

/** Graph exploration scope (`Global` overview or `Local` ego neighborhood). */
export type GraphScopeMode = 'global' | 'local'

/** List sorting criterion. */
export type MemorySortBy = 'updated' | 'title' | 'connections'

/** List grouping criterion. */
export type MemoryGroupBy = 'none' | 'date' | 'type' | 'scope'

/** Graph node color scheme. */
export type GraphColorMode = 'community' | 'neutral'

/** Graph node sizing mode. */
export type GraphNodeScale = 'degree' | 'uniform'

/** Camera transform snapshot preserved across Global/Local scope transitions. */
export interface CameraSnapshot {
  readonly tx: number
  readonly ty: number
  readonly zoom: number
}

/** Graph appearance settings managed in Settings Dialog. */
export interface GraphAppearancePrefs {
  readonly colorMode: GraphColorMode
  readonly nodeScale: GraphNodeScale
  readonly edgeOpacity: number
  readonly showRelationLabels: boolean
}

/** Graph force-directed physics parameters managed in Settings Dialog. */
export interface GraphPhysicsPrefs {
  readonly repulsion: number
  readonly linkDistance: number
  readonly collisionGap: number
}

/** Unified entity node projected for the Knowledge Graph and Entities directory. */
export interface MemoryGraphNode {
  readonly id: string
  readonly title: string
  readonly objectType: string
  readonly icon: MemoryIconName
  readonly scopeLayer: MemoryExplorerLayer
  readonly summary: string
  readonly mentionCount: number
  readonly updatedAt: number
  readonly degree: number
  readonly importance: number
  readonly communityId: string
  readonly communityIndex: number
  readonly factIds: readonly string[]
  readonly aliases: readonly string[]
}

/** Aggregated knowledge graph edge combining duplicate evidence records on the same triple. */
export interface MemoryGraphEdge {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly predicate: string
  readonly scopeLayer: MemoryExplorerLayer
  readonly weight: number
  readonly active: boolean
  readonly validFrom: string
  readonly validTo?: string | undefined
  readonly recordedAt: string
  readonly invalidatedAt?: string | undefined
  readonly supersededByEdgeId?: string | undefined
  readonly factId?: string | undefined
  readonly evidenceCount: number
  readonly evidenceEdges: readonly MemoryExplorerEdge[]
}

/** Topic community cluster projected for Sidebar navigation and Graph macro labels. */
export interface MemoryGraphCommunity {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly colorIndex: number
  readonly nodeIds: readonly string[]
  readonly factCount: number
  readonly activeEdgeCount: number
}

/** One adjacency entry for fast BFS local-graph traversal. */
export interface GraphNeighborLink {
  readonly edgeId: string
  readonly neighborId: string
  readonly predicate: string
  readonly direction: 'out' | 'in'
}

/** Complete projected model derived from the active server snapshot. */
export interface MemoryWorkspaceModel {
  readonly facts: readonly MemoryExplorerFact[]
  readonly factById: ReadonlyMap<string, MemoryExplorerFact>
  readonly archivedHistory: readonly MemoryExplorerFact[]
  readonly nodes: readonly MemoryGraphNode[]
  readonly nodeById: ReadonlyMap<string, MemoryGraphNode>
  readonly nodeByKey: ReadonlyMap<string, MemoryGraphNode>
  readonly edges: readonly MemoryGraphEdge[]
  readonly edgeById: ReadonlyMap<string, MemoryGraphEdge>
  readonly communities: readonly MemoryGraphCommunity[]
  readonly communityById: ReadonlyMap<string, MemoryGraphCommunity>
  readonly adjacency: ReadonlyMap<string, readonly GraphNeighborLink[]>
  readonly episodes: readonly MemoryExplorerEpisode[]
  readonly governanceQueue: readonly MemoryExplorerGovernanceItem[]
  readonly proceduralSkills: readonly MemoryExplorerProceduralSkill[]
  readonly entityAliases: readonly MemoryExplorerEntityAlias[]
  readonly clientAcls: readonly MemoryExplorerClientAcl[]
  readonly clientAnalytics: readonly MemoryExplorerClientAnalytics[]
  readonly vaults: readonly MemoryExplorerVault[]
  readonly consolidationRuns: readonly MemoryExplorerConsolidationRun[]
  readonly lifecycleEvents: readonly MemoryExplorerLifecycleEvent[]
}

/** Active contextual selection driving the right Inspector. */
export type MemorySelection =
  | { readonly kind: 'none' }
  | { readonly kind: 'fact'; readonly id: string }
  | { readonly kind: 'node'; readonly id: string }
  | { readonly kind: 'edge'; readonly id: string }
  | { readonly kind: 'community'; readonly id: string }
  | { readonly kind: 'multi-facts'; readonly ids: readonly string[] }
  | { readonly kind: 'multi-nodes'; readonly ids: readonly string[] }

/** Active toolbar & sidebar filters applied to the workspace. */
export interface MemoryWorkspaceFilters {
  readonly section: MemoryNavSection
  readonly search: string
  readonly kinds: readonly MemoryExplorerKind[]
  readonly layers: readonly MemoryExplorerLayer[]
  readonly trust: MemoryExplorerTrust | 'all'
  readonly status: 'all' | 'active' | 'paused'
  readonly includeArchived: boolean
  readonly asOf?: string | undefined
  readonly sortBy: MemorySortBy
  readonly groupBy: MemoryGroupBy
}

/** Filtered List and Graph projection ready for rendering. */
export interface DerivedWorkspaceView {
  readonly listFacts: readonly MemoryExplorerFact[]
  readonly graphNodes: readonly MemoryGraphNode[]
  readonly graphEdges: readonly MemoryGraphEdge[]
  readonly matchedNodeIds: ReadonlySet<string>
  readonly highlightedEdgeIds: ReadonlySet<string>
  readonly allCount: number
  readonly recentCount: number
  readonly pinnedCount: number
  readonly kindCounts: Readonly<Record<MemoryExplorerKind, number>>
  readonly layerCounts: Readonly<Record<MemoryExplorerLayer, number>>
  readonly communities: readonly MemoryGraphCommunity[]
}

/** Default physics tuning matching Cosmograph-style calm natural clustering. */
export const DEFAULT_GRAPH_PHYSICS: GraphPhysicsPrefs = {
  repulsion: 1.0,
  linkDistance: 1.0,
  collisionGap: 1.0,
}

/** Default appearance preferences. */
export const DEFAULT_GRAPH_APPEARANCE: GraphAppearancePrefs = {
  colorMode: 'community',
  nodeScale: 'degree',
  edgeOpacity: 0.72,
  showRelationLabels: false,
}

/** Structured object reference chip metadata derived from a fact or episode source. */
export interface MemoryObjectReference {
  readonly kind: EmbeddedObjectReferenceKind
  readonly label?: string | undefined
  readonly clickableSession: boolean
}

/**
 * Derive a typed object citation reference (with icon kind and clean human label, never a raw UUID)
 * from a fact's structured metadata, resolved source title, source session prefix, or embedded legacy
 * `Task <uuid> "Title"` markers.
 * @param fact - serialized Memory Explorer fact.
 * @returns typed object reference for rendering a citation icon chip.
 */
export function extractFactReference(fact: MemoryExplorerFact): MemoryObjectReference {
  const embedded = extractEmbeddedObjectReference(fact.statement)
  const metaKind = typeof fact.metadata?.['refKind'] === 'string' ? fact.metadata['refKind'] : undefined
  const metaLabelRaw = typeof fact.metadata?.['refLabel'] === 'string' ? fact.metadata['refLabel'].trim() : undefined
  const metaLabel = metaLabelRaw !== undefined && !isOpaqueIdentifier(metaLabelRaw) ? metaLabelRaw : undefined
  const src = fact.sourceSessionId
  const cleanSourceTitle = fact.sourceTitle !== undefined && !isOpaqueIdentifier(fact.sourceTitle)
    ? fact.sourceTitle.trim()
    : undefined

  let kind: MemoryObjectReference['kind'] = 'session'
  if (metaKind === 'task' || src.startsWith('task:')) kind = 'task'
  else if (metaKind === 'page' || src.startsWith('page:')) kind = 'page'
  else if (metaKind === 'project' || src.startsWith('project:')) kind = 'project'
  else if (metaKind === 'comms' || src.startsWith('comms:')) kind = 'comms'
  else if (metaKind === 'goal' || src.startsWith('goal:')) kind = 'goal'
  else if (metaKind === 'manual' || src.startsWith('explorer:')) kind = 'manual'
  else if (embedded !== undefined) kind = embedded.kind

  const clickableSession = kind === 'session'
    && !src.startsWith('page:')
    && !src.startsWith('comms:')
    && !src.startsWith('project:')
    && !src.startsWith('task:')
    && !src.startsWith('goal:')
    && !src.startsWith('explorer:')

  const label = cleanSourceTitle ?? metaLabel ?? embedded?.label
  return {
    kind,
    ...(label === undefined ? {} : { label }),
    clickableSession,
  }
}

/**
 * Sanitize a serialized fact for UI display: extracts embedded `Task <uuid> "Title"` references into
 * structured `refKind`/`refLabel` metadata before stripping raw UUIDs and legacy prefixes from prose.
 * @param fact - raw or partially sanitized Memory Explorer fact.
 * @returns display-safe fact free of raw opaque UUIDs.
 */
export function sanitizeFactForDisplay(fact: MemoryExplorerFact): MemoryExplorerFact {
  const embedded = extractEmbeddedObjectReference(fact.statement)
  const statement = formatCleanMemoryText(fact.statement)
  const entities = fact.entities.filter(e => !isOpaqueIdentifier(e))
  const entity = fact.entity !== undefined && !isOpaqueIdentifier(fact.entity) ? fact.entity : undefined
  const existingSourceTitle = fact.sourceTitle !== undefined && !isOpaqueIdentifier(fact.sourceTitle)
    ? fact.sourceTitle
    : undefined
  const existingMetaKind = typeof fact.metadata?.['refKind'] === 'string' ? fact.metadata['refKind'] : undefined
  const existingMetaLabel = typeof fact.metadata?.['refLabel'] === 'string' ? fact.metadata['refLabel'] : undefined

  const metadata = embedded !== undefined && (existingMetaKind === undefined || existingMetaLabel === undefined)
    ? {
      ...fact.metadata,
      ...(existingMetaKind === undefined ? { refKind: embedded.kind } : {}),
      ...(existingMetaLabel === undefined && embedded.label !== undefined ? { refLabel: embedded.label } : {}),
    }
    : fact.metadata

  const sourceTitle = existingSourceTitle ?? embedded?.label
  return {
    ...fact,
    statement,
    entities,
    entity,
    sourceTitle,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

/**
 * Normalize an entity display string for case-insensitive lookup.
 * @param name - entity display label.
 * @returns trimmed lowercase key.
 */
export function normalizeEntityKey(name: string): string {
  return name.trim().toLowerCase()
}

/**
 * Project a live `MemoryExplorerSnapshot` (plus optional bi-temporal graph override) into a unified workspace model.
 * Keeps orphan entities without edges reachable and aggregates parallel relationship evidence into clean graph edges.
 * @param snapshot - latest Memory Explorer snapshot from Host.
 * @param graphOverride - optional time-travel graph slice from `queryGraph`.
 * @param includeHistoricalEdges - whether invalidated edges appear in the graph.
 * @returns projected workspace model.
 */
export function projectMemoryModel(
  snapshot: MemoryExplorerSnapshot | null,
  graphOverride?: MemoryExplorerGraphQueryResult | null,
  includeHistoricalEdges = false,
): MemoryWorkspaceModel {
  if (snapshot === null) {
    return {
      facts: [],
      factById: new Map(),
      archivedHistory: [],
      nodes: [],
      nodeById: new Map(),
      nodeByKey: new Map(),
      edges: [],
      edgeById: new Map(),
      communities: [],
      communityById: new Map(),
      adjacency: new Map(),
      episodes: [],
      governanceQueue: [],
      proceduralSkills: [],
      entityAliases: [],
      clientAcls: [],
      clientAnalytics: [],
      vaults: [],
      consolidationRuns: [],
      lifecycleEvents: [],
    }
  }

  const facts = snapshot.facts.map(sanitizeFactForDisplay)
  const factById = new Map<string, MemoryExplorerFact>()
  for (const fact of facts) factById.set(fact.id, fact)

  const rawEdges = graphOverride?.edges ?? snapshot.edges
  const rawCommunities = graphOverride?.communities ?? snapshot.communities ?? []
  const rawSummaries = graphOverride?.entitySummaries ?? snapshot.entitySummaries ?? []
  const rawAliases = snapshot.entityAliases ?? []

  // Group aliases by canonical entity key
  const aliasesByCanonical = new Map<string, string[]>()
  for (const entry of rawAliases) {
    if (isOpaqueIdentifier(entry.canonicalName) || isOpaqueIdentifier(entry.alias)) continue
    const key = normalizeEntityKey(entry.canonicalName)
    const list = aliasesByCanonical.get(key) ?? []
    if (!list.includes(entry.alias)) list.push(entry.alias)
    aliasesByCanonical.set(key, list)
  }

  // Index entity summaries
  const summaryByKey = new Map<string, MemoryExplorerEntitySummary>()
  for (const summary of rawSummaries) {
    if (isOpaqueIdentifier(summary.entityName)) continue
    const key = normalizeEntityKey(summary.entityName)
    if (key.length > 0 && !summaryByKey.has(key)) {
      summaryByKey.set(key, {
        ...summary,
        summary: formatCleanMemoryText(summary.summary),
      })
    }
  }

  // Collect every entity name across edges, summaries, and facts (so orphan entities are never dropped)
  const entityMeta = new Map<string, {
    name: string
    scopeLayer: MemoryExplorerLayer
    updatedAt: number
    factIds: Set<string>
  }>()

  const touchEntity = (
    rawName: string,
    scopeLayer: MemoryExplorerLayer,
    updatedIso: string,
    factId?: string,
  ): string | null => {
    const trimmed = rawName.trim()
    if (isOpaqueIdentifier(trimmed)) return null
    const key = normalizeEntityKey(trimmed)
    if (key.length === 0) return null
    const ts = Date.parse(updatedIso) || 0
    const existing = entityMeta.get(key)
    if (existing === undefined) {
      const factIds = new Set<string>()
      if (factId !== undefined) factIds.add(factId)
      entityMeta.set(key, { name: trimmed, scopeLayer, updatedAt: ts, factIds })
    } else {
      if (ts > existing.updatedAt) existing.updatedAt = ts
      if (factId !== undefined) existing.factIds.add(factId)
    }
    return key
  }

  for (const summary of rawSummaries) {
    touchEntity(summary.entityName, 'space', summary.updatedAt)
  }
  for (const fact of facts) {
    for (const ent of fact.entities) {
      touchEntity(ent, fact.scopeLayer, fact.validFrom, fact.id)
    }
    if (fact.entity !== undefined) {
      touchEntity(fact.entity, fact.scopeLayer, fact.validFrom, fact.id)
    }
  }

  // Filter & aggregate parallel edges by (sourceKey | relation | targetKey | active)
  const visibleRawEdges = includeHistoricalEdges
    ? rawEdges
    : rawEdges.filter(edge => edge.invalidatedAt === undefined)

  const edgeGroups = new Map<string, {
    primary: MemoryExplorerEdge
    evidence: MemoryExplorerEdge[]
    sourceKey: string
    targetKey: string
  }>()

  for (const edge of visibleRawEdges) {
    const sKey = touchEntity(edge.sourceEntity, edge.scopeLayer, edge.validFrom, edge.factId)
    const tKey = touchEntity(edge.targetEntity, edge.scopeLayer, edge.validFrom, edge.factId)
    if (sKey === null || tKey === null || sKey === tKey) continue
    const active = edge.invalidatedAt === undefined
    const groupKey = `${sKey}|${edge.relation.trim().toLowerCase()}|${tKey}|${active ? '1' : '0'}`
    const existing = edgeGroups.get(groupKey)
    if (existing === undefined) {
      edgeGroups.set(groupKey, { primary: edge, evidence: [edge], sourceKey: sKey, targetKey: tKey })
    } else {
      existing.evidence.push(edge)
      if (edge.validFrom > existing.primary.validFrom) existing.primary = edge
    }
  }

  const edges: MemoryGraphEdge[] = []
  const edgeById = new Map<string, MemoryGraphEdge>()
  const degreeByKey = new Map<string, number>()
  const adjacency = new Map<string, GraphNeighborLink[]>()

  for (const group of edgeGroups.values()) {
    const p = group.primary
    const sNodeId = `ent:${group.sourceKey}`
    const tNodeId = `ent:${group.targetKey}`
    const projected: MemoryGraphEdge = {
      id: p.id,
      source: sNodeId,
      target: tNodeId,
      predicate: p.relation,
      scopeLayer: p.scopeLayer,
      weight: Math.min(3, p.weight + Math.log1p(group.evidence.length - 1) * 0.35),
      active: p.invalidatedAt === undefined,
      validFrom: p.validFrom,
      ...(p.validTo === undefined ? {} : { validTo: p.validTo }),
      recordedAt: p.recordedAt,
      ...(p.invalidatedAt === undefined ? {} : { invalidatedAt: p.invalidatedAt }),
      ...(p.supersededByEdgeId === undefined ? {} : { supersededByEdgeId: p.supersededByEdgeId }),
      ...(p.factId === undefined ? {} : { factId: p.factId }),
      evidenceCount: group.evidence.length,
      evidenceEdges: group.evidence,
    }
    edges.push(projected)
    edgeById.set(projected.id, projected)
    degreeByKey.set(group.sourceKey, (degreeByKey.get(group.sourceKey) ?? 0) + 1)
    degreeByKey.set(group.targetKey, (degreeByKey.get(group.targetKey) ?? 0) + 1)

    const outArr = adjacency.get(sNodeId) ?? []
    outArr.push({ edgeId: projected.id, neighborId: tNodeId, predicate: projected.predicate, direction: 'out' })
    adjacency.set(sNodeId, outArr)

    const inArr = adjacency.get(tNodeId) ?? []
    inArr.push({ edgeId: projected.id, neighborId: sNodeId, predicate: projected.predicate, direction: 'in' })
    adjacency.set(tNodeId, inArr)
  }

  // Assign communities
  const commByEntityKey = new Map<string, { id: string; colorIndex: number }>()
  const communities: MemoryGraphCommunity[] = []
  const communityById = new Map<string, MemoryGraphCommunity>()

  for (const rawComm of rawCommunities) {
    const memberNodeIds: string[] = []
    for (const member of rawComm.memberEntities) {
      const key = normalizeEntityKey(member)
      if (!entityMeta.has(key)) continue
      const nodeId = `ent:${key}`
      memberNodeIds.push(nodeId)
      if (!commByEntityKey.has(key)) {
        commByEntityKey.set(key, { id: rawComm.id, colorIndex: rawComm.colorIndex })
      }
    }
    if (memberNodeIds.length > 0) {
      const cleanLabel = formatCleanMemoryText(rawComm.label)
      const memberSet = new Set(memberNodeIds)
      let activeFactCount = 0
      for (const fact of facts) {
        if (fact.archivedAt !== undefined || fact.invalidAt !== undefined) continue
        if (fact.entities.some(ent => memberSet.has(`ent:${normalizeEntityKey(ent)}`))) {
          activeFactCount += 1
        }
      }
      const comm: MemoryGraphCommunity = {
        id: rawComm.id,
        label: cleanLabel.length > 0 ? cleanLabel : (entityMeta.get(memberNodeIds[0]?.slice(4) ?? '')?.name ?? rawComm.id),
        summary: formatCleanMemoryText(rawComm.summary),
        colorIndex: rawComm.colorIndex,
        nodeIds: memberNodeIds,
        factCount: activeFactCount,
        activeEdgeCount: rawComm.activeEdgeCount,
      }
      communities.push(comm)
      communityById.set(comm.id, comm)
    }
  }

  const maxDeg = Math.max(1, ...degreeByKey.values())
  const nodes: MemoryGraphNode[] = []
  const nodeById = new Map<string, MemoryGraphNode>()
  const nodeByKey = new Map<string, MemoryGraphNode>()

  for (const [key, meta] of entityMeta.entries()) {
    const summary = summaryByKey.get(key)
    const comm = commByEntityKey.get(key)
    const deg = degreeByKey.get(key) ?? 0
    const mentions = summary?.mentionCount ?? Math.max(1, meta.factIds.size + deg)
    const objectType = summary?.entityType ?? 'concept'
    const node: MemoryGraphNode = {
      id: `ent:${key}`,
      title: summary?.entityName ?? meta.name,
      objectType,
      icon: iconForObjectKind(objectType),
      scopeLayer: meta.scopeLayer,
      summary: summary?.summary ?? '',
      mentionCount: mentions,
      updatedAt: meta.updatedAt,
      degree: deg,
      importance: Math.min(1, (deg / maxDeg) * 0.65 + Math.min(1, mentions / 10) * 0.35),
      communityId: comm?.id ?? 'comm:unassigned',
      communityIndex: comm?.colorIndex ?? 0,
      factIds: [...meta.factIds],
      aliases: aliasesByCanonical.get(key) ?? [],
    }
    nodes.push(node)
    nodeById.set(node.id, node)
    nodeByKey.set(key, node)
  }

  nodes.sort((a, b) => b.degree - a.degree || b.mentionCount - a.mentionCount || a.title.localeCompare(b.title))

  return {
    facts,
    factById,
    archivedHistory: (snapshot.archivedHistory ?? []).map(sanitizeFactForDisplay),
    nodes,
    nodeById,
    nodeByKey,
    edges,
    edgeById,
    communities,
    communityById,
    adjacency,
    episodes: snapshot.episodes.map(ep => ({
      ...ep,
      summary: formatCleanMemoryText(ep.summary),
      ...(ep.sourceTitle !== undefined && !isOpaqueIdentifier(ep.sourceTitle)
        ? { sourceTitle: ep.sourceTitle }
        : { sourceTitle: undefined }),
    })),
    governanceQueue: (snapshot.governanceQueue ?? []).map(item => ({
      ...item,
      ...(item.entity !== undefined && !isOpaqueIdentifier(item.entity) ? { entity: item.entity } : { entity: undefined }),
      ...(item.existingStatement === undefined ? {} : { existingStatement: formatCleanMemoryText(item.existingStatement) }),
      ...(item.candidateStatement === undefined ? {} : { candidateStatement: formatCleanMemoryText(item.candidateStatement) }),
      ...(item.reason === undefined ? {} : { reason: formatCleanMemoryText(item.reason) }),
      ...(item.sourceCitations === undefined
        ? {}
        : {
          sourceCitations: item.sourceCitations.map(cite => ({
            ...cite,
            excerpt: formatCleanMemoryText(cite.excerpt),
          })),
        }),
      ...(item.skillContract === undefined
        ? {}
        : {
          skillContract: {
            ...item.skillContract,
            goalType: formatCleanMemoryText(item.skillContract.goalType),
            preconditions: item.skillContract.preconditions.map(entry => formatCleanMemoryText(entry)),
            steps: item.skillContract.steps.map(entry => formatCleanMemoryText(entry)),
            postconditions: item.skillContract.postconditions.map(entry => formatCleanMemoryText(entry)),
            ...(item.skillContract.failureSignals === undefined
              ? {}
              : { failureSignals: item.skillContract.failureSignals.map(entry => formatCleanMemoryText(entry)) }),
            ...(item.skillContract.recovery === undefined
              ? {}
              : { recovery: item.skillContract.recovery.map(entry => formatCleanMemoryText(entry)) }),
          },
        }),
    })),
    proceduralSkills: (snapshot.proceduralSkills ?? []).map(skill => ({
      ...skill,
      goalType: formatCleanMemoryText(skill.goalType),
      preconditions: skill.preconditions.map(entry => formatCleanMemoryText(entry)),
      steps: skill.steps.map(entry => formatCleanMemoryText(entry)),
      postconditions: skill.postconditions.map(entry => formatCleanMemoryText(entry)),
      failureSignals: skill.failureSignals.map(entry => formatCleanMemoryText(entry)),
      recovery: skill.recovery.map(entry => formatCleanMemoryText(entry)),
      ...(skill.sourceCitations === undefined
        ? {}
        : {
          sourceCitations: skill.sourceCitations.map(cite => ({
            ...cite,
            excerpt: formatCleanMemoryText(cite.excerpt),
          })),
        }),
    })),
    entityAliases: rawAliases,
    clientAcls: snapshot.clientAcls ?? [],
    clientAnalytics: snapshot.clientAnalytics ?? [],
    vaults: snapshot.vaults ?? [],
    consolidationRuns: snapshot.consolidationRuns,
    lifecycleEvents: (snapshot.lifecycleEvents ?? []).map(ev => ({
      ...ev,
      ...(ev.previousStatement === undefined ? {} : { previousStatement: formatCleanMemoryText(ev.previousStatement) }),
      ...(ev.newStatement === undefined ? {} : { newStatement: formatCleanMemoryText(ev.newStatement) }),
      ...(ev.reason === undefined ? {} : { reason: formatCleanMemoryText(ev.reason) }),
    })),
  }
}

/**
 * Determine whether any explicit toolbar filter is active.
 * @param filters - current filter configuration.
 * @returns true when at least one non-default filter is set.
 */
export function hasActiveWorkspaceFilters(filters: MemoryWorkspaceFilters): boolean {
  return filters.kinds.length > 0
    || filters.layers.length > 0
    || filters.trust !== 'all'
    || filters.status !== 'all'
    || filters.includeArchived
    || (filters.asOf !== undefined && filters.asOf.length > 0)
    || filters.search.trim().length > 0
}

/**
 * Derive filtered List facts and Graph nodes/edges for the active section, filters, and Global/Local scope.
 * @param model - projected workspace model.
 * @param filters - active section, filters, and sort preferences.
 * @param graphScope - `global` or `local`.
 * @param localFocusId - center node id when in `local` scope.
 * @param localHops - BFS hop radius (`1`, `2`, or `3`) when in `local` scope.
 * @param expandedNodeIds - extra manually expanded neighbor node ids in `local` scope.
 * @param highlightedEntities - optional entity names activated by Ask Memory PPR.
 * @param highlightedPaths - optional entity chains activated by Ask Memory PPR.
 * @returns filtered view slice ready for List and Graph rendering.
 */
export function deriveWorkspaceView(
  model: MemoryWorkspaceModel,
  filters: MemoryWorkspaceFilters,
  graphScope: GraphScopeMode,
  localFocusId: string | null,
  localHops: 1 | 2 | 3,
  expandedNodeIds: ReadonlySet<string>,
  highlightedEntities: readonly string[] = [],
  highlightedPaths: readonly { readonly entities: readonly string[] }[] = [],
): DerivedWorkspaceView {
  const kindCounts: Record<MemoryExplorerKind, number> = { fact: 0, preference: 0, procedure: 0, episode: 0 }
  const layerCounts: Record<MemoryExplorerLayer, number> = { global: 0, space: 0, project: 0, agent: 0, session: 0 }
  const sevenDaysAgo = Date.now() - 7 * 86_400_000

  const baseFacts = model.facts.filter((fact) => {
    const isArchived = fact.archivedAt !== undefined || fact.invalidAt !== undefined
    if (!filters.includeArchived && isArchived) return false
    if (filters.status === 'active' && (fact.paused === true || isArchived)) return false
    if (filters.status === 'paused' && fact.paused !== true) return false
    return true
  })

  let recentCount = 0
  let pinnedCount = 0
  for (const fact of baseFacts) {
    kindCounts[fact.kind] += 1
    layerCounts[fact.scopeLayer] += 1
    if ((Date.parse(fact.validFrom) || 0) >= sevenDaysAgo) recentCount += 1
    if (fact.pinned) pinnedCount += 1
  }

  const communities: MemoryGraphCommunity[] = model.communities.map((comm) => {
    const memberSet = new Set(comm.nodeIds)
    let factCount = 0
    for (const fact of baseFacts) {
      if (fact.entities.some(ent => memberSet.has(`ent:${normalizeEntityKey(ent)}`))) {
        factCount += 1
      }
    }
    return { ...comm, factCount }
  })

  const needle = filters.search.trim().toLowerCase()

  let commEntitySet: Set<string> | null = null
  if (filters.section.startsWith('comm:')) {
    const comm = model.communityById.get(filters.section.slice(5))
    if (comm !== undefined) commEntitySet = new Set(comm.nodeIds)
  }

  const listFacts = baseFacts.filter((fact) => {
    if (filters.kinds.length > 0 && !filters.kinds.includes(fact.kind)) return false
    if (filters.layers.length > 0 && !filters.layers.includes(fact.scopeLayer)) return false
    if (filters.trust !== 'all' && fact.trust !== filters.trust) return false

    if (filters.section === 'pinned' && !fact.pinned) return false
    if (filters.section === 'recent') {
      const ts = Date.parse(fact.validFrom) || 0
      if (ts < sevenDaysAgo) return false
    } else if (filters.section.startsWith('layer:')) {
      const targetLayer = filters.section.slice(6)
      if (fact.scopeLayer !== targetLayer) return false
    } else if (commEntitySet !== null) {
      const matchesComm = fact.entities.some(ent => commEntitySet.has(`ent:${normalizeEntityKey(ent)}`))
      if (!matchesComm) return false
    }

    if (needle.length > 0) {
      const haystack = `${fact.statement} ${fact.entities.join(' ')} ${fact.sourceTitle ?? ''} ${(fact.tags ?? []).join(' ')}`.toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  })

  const sortedFacts = [...listFacts].sort((left, right) => {
    if (filters.sortBy === 'title') return left.statement.localeCompare(right.statement)
    if (filters.sortBy === 'connections') {
      return (right.entities.length - left.entities.length) || right.validFrom.localeCompare(left.validFrom)
    }
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
    return right.validFrom.localeCompare(left.validFrom)
  })

  // Filter graph nodes according to section / layer / search
  const allowedFactIds = new Set(sortedFacts.map(f => f.id))
  const hasFactSlice = filters.section === 'pinned'
    || filters.section === 'recent'
    || filters.section.startsWith('layer:')
    || filters.kinds.length > 0
    || filters.layers.length > 0
    || filters.trust !== 'all'
    || filters.status !== 'all'

  let candidateNodes = model.nodes
  if (commEntitySet !== null) {
    candidateNodes = candidateNodes.filter(node => commEntitySet.has(node.id))
  } else if (hasFactSlice) {
    candidateNodes = candidateNodes.filter(node =>
      node.factIds.some(id => allowedFactIds.has(id))
      || (filters.layers.length > 0 && filters.layers.includes(node.scopeLayer)),
    )
  }

  // Local ego-graph BFS
  let graphNodes = candidateNodes
  if (graphScope === 'local' && localFocusId !== null && model.nodeById.has(localFocusId)) {
    const keep = new Set<string>([localFocusId])
    let frontier = [localFocusId]
    for (let hop = 0; hop < localHops; hop++) {
      const nextFrontier: string[] = []
      for (const cur of frontier) {
        const links = model.adjacency.get(cur) ?? []
        for (const link of links) {
          if (!keep.has(link.neighborId)) {
            keep.add(link.neighborId)
            nextFrontier.push(link.neighborId)
          }
        }
      }
      frontier = nextFrontier
      if (frontier.length === 0) break
    }
    for (const extra of expandedNodeIds) {
      if (model.nodeById.has(extra)) keep.add(extra)
    }
    graphNodes = model.nodes.filter(node => keep.has(node.id))
  }

  const keptIds = new Set(graphNodes.map(n => n.id))
  const graphEdges = model.edges.filter(edge => keptIds.has(edge.source) && keptIds.has(edge.target))

  // Compute highlighted / matched nodes from search query + Ask Memory PPR entities
  const matchedNodeIds = new Set<string>()
  if (needle.length > 0) {
    for (const node of graphNodes) {
      if (
        node.title.toLowerCase().includes(needle)
        || node.summary.toLowerCase().includes(needle)
        || node.aliases.some(a => a.toLowerCase().includes(needle))
      ) {
        matchedNodeIds.add(node.id)
      }
    }
  }
  for (const entity of highlightedEntities) {
    const key = normalizeEntityKey(entity)
    const id = `ent:${key}`
    if (keptIds.has(id)) matchedNodeIds.add(id)
  }

  const highlightedEdgeIds = new Set<string>()
  if (highlightedPaths.length > 0) {
    const pathPairs = new Set<string>()
    for (const path of highlightedPaths) {
      for (let i = 0; i + 1 < path.entities.length; i++) {
        const a = `ent:${normalizeEntityKey(path.entities[i] ?? '')}`
        const b = `ent:${normalizeEntityKey(path.entities[i + 1] ?? '')}`
        pathPairs.add(`${a}|${b}`)
        pathPairs.add(`${b}|${a}`)
        if (keptIds.has(a)) matchedNodeIds.add(a)
        if (keptIds.has(b)) matchedNodeIds.add(b)
      }
    }
    for (const edge of graphEdges) {
      if (pathPairs.has(`${edge.source}|${edge.target}`)) {
        highlightedEdgeIds.add(edge.id)
      }
    }
  }

  return {
    listFacts: sortedFacts,
    graphNodes,
    graphEdges,
    matchedNodeIds,
    highlightedEdgeIds,
    allCount: baseFacts.length,
    recentCount,
    pinnedCount,
    kindCounts,
    layerCounts,
    communities,
  }
}
