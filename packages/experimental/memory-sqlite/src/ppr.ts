/**
 * HippoRAG 2-style Multi-Hop Personalized PageRank (PPR) over the bipartite entity-edge-fact memory graph.
 * Discovers multi-hop associated facts that share zero direct lexical tokens with the recall query.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/ppr
 */

import type { FactId, RetrievalPprPath } from '@moonweaveai/orsus-experimental-memory'

/** Default damping factor for power-iteration Personalized PageRank. */
export const DEFAULT_PPR_DAMPING = 0.85

/** Default iteration count for power-iteration Personalized PageRank. */
export const DEFAULT_PPR_ITERATIONS = 20

/** One directed or undirected entity-to-entity edge in the active bi-temporal graph. */
export interface GraphEntityEdge {
  readonly sourceEntityKey: string
  readonly targetEntityKey: string
  readonly weight: number
  readonly factId?: FactId | undefined
}

/** One fact-to-entity incidence link in the bipartite graph. */
export interface GraphFactEntityLink {
  readonly factId: FactId
  readonly entityKey: string
}

/** Input graph for multi-hop Personalized PageRank. */
export interface PprGraph {
  readonly entityEdges: readonly GraphEntityEdge[]
  readonly factEntities: readonly GraphFactEntityLink[]
}

/** Tuning knobs for Personalized PageRank power iteration. */
export interface PprOptions {
  /** Restart damping probability in (0, 1); defaults to {@link DEFAULT_PPR_DAMPING}. */
  readonly damping?: number | undefined
  /** Maximum power-iteration steps; defaults to {@link DEFAULT_PPR_ITERATIONS}. */
  readonly iterations?: number | undefined
  /** Convergence L1 epsilon; defaults to `1e-6`. */
  readonly epsilon?: number | undefined
  /** Maximum graph hop distance considered from seed entities; defaults to 3. */
  readonly maxHops?: number | undefined
}

/** Output of {@link runPersonalizedPageRank}: normalized fact scores, hop depth, and activation paths. */
export interface PprResult {
  /** Normalized PPR score in (0, 1] keyed by fact id. */
  readonly factScores: ReadonlyMap<FactId, number>
  /** Shortest entity-graph hop count from any seed entity to each reached fact. */
  readonly factHops: ReadonlyMap<FactId, number>
  /** Maximum entity-hop distance among scored facts (0 when no multi-hop path was traversed). */
  readonly maxHopReached: number
  /** Multi-hop entity activation paths from seed entities ordered by descending PageRank mass. */
  readonly activatedPaths: readonly RetrievalPprPath[]
}

const MIN_RAW_MASS = 1e-4

/**
 * Compute deterministic multi-hop Personalized PageRank over the bipartite `(entities <-> edges <-> facts)` graph.
 *
 * Traversal between entities follows explicit bi-temporal `entityEdges`, while `factEntities` and `edge.factId`
 * project reached entity mass onto facts. Facts connected to 2-hop or 3-hop entities receive non-zero scores even
 * when they share no lexical tokens with the query.
 * @param graph - active bi-temporal entity edges and fact-entity incidence links.
 * @param seedEntities - normalized entity keys matched directly by the query.
 * @param options - damping, iterations, epsilon, and hop cap.
 * @returns normalized fact PPR scores in (0, 1] and hop depths.
 */
