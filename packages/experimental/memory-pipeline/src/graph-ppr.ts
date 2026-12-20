/**
 * Stage 1 Ungated Query-Aware Bidirectional Entity-Incidence Personalized PageRank (`MATH-056`).
 * Expands symmetrically over `memory_entity_incidences` (`'source'` and `'target'`) with
 * numerically stabilized Boltzmann Softmax outgoing edge weights (`tau = ppr_query_temperature`),
 * never gated on `factDense.length > 0`, and attaches lineage onto linked `L0` passages in-place.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/graph-ppr
 */

import {
  normalizeV9EntityKey,
  type V9EligibleIncidenceMatch,
  type V9TemporalWindow,
  type V9UnifiedStorageHit,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import type { CompleteMemoryStoragePort, MemoryMathPort } from './ports.ts'
import type { PipelineConfig, QualifiedNamespace } from './types.ts'
import { compareStringsDeterministic } from './utils.ts'

/** Dependencies required for query-aware bidirectional PPR expansion. */
export interface GraphPprDeps {
  readonly storage: CompleteMemoryStoragePort
  readonly math: MemoryMathPort
  readonly config: PipelineConfig
}

/** Result of Stage 1 query-aware PPR discovery and lineage enrichment. */
export interface GraphPprResult {
  /** Ranked `L2` assertions and linked `L0` source units scored by PPR stationary mass. */
  readonly hits: readonly V9UnifiedStorageHit[]
  /** Superseded fact IDs propagated onto linked `L0` passage `node_id`s for in-place lineage. */
  readonly l0SupersededLineage: ReadonlyMap<string, readonly string[]>
  /** Extended fact IDs propagated onto linked `L0` passage `node_id`s for in-place lineage. */
  readonly l0ExtendedLineage: ReadonlyMap<string, readonly string[]>
}

function segmentWords(text: string): string[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
  const out: string[] = []
  for (const part of segmenter.segment(text)) {
    if (!part.isWordLike) continue
    const norm = normalizeV9EntityKey(part.segment)
    if (norm.length > 0) out.push(norm)
  }
  return out
}

/**
 * Extract script-agnostic normalized candidate entity keys from a query using ICU UAX #29 word
 * boundaries (unigrams plus contiguous 2- and 3-word spans) alongside any caller-supplied entities.
 * @param query - Raw user query string.
 * @param explicitEntities - Optional caller-supplied entity hints.
 * @param maxKeys - Upper bound on lookup keys passed to storage.
 * @returns Deduplicated normalized entity lookup keys.
 */
export function extractQueryEntityCandidates(
  query: string,
  explicitEntities: readonly string[],
  maxKeys: number,
): readonly string[] {
  const keys = new Set<string>()
  for (const ent of explicitEntities) {
    const norm = normalizeV9EntityKey(ent)
    if (norm.length > 0) keys.add(norm)
  }
  const words = segmentWords(query)
  for (let i = 0; i < words.length && keys.size < maxKeys; i += 1) {
    const w1 = words[i]
    if (w1 === undefined) continue
    keys.add(w1)
    const w2 = words[i + 1]
    if (w2 !== undefined && keys.size < maxKeys) {
      keys.add(`${w1} ${w2}`)
      const w3 = words[i + 2]
      if (w3 !== undefined && keys.size < maxKeys) {
        keys.add(`${w1} ${w2} ${w3}`)
      }
    }
  }
  return [...keys].slice(0, maxKeys)
}

function dotProduct(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i += 1) {
    const av = a[i]
    const bv = b[i]
    if (av !== undefined && bv !== undefined) sum += av * bv
  }
  return sum
}

function lexicalAlignment(queryWords: ReadonlySet<string>, text: string): number {
  if (queryWords.size === 0) return 0
  const docWords = new Set(segmentWords(text))
  if (docWords.size === 0) return 0
  let overlap = 0
  for (const w of queryWords) {
    if (docWords.has(w)) overlap += 1
  }
  return overlap / Math.sqrt(queryWords.size * docWords.size)
}

