/**
 * Zep / Graphiti 3-tier community detection and bi-temporal point-in-time (`asOf`) edge filtering.
 * Pure, deterministic graph utilities shared by SQLite storage, Host controllers, and Client UI.
 * @module @moonweaveai/orsus-experimental-memory/communities
 */

import type { MemoryCommunity } from './types.ts'

/** Minimal edge fields accepted by {@link detectMemoryCommunities}. */
export interface CommunityGraphEdgeInput {
  readonly sourceEntity: string
  readonly targetEntity: string
  readonly relation: string
  readonly factId?: string | undefined
  readonly weight?: number | undefined
  readonly invalidatedAt?: Date | string | undefined
  readonly supersededByEdgeId?: string | undefined
}

/** Minimal fact fields accepted by {@link detectMemoryCommunities}. */
export interface CommunityFactInput {
  readonly id: string
  readonly entities: readonly string[]
  readonly statement: string
  readonly invalidAt?: Date | string | undefined
  readonly archivedAt?: Date | string | undefined
}

/** Minimal bi-temporal edge fields accepted by {@link filterEdgesAsOf}. */
export interface BiTemporalEdgeLike {
  readonly validFrom: Date | string
  readonly validTo?: Date | string | undefined
  readonly invalidatedAt?: Date | string | undefined
}

function toEpochMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value)
}