export function runPersonalizedPageRank(
  graph: PprGraph,
  seedEntities: readonly string[],
  options: PprOptions = {},
): PprResult {
  const empty: PprResult = { factScores: new Map(), factHops: new Map(), maxHopReached: 0, activatedPaths: [] }
  if (seedEntities.length === 0 || graph.entityEdges.length === 0) return empty

  const damping = options.damping ?? DEFAULT_PPR_DAMPING
  const iterations = options.iterations ?? DEFAULT_PPR_ITERATIONS
  const epsilon = options.epsilon ?? 1e-6
  const maxHops = options.maxHops ?? 3

  // Build weighted undirected entity adjacency from explicit bi-temporal edges.
  const entityAdj = new Map<string, Map<string, number>>()
  const entityToFacts = new Map<string, Set<FactId>>()

  const addEntityNeighbor = (from: string, to: string, weight: number): void => {
    if (from === to || weight <= 0) return
    const neighbors = entityAdj.get(from) ?? new Map<string, number>()
    neighbors.set(to, (neighbors.get(to) ?? 0) + weight)
    entityAdj.set(from, neighbors)
  }

  const attachFact = (entity: string, factId: FactId): void => {
    const facts = entityToFacts.get(entity) ?? new Set<FactId>()
    facts.add(factId)
    entityToFacts.set(entity, facts)
  }

  for (const edge of graph.entityEdges) {
    const w = Number.isFinite(edge.weight) && edge.weight > 0 ? edge.weight : 1
    addEntityNeighbor(edge.sourceEntityKey, edge.targetEntityKey, w)
    addEntityNeighbor(edge.targetEntityKey, edge.sourceEntityKey, w)
    if (edge.factId !== undefined) {
      attachFact(edge.sourceEntityKey, edge.factId)
      attachFact(edge.targetEntityKey, edge.factId)
    }
  }

  for (const link of graph.factEntities) {
    attachFact(link.entityKey, link.factId)
  }

  const validSeeds = [...new Set(seedEntities)].filter(entity => entityAdj.has(entity))
  if (validSeeds.length === 0) return empty

  // Compute exact BFS hop distances and shortest parent pointers from seed entities within maxHops.
  const entityHops = new Map<string, number>()
  const entityParent = new Map<string, string>()
  const queue: string[] = []
  for (const seed of validSeeds) {
    entityHops.set(seed, 0)
    queue.push(seed)
  }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]
    if (current === undefined) continue
    const depth = entityHops.get(current) ?? 0
    if (depth >= maxHops) continue
    const neighbors = entityAdj.get(current)
    if (neighbors === undefined) continue
    for (const neighbor of neighbors.keys()) {
      if (!entityHops.has(neighbor)) {
        entityHops.set(neighbor, depth + 1)
        entityParent.set(neighbor, current)
        queue.push(neighbor)
      }
    }
  }

  // Restrict PPR computation to the reachable subgraph within maxHops for deterministic speed.
  const nodes = [...entityHops.keys()].sort()
  const nodeIndex = new Map<string, number>(nodes.map((node, idx) => [node, idx]))
  const n = nodes.length
  const personalization = new Float64Array(n)
  const seedMass = 1 / validSeeds.length
  for (const seed of validSeeds) {
    const idx = nodeIndex.get(seed)
    if (idx !== undefined) personalization[idx] = seedMass
  }

  // Precompute normalized outgoing transition lists for each reachable entity.
  const transitions: Array<Array<{ readonly to: number; readonly prob: number }>> = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i += 1) {
    const node = nodes[i]
    if (node === undefined) continue
    const neighbors = entityAdj.get(node)
    if (neighbors === undefined) continue
    let totalWeight = 0
    const reachable: Array<{ readonly to: number; readonly weight: number }> = []
    for (const [neighbor, weight] of neighbors) {
      const targetIdx = nodeIndex.get(neighbor)
      if (targetIdx === undefined) continue
      totalWeight += weight
      reachable.push({ to: targetIdx, weight })
    }
    if (totalWeight > 0) {
      transitions[i] = reachable.map(({ to, weight }) => ({ to, prob: weight / totalWeight }))
    }
  }

  let rank = Float64Array.from(personalization)
  for (let step = 0; step < iterations; step += 1) {
    const next = new Float64Array(n)
    let dangling = 0
    for (let i = 0; i < n; i += 1) {
      const mass = rank[i] ?? 0
      const edges = transitions[i] ?? []
      if (edges.length === 0) {
        dangling += mass
        continue
      }
      for (const edge of edges) {
        next[edge.to] = (next[edge.to] ?? 0) + damping * mass * edge.prob
      }
    }
    let diff = 0
    for (let i = 0; i < n; i += 1) {
      const value = (next[i] ?? 0) + ((1 - damping) + damping * dangling) * (personalization[i] ?? 0)
      next[i] = value
      diff += Math.abs(value - (rank[i] ?? 0))
    }
    rank = next
    if (diff < epsilon) break
  }

  // Project entity PageRank mass onto attached facts and track minimum entity hop per fact.
  const rawFactMass = new Map<FactId, number>()
  const factHops = new Map<FactId, number>()
  for (let i = 0; i < n; i += 1) {
    const entity = nodes[i]
    if (entity === undefined) continue
    const mass = rank[i] ?? 0
    if (mass < MIN_RAW_MASS) continue
    const hop = entityHops.get(entity) ?? 0
    const facts = entityToFacts.get(entity)
    if (facts === undefined) continue
    for (const factId of facts) {
      rawFactMass.set(factId, (rawFactMass.get(factId) ?? 0) + mass)
      const priorHop = factHops.get(factId)
      if (priorHop === undefined || hop < priorHop) factHops.set(factId, hop)
    }
  }

  if (rawFactMass.size === 0) return empty
  let maxMass = Number.MIN_VALUE
  for (const mass of rawFactMass.values()) {
    if (mass > maxMass) maxMass = mass
  }

  const factScores = new Map<FactId, number>()
  let maxHopReached = 0
  for (const [factId, mass] of rawFactMass) {
    const normalized = Math.min(1, mass / maxMass)
    if (normalized < MIN_RAW_MASS) continue
    factScores.set(factId, normalized)
    const hop = factHops.get(factId) ?? 0
    if (hop > maxHopReached) maxHopReached = hop
  }

  // Reconstruct shortest multi-hop entity activation paths for diagnostic trace & graph highlighting.
  let maxEntityMass = Number.MIN_VALUE
  for (let i = 0; i < n; i += 1) {
    const m = rank[i] ?? 0
    if (m > maxEntityMass) maxEntityMass = m
  }
  const activatedPaths: RetrievalPprPath[] = []
  for (let i = 0; i < n; i += 1) {
    const entity = nodes[i]
    if (entity === undefined) continue
    const mass = rank[i] ?? 0
    if (mass < MIN_RAW_MASS) continue
    const hops = entityHops.get(entity) ?? 0
    const chain: string[] = [entity]
    let cursor = entity
    while (entityParent.has(cursor) && chain.length <= maxHops + 1) {
      const parent = entityParent.get(cursor)
      if (parent === undefined) break
      chain.unshift(parent)
      cursor = parent
    }
    activatedPaths.push({
      entities: chain,
      hops,
      score: Math.round(Math.min(1, mass / maxEntityMass) * 10_000) / 10_000,
    })
  }
  activatedPaths.sort((a, b) => b.score - a.score || a.hops - b.hops)

  return { factScores, factHops, maxHopReached, activatedPaths: activatedPaths.slice(0, 24) }
}