/**
 * Execute ungated multi-hop query-aware Boltzmann Softmax PPR over `memory_entity_incidences`.
 * Solves `r = (1 - d) * s + d * P_q^T * r` via `deps.math.runAuthorizedPpr` where outgoing edges
 * from high-degree hub entities concentrate probability mass strictly on query-aligned assertions.
 * @param deps - Storage, math kernel, and resolved pipeline config.
 * @param input - Tenant, authorized scopes, query text/vector, seed hits, temporal window, and cutoff.
 * @returns PPR-ranked homogeneous hits and `L0` in-place lineage annotations.
 */
export async function runQueryAwareEntityPpr(
  deps: GraphPprDeps,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly query_vector?: readonly number[] | undefined
    readonly explicit_entities: readonly string[]
    readonly seed_hits: readonly V9UnifiedStorageHit[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
    readonly exclude_node_ids?: readonly string[] | undefined
    readonly granularities?: readonly V9UnifiedStorageHit['granularity'][] | undefined
    readonly limit: number
  },
): Promise<GraphPprResult> {
  if (input.namespaces.length === 0 || input.limit <= 0) {
    return { hits: [], l0SupersededLineage: new Map(), l0ExtendedLineage: new Map() }
  }

  const maxHops = Math.max(1, deps.config.recall.graph_max_hops)
  const maxFacts = Math.max(32, deps.config.recall.ppr_graph_max_facts)
  const maxEntitySeeds = Math.max(16, deps.config.recall.ppr_synonymy_max_entities)
  const excluded = new Set(input.exclude_node_ids ?? [])

  // Build seed entity list from UAX #29 query terms, caller entities, and top discovered seed texts.
  const queryEntityCap = Math.max(8, Math.floor(maxEntitySeeds / 2))
  const seedEntityList = new Set<string>(
    extractQueryEntityCandidates(input.query, input.explicit_entities, queryEntityCap),
  )
  const seedAssertionIds = new Set<string>()
  for (const hit of input.seed_hits.slice(0, deps.config.recall.ppr_fact_seed_count)) {
    if (hit.granularity === 'assertion') seedAssertionIds.add(hit.node_id)
    for (const term of extractQueryEntityCandidates(hit.text, [], 12)) {
      if (seedEntityList.size >= maxEntitySeeds) break
      seedEntityList.add(term)
    }
  }

  if (seedEntityList.size === 0) {
    return { hits: [], l0SupersededLineage: new Map(), l0ExtendedLineage: new Map() }
  }

  // Multi-hop symmetric incidence expansion (`source` and `target` roles equally).
  const visitedEntities = new Set<string>()
  let frontier = [...seedEntityList]
  const assertionByNodeId = new Map<string, V9UnifiedStorageHit>()
  const entityToAssertions = new Map<string, Set<string>>()
  const assertionToEntities = new Map<string, Set<string>>()

  const recordMatch = (match: V9EligibleIncidenceMatch): void => {
    const aId = match.assertion.node_id
    if (!assertionByNodeId.has(aId)) assertionByNodeId.set(aId, match.assertion)
    const entSet = assertionToEntities.get(aId) ?? new Set<string>()
    const addLink = (entNorm: string): void => {
      if (entNorm.length === 0) return
      entSet.add(entNorm)
      const aSet = entityToAssertions.get(entNorm) ?? new Set<string>()
      aSet.add(aId)
      entityToAssertions.set(entNorm, aSet)
    }
    addLink(match.incidence.entity_norm)
    for (const peer of match.peer_entities) addLink(peer.entity_norm)
    assertionToEntities.set(aId, entSet)
  }

  const queryWords = new Set(segmentWords(input.query))
  const computeAlignment = (assertion: V9UnifiedStorageHit): number => {
    const score = (
      input.query_vector !== undefined
      && assertion.embedding !== undefined
      && assertion.embedding.length === input.query_vector.length
    )
      ? dotProduct(input.query_vector, assertion.embedding)
      : lexicalAlignment(queryWords, assertion.text)
    return Number.isFinite(score) ? score : 0
  }

  for (let hop = 0; hop < maxHops && frontier.length > 0; hop += 1) {
    const toQuery = frontier.filter(e => !visitedEntities.has(e)).slice(0, maxEntitySeeds)
    if (toQuery.length === 0) break
    for (const e of toQuery) visitedEntities.add(e)

    const matches = await deps.storage.listEligibleIncidencesByEntities({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      entity_norms: toQuery,
      temporal_window: input.temporal_window,
      recorded_time_cutoff: input.recorded_time_cutoff,
      ...(input.embedding_space_id === undefined ? {} : { embedding_space_id: input.embedding_space_id }),
      limit: maxFacts,
    })

    // Rank next-hop frontier entities by peak query alignment of their connecting assertions so
    // high-degree hub entities never crowd out query-aligned multi-hop bridges.
    const nextFrontierScores = new Map<string, number>()
    for (const match of matches) {
      recordMatch(match)
      const align = computeAlignment(match.assertion)
      for (const peer of match.peer_entities) {
        if (visitedEntities.has(peer.entity_norm)) continue
        const prev = nextFrontierScores.get(peer.entity_norm)
        if (prev === undefined || align > prev) {
          nextFrontierScores.set(peer.entity_norm, align)
        }
      }
    }
    frontier = [...nextFrontierScores.entries()]
      .sort((a, b) => (b[1] - a[1]) || compareStringsDeterministic(a[0], b[0]))
      .slice(0, maxEntitySeeds)
      .map(([ent]) => ent)
  }

  if (assertionByNodeId.size === 0) {
    return { hits: [], l0SupersededLineage: new Map(), l0ExtendedLineage: new Map() }
  }

  // Compute query alignment score s_q(m) for every discovered assertion m.
  const alignScore = new Map<string, number>()
  for (const [nodeId, assertion] of assertionByNodeId) {
    alignScore.set(nodeId, computeAlignment(assertion))
  }

  // Build directed bipartite PPR graph with Boltzmann Softmax entity -> assertion weights.
  const tau = Math.max(1e-4, deps.config.recall.ppr_query_temperature)
  const nodeIds: string[] = []
  const nodeSet = new Set<string>()
  const edges: { readonly from: string; readonly to: string; readonly weight: number }[] = []

  const addNode = (id: string): void => {
    if (!nodeSet.has(id)) {
      nodeSet.add(id)
      nodeIds.push(id)
    }
  }

  for (const [entNorm, aSet] of entityToAssertions) {
    const entNode = `ent:${entNorm}`
    addNode(entNode)
    const incident = [...aSet]
    if (incident.length === 0) continue

    let sMax = Number.NEGATIVE_INFINITY
    for (const aId of incident) {
      const s = alignScore.get(aId) ?? 0
      if (s > sMax) sMax = s
    }
    const rawWeights: { readonly aId: string; readonly w: number }[] = []
    let z = 0
    for (const aId of incident) {
      const s = alignScore.get(aId) ?? 0
      const w = Math.exp(Math.max(-60, Math.min(0, (s - sMax) / tau)))
      rawWeights.push({ aId, w })
      z += w
    }
    const denom = z > 0 ? z : incident.length
    for (const entry of rawWeights) {
      addNode(entry.aId)
      edges.push({ from: entNode, to: entry.aId, weight: entry.w / denom })
    }
  }

  for (const [aId, entSet] of assertionToEntities) {
    addNode(aId)
    const entities = [...entSet]
    if (entities.length === 0) continue
    const uniformWeight = 1 / entities.length
    for (const entNorm of entities) {
      const entNode = `ent:${entNorm}`
      addNode(entNode)
      edges.push({ from: aId, to: entNode, weight: uniformWeight })
    }
  }

  // Construct normalized personalization seed distribution over matched seed entities and assertions.
  const seedWeights = new Map<string, number>()
  for (const entNorm of seedEntityList) {
    const entNode = `ent:${entNorm}`
    if (nodeSet.has(entNode)) seedWeights.set(entNode, (seedWeights.get(entNode) ?? 0) + 1)
  }
  for (const aId of seedAssertionIds) {
    if (nodeSet.has(aId)) seedWeights.set(aId, (seedWeights.get(aId) ?? 0) + 1)
  }
  if (seedWeights.size === 0) {
    for (const aId of assertionByNodeId.keys()) {
      seedWeights.set(aId, Math.max(1e-3, (alignScore.get(aId) ?? 0) + 1))
    }
  }
  let seedSum = 0
  for (const w of seedWeights.values()) seedSum += w
  if (seedSum > 0) {
    for (const [k, w] of seedWeights) seedWeights.set(k, w / seedSum)
  }

  const ppr = deps.math.runAuthorizedPpr({
    node_ids: nodeIds,
    edges,
    seed_weights: seedWeights,
    damping: deps.config.recall.ppr_damping,
    max_iterations: deps.config.recall.ppr_max_iterations,
    tolerance: deps.config.recall.ppr_tolerance,
  })

  const allowedGranularities = new Set(input.granularities ?? ['source_unit', 'episode', 'assertion', 'synthesis'])
  const scoredHits: V9UnifiedStorageHit[] = []
  const l0Mass = new Map<string, number>()
  const l0Superseded = new Map<string, Set<string>>()
  const l0Extended = new Map<string, Set<string>>()

  for (const [aId, assertion] of assertionByNodeId) {
    const mass = ppr.scores.get(aId) ?? 0
    if (mass <= 0) continue
    if (allowedGranularities.has('assertion') && !excluded.has(aId)) {
      scoredHits.push({ ...assertion, raw_score: mass, rank: 0 })
    }
    // Propagate PPR mass and supersedes/extends lineage to supporting L0 passages in-place.
    for (const group of assertion.support_groups) {
      for (const ref of group) {
        if (ref.passage_id === undefined) continue
        const l0Id = `L0:${ref.passage_id}:v1`
        l0Mass.set(l0Id, Math.max(l0Mass.get(l0Id) ?? 0, mass))
        if (assertion.supersedes_ids.length > 0) {
          const set = l0Superseded.get(l0Id) ?? new Set<string>()
          for (const sid of assertion.supersedes_ids) set.add(sid)
          l0Superseded.set(l0Id, set)
        }
        if (assertion.extends_ids.length > 0) {
          const set = l0Extended.get(l0Id) ?? new Set<string>()
          for (const eid of assertion.extends_ids) set.add(eid)
          l0Extended.set(l0Id, set)
        }
      }
    }
  }

  // Hydrate top PPR-reached L0 passages when `source_unit` granularity is requested.
  if (allowedGranularities.has('source_unit') && l0Mass.size > 0) {
    const topL0Ids = [...l0Mass.entries()]
      .filter(([nid]) => !excluded.has(nid))
      .sort((a, b) => (b[1] - a[1]) || compareStringsDeterministic(a[0], b[0]))
      .slice(0, Math.min(input.limit, deps.config.recall.ppr_graph_max_passages))
      .map(([nid]) => nid)

    if (topL0Ids.length > 0) {
      const hydrated = await deps.storage.getV9NodesByIds({
        tenant_id: input.tenant_id,
        namespaces: input.namespaces,
        node_ids: topL0Ids,
        temporal_window: input.temporal_window,
        recorded_time_cutoff: input.recorded_time_cutoff,
        ...(input.embedding_space_id === undefined ? {} : { embedding_space_id: input.embedding_space_id }),
      })
      for (const [l0Id, hit] of hydrated) {
        const mass = l0Mass.get(l0Id) ?? 0
        const sup = l0Superseded.get(l0Id)
        const ext = l0Extended.get(l0Id)
        scoredHits.push({
          ...hit,
          supersedes_ids: sup === undefined ? hit.supersedes_ids : [...new Set([...hit.supersedes_ids, ...sup])],
          extends_ids: ext === undefined ? hit.extends_ids : [...new Set([...hit.extends_ids, ...ext])],
          raw_score: mass,
          rank: 0,
        })
      }
    }
  }

  scoredHits.sort((a, b) => (b.raw_score - a.raw_score) || compareStringsDeterministic(a.node_id, b.node_id))
  const ranked = scoredHits.slice(0, input.limit).map((hit, idx) => ({ ...hit, rank: idx + 1 }))

  const l0SupersededLineage = new Map<string, readonly string[]>()
  for (const [k, set] of l0Superseded) l0SupersededLineage.set(k, [...set])
  const l0ExtendedLineage = new Map<string, readonly string[]>()
  for (const [k, set] of l0Extended) l0ExtendedLineage.set(k, [...set])

  return { hits: ranked, l0SupersededLineage, l0ExtendedLineage }
}