function normalizeEntityKey(name: string): string {
  return name.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

/**
 * Filter bi-temporal knowledge graph edges to those holding at point-in-time `asOf`.
 * Matches `validFrom <= asOf && (validTo === undefined || validTo > asOf) && (invalidatedAt === undefined || invalidatedAt > asOf)`.
 * @param edges - bi-temporal edges to evaluate.
 * @param asOf - point-in-time Date or ISO timestamp; when omitted or invalid, returns all edges unchanged.
 * @returns edges valid at `asOf`.
 */
export function filterEdgesAsOf<T extends BiTemporalEdgeLike>(
  edges: readonly T[],
  asOf: Date | string | undefined,
): readonly T[] {
  if (asOf === undefined) return edges
  const targetMs = toEpochMs(asOf)
  if (Number.isNaN(targetMs)) return edges
  return edges.filter((edge) => {
    const validFromMs = toEpochMs(edge.validFrom)
    if (Number.isNaN(validFromMs) || validFromMs > targetMs) return false
    if (edge.validTo !== undefined) {
      const validToMs = toEpochMs(edge.validTo)
      if (!Number.isNaN(validToMs) && validToMs <= targetMs) return false
    }
    if (edge.invalidatedAt !== undefined) {
      const invalidatedMs = toEpochMs(edge.invalidatedAt)
      if (!Number.isNaN(invalidatedMs) && invalidatedMs <= targetMs) return false
    }
    return true
  })
}

const COMMUNITY_PALETTE_SIZE = 6
const LABEL_PROP_MAX_ITERATIONS = 20

interface AdjacencyMap {
  readonly displayNames: Map<string, string>
  readonly neighbors: Map<string, Map<string, number>>
  readonly degrees: Map<string, number>
}

function addUndirectedLink(graph: AdjacencyMap, aName: string, bName: string, weight: number): void {
  const aKey = normalizeEntityKey(aName)
  const bKey = normalizeEntityKey(bName)
  if (aKey === '' || bKey === '' || aKey === bKey) return
  if (!graph.displayNames.has(aKey)) graph.displayNames.set(aKey, aName.trim())
  if (!graph.displayNames.has(bKey)) graph.displayNames.set(bKey, bName.trim())

  const aNeighbors = graph.neighbors.get(aKey) ?? new Map<string, number>()
  aNeighbors.set(bKey, (aNeighbors.get(bKey) ?? 0) + weight)
  graph.neighbors.set(aKey, aNeighbors)

  const bNeighbors = graph.neighbors.get(bKey) ?? new Map<string, number>()
  bNeighbors.set(aKey, (bNeighbors.get(aKey) ?? 0) + weight)
  graph.neighbors.set(bKey, bNeighbors)

  graph.degrees.set(aKey, (graph.degrees.get(aKey) ?? 0) + weight)
  graph.degrees.set(bKey, (graph.degrees.get(bKey) ?? 0) + weight)
}

/**
 * Partition an undirected weighted node set using deterministic Graphiti Weighted Label Propagation:
 * `c^(k+1)(u) = argmax_c sum_{v in N(u)} w(u, v) * I[c^(k)(v) = c]`, breaking ties by largest current community
 * size and then lexicographically.
 * @param nodes - node identifiers to cluster.
 * @param neighbors - symmetric weighted adjacency map (`node -> neighbor -> weight`).
 * @param maxIterations - maximum propagation passes; defaults to 20.
 * @param compare - order of candidate labels when scores and sizes tie; defaults to locale collation.
 * @returns deterministic list of node clusters.
 */
export function weightedLabelPropagation(
  nodes: readonly string[],
  neighbors: ReadonlyMap<string, ReadonlyMap<string, number>>,
  maxIterations: number = LABEL_PROP_MAX_ITERATIONS,
  compare: (a: string, b: string) => number = (a, b) => a.localeCompare(b),
): readonly (readonly string[])[] {
  if (nodes.length === 0) return []
  const ordered = [...nodes].sort()
  if (ordered.length <= 2) return [ordered]

  const labels = new Map<string, string>()
  const labelCounts = new Map<string, number>()
  for (const node of ordered) {
    labels.set(node, node)
    labelCounts.set(node, 1)
  }

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let changed = false
    for (const node of ordered) {
      const neighborWeights = neighbors.get(node)
      if (neighborWeights === undefined || neighborWeights.size === 0) continue
      const labelScores = new Map<string, number>()
      for (const [neighbor, weight] of neighborWeights) {
        const label = labels.get(neighbor)
        if (label === undefined || weight <= 0) continue
        labelScores.set(label, (labelScores.get(label) ?? 0) + weight)
      }
      if (labelScores.size === 0) continue
      const currentLabel = labels.get(node) ?? node
      let bestLabel = currentLabel
      let bestScore = -1
      let bestCommunitySize = -1
      for (const [candidate, score] of [...labelScores.entries()].sort(([a], [b]) => compare(a, b))) {
        const communitySize = labelCounts.get(candidate) ?? 0
        if (
          score > bestScore + 1e-12
          || (Math.abs(score - bestScore) <= 1e-12 && communitySize > bestCommunitySize)
          || (Math.abs(score - bestScore) <= 1e-12 && communitySize === bestCommunitySize && compare(candidate, bestLabel) < 0)
        ) {
          bestScore = score
          bestCommunitySize = communitySize
          bestLabel = candidate
        }
      }
      if (bestLabel !== currentLabel) {
        labelCounts.set(currentLabel, Math.max(0, (labelCounts.get(currentLabel) ?? 1) - 1))
        labelCounts.set(bestLabel, (labelCounts.get(bestLabel) ?? 0) + 1)
        labels.set(node, bestLabel)
        changed = true
      }
    }
    if (!changed) break
  }

  const buckets = new Map<string, string[]>()
  for (const node of ordered) {
    const label = labels.get(node) ?? node
    const bucket = buckets.get(label) ?? []
    bucket.push(node)
    buckets.set(label, bucket)
  }
  return [...buckets.values()]
}

/**
 * Deterministically partition entities from bi-temporal graph edges and active facts into Zep / Graphiti
 * semantic communities with hub labels, summaries, color indices, and fact/edge counts.
 * @param edges - bi-temporal entity-relation edges.
 * @param facts - stored memory facts associated with entities.
 * @returns deterministic list of detected {@link MemoryCommunity} clusters ordered by density and label.
 */
export function detectMemoryCommunities(
  edges: readonly CommunityGraphEdgeInput[],
  facts: readonly CommunityFactInput[],
): readonly MemoryCommunity[] {
  const graph: AdjacencyMap = {
    displayNames: new Map<string, string>(),
    neighbors: new Map<string, Map<string, number>>(),
    degrees: new Map<string, number>(),
  }

  const activeEdges = edges.filter(edge => edge.invalidatedAt === undefined && edge.supersededByEdgeId === undefined)
  const edgesForGraph = activeEdges.length > 0 ? activeEdges : edges
  for (const edge of edgesForGraph) {
    const isActive = edge.invalidatedAt === undefined && edge.supersededByEdgeId === undefined
    const baseWeight = edge.weight !== undefined && Number.isFinite(edge.weight) && edge.weight > 0 ? edge.weight : 1
    addUndirectedLink(graph, edge.sourceEntity, edge.targetEntity, isActive ? baseWeight : baseWeight * 0.35)
  }

  // If there are no edges, fall back to co-occurring entity clusters in active facts.
  const activeFacts = facts.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
  if (graph.displayNames.size === 0) {
    for (const fact of activeFacts) {
      for (let i = 0; i < fact.entities.length; i += 1) {
        for (let j = i + 1; j < fact.entities.length; j += 1) {
          const left = fact.entities[i]
          const right = fact.entities[j]
          if (left !== undefined && right !== undefined) addUndirectedLink(graph, left, right, 0.5)
        }
      }
    }
  }

  const allKeys = [...graph.displayNames.keys()].sort()
  if (allKeys.length === 0) return []

  const visited = new Set<string>()
  const rawClusters: (readonly string[])[] = []
  for (const seed of allKeys) {
    if (visited.has(seed)) continue
    const component: string[] = []
    const queue: string[] = [seed]
    visited.add(seed)
    while (queue.length > 0) {
      const current = queue.shift()
      if (current === undefined) break
      component.push(current)
      const adj = graph.neighbors.get(current)
      if (adj === undefined) continue
      for (const neighbor of [...adj.keys()].sort()) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor)
          queue.push(neighbor)
        }
      }
    }
    if (component.length >= 3) {
      rawClusters.push(...weightedLabelPropagation(component, graph.neighbors))
    } else {
      rawClusters.push(component)
    }
  }

  const drafts = rawClusters.map((memberKeys) => {
    const keySet = new Set(memberKeys)
    const sortedKeys = [...memberKeys].sort((a, b) => {
      const degDiff = (graph.degrees.get(b) ?? 0) - (graph.degrees.get(a) ?? 0)
      return degDiff !== 0 ? degDiff : a.localeCompare(b)
    })
    const memberEntities = sortedKeys.map(key => graph.displayNames.get(key) ?? key)

    const communityActiveEdges = activeEdges.filter(
      edge => keySet.has(normalizeEntityKey(edge.sourceEntity)) && keySet.has(normalizeEntityKey(edge.targetEntity)),
    )
    const referencedFactIds = new Set<string>()
    const relationLabels = new Set<string>()
    for (const edge of communityActiveEdges) {
      if (edge.factId !== undefined) referencedFactIds.add(edge.factId)
      relationLabels.add(edge.relation)
    }

    let factCount = 0
    for (const fact of activeFacts) {
      if (referencedFactIds.has(fact.id) || fact.entities.some(entity => keySet.has(normalizeEntityKey(entity)))) {
        factCount += 1
      }
    }

    const head = memberEntities[0] ?? 'Cluster'
    const second = memberEntities[1]
    const label = second === undefined ? head : `${head} · ${second}`
    const relList = [...relationLabels].sort().slice(0, 3)
    const memberPreview = memberEntities.slice(0, 4).join(', ')
    const summary = relList.length > 0
      ? `${memberEntities.length} entities (${memberPreview}) connected via ${relList.join(', ')} (${communityActiveEdges.length} active edges, ${factCount} facts).`
      : `${memberEntities.length} entities (${memberPreview}) across ${factCount} facts.`

    const slug = sortedKeys.slice(0, 3).join('-').replace(/[^a-z0-9-]+/gu, '_').slice(0, 40) || 'cluster'
    return {
      slug,
      label,
      summary,
      memberEntities,
      factCount,
      activeEdgeCount: communityActiveEdges.length,
    }
  })

  drafts.sort((left, right) => {
    const weightDiff = (right.activeEdgeCount + right.factCount) - (left.activeEdgeCount + left.factCount)
    if (weightDiff !== 0) return weightDiff
    if (right.memberEntities.length !== left.memberEntities.length) {
      return right.memberEntities.length - left.memberEntities.length
    }
    return left.label.localeCompare(right.label)
  })

  return drafts.map((draft, index): MemoryCommunity => ({
    id: `community-${index + 1}-${draft.slug}`,
    label: draft.label,
    summary: draft.summary,
    colorIndex: index % COMMUNITY_PALETTE_SIZE,
    memberEntities: draft.memberEntities,
    factCount: draft.factCount,
    activeEdgeCount: draft.activeEdgeCount,
  }))
}
