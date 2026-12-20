/**
 * Phase 3 Async Sleep-Time Consolidation (`synthesize_community.v9`).
 * Runs threshold-free deterministic weighted label propagation over the active entity-assertion-episode
 * graph, splits oversized communities chronologically by `community_max_input_tokens`, synthesizes L3
 * `v9_syntheses` and `scope_rolling_summary` with `D_closure` `support_groups`, and keeps the
 * synchronous `flushSession` path strictly non-blocking.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/consolidate
 */

import { randomUUID } from 'node:crypto'
import {
  resolveWorstV9Trust,
  type V9ActiveConsolidationGraph,
  type V9SynthesisRecord,
  type V9TrustLevel,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { SYNTHESIZE_COMMUNITY_V9_SCHEMA } from './adapters/structured-task.ts'
import {
  embedInSelectedSpace,
  pinEmbeddingOperation,
  type EmbeddingDependencies,
} from './embedding-selection.ts'
import { runBoundedParallel } from './extract.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import { buildSynthesizeCommunityPrompt, PROMPT_VERSIONS } from './prompts.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  MentalModelRecord,
  PrincipalContext,
  QualifiedNamespace,
  ReflectScopeResult,
  SourceRef,
} from './types.ts'
import {
  authorizeNamespace,
  compareStringsDeterministic,
  estimateTokensConservative,
  isLlmNotConfiguredError,
  sha256Hex,
  withTransientRetry,
} from './utils.ts'

/** Dependencies required for Phase 3 consolidation and Reflect compatibility entrypoints. */
export interface ReflectDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly telemetry: MemoryTelemetry
  readonly reflectionScan: ReflectionScan
  readonly now?: (() => Date) | undefined
}

/** Input payload for `POST /v1/reflect` and {@link reflectScope}. */
export interface ReflectScopeInput {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly force?: boolean | undefined
  readonly kinds?: readonly ('profile' | 'entity' | 'topic' | 'environment')[] | undefined
}

/** Input payload for background source scene projection compatibility. */
export interface ProjectSourceScenesInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly sequence: number
  readonly observation_id: string
  readonly expected_scope_epoch: number
  readonly expected_acl_version: number
}

/**
 * Tracks per-scope uncommitted token accumulation and active asynchronous Phase 3 consolidation tasks
 * so `flushSession` never blocks on L3 synthesis while teardown/workers can await cleanly.
 */
export class ReflectionScan {
  readonly #pendingTokens = new Map<string, number>()
  readonly #inflight = new Map<string, Promise<void>>()

  #key(tenantId: string, namespace: QualifiedNamespace): string {
    return `${tenantId}\0${namespace}`
  }

  /**
   * Accumulate newly committed window tokens for a scope and report whether the trigger threshold is met.
   * @param tenantId - Owning tenant identifier.
   * @param namespace - Target qualified namespace.
   * @param deltaTokens - Newly committed tokens from Phase 2.
   * @param triggerTokens - Configured `reflect.consolidation_trigger_tokens` budget.
   * @returns True when accumulated tokens meet or exceed `triggerTokens`.
   */
  recordCommittedTokens(
    tenantId: string,
    namespace: QualifiedNamespace,
    deltaTokens: number,
    triggerTokens: number,
  ): boolean {
    const k = this.#key(tenantId, namespace)
    const next = (this.#pendingTokens.get(k) ?? 0) + Math.max(0, deltaTokens)
    this.#pendingTokens.set(k, next)
    return next >= triggerTokens
  }

  /**
   * Schedule one non-blocking Phase 3 consolidation run if none is currently inflight for this scope.
   * @param tenantId - Owning tenant identifier.
   * @param namespace - Target qualified namespace.
   * @param task - Asynchronous consolidation coroutine.
   */
  schedule(tenantId: string, namespace: QualifiedNamespace, task: () => Promise<void>): void {
    const k = this.#key(tenantId, namespace)
    if (this.#inflight.has(k)) return
    this.#pendingTokens.set(k, 0)
    const promise = Promise.resolve()
      .then(task)
      .catch(() => {
        // Asynchronous sleep-time consolidation failures are isolated from the write hot path.
      })
      .finally(() => {
        if (this.#inflight.get(k) === promise) this.#inflight.delete(k)
      })
    this.#inflight.set(k, promise)
  }

  /**
   * Await any active background consolidation task for the given scope.
   * @param tenantId - Owning tenant identifier.
   * @param namespace - Target qualified namespace.
   */
  async waitForScope(tenantId: string, namespace: QualifiedNamespace): Promise<void> {
    const active = this.#inflight.get(this.#key(tenantId, namespace))
    if (active !== undefined) await active
  }

  /**
   * Await all active background consolidation tasks across every scope before teardown or metering.
   */
  async waitForAll(): Promise<void> {
    while (this.#inflight.size > 0) {
      await Promise.all([...this.#inflight.values()])
    }
  }

  /**
   * Reset tracked state for a scope (invoked on full namespace deletion).
   * @param tenantId - Owning tenant identifier.
   * @param namespace - Target qualified namespace.
   */
  clearScope(tenantId: string, namespace: QualifiedNamespace): void {
    const k = this.#key(tenantId, namespace)
    this.#pendingTokens.delete(k)
    this.#inflight.delete(k)
  }
}

interface CommunityEvidenceItem {
  readonly id: string
  readonly kind: 'episode' | 'assertion'
  readonly valid_from: string
  readonly valid_to: string | null
  readonly text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly token_count: number
  readonly trust: V9TrustLevel
}

function resolveFactConsolidationTrust(
  fact: V9ActiveConsolidationGraph['facts'][number],
  observationTrust: V9TrustLevel,
): V9TrustLevel {
  const trustRaw = fact.qualifiers['trust']
  if (trustRaw === undefined) return observationTrust
  const qualifierTrust: V9TrustLevel =
    trustRaw === 'verified' || trustRaw === 'internal' || trustRaw === 'untrusted'
      ? trustRaw
      : 'untrusted'
  return resolveWorstV9Trust([observationTrust, qualifierTrust])
}

interface DetectedCommunityBucket {
  readonly community_key: string
  readonly entities: readonly string[]
  readonly items: readonly CommunityEvidenceItem[]
}

const MAX_LABEL_PROP_ITERATIONS = 20

/**
 * Threshold-free deterministic weighted label propagation over an undirected weighted graph.
 * Matches Graphiti/Orsus community detection without any arbitrary cosine similarity cutoff.
 * @param nodes - Sorted or arbitrary node keys.
 * @param neighbors - Symmetric weighted adjacency map (`node -> neighbor -> weight`).
 * @returns Deterministic clusters of node keys.
 */
export function runWeightedLabelPropagation(
  nodes: readonly string[],
  neighbors: ReadonlyMap<string, ReadonlyMap<string, number>>,
): readonly (readonly string[])[] {
  if (nodes.length === 0) return []
  const ordered = [...nodes].sort()
  if (ordered.length <= 2) return [ordered]

  const labels = new Map<string, string>()
  const counts = new Map<string, number>()
  for (const node of ordered) {
    labels.set(node, node)
    counts.set(node, 1)
  }

  for (let iter = 0; iter < MAX_LABEL_PROP_ITERATIONS; iter += 1) {
    let changed = false
    for (const node of ordered) {
      const adj = neighbors.get(node)
      if (adj === undefined || adj.size === 0) continue
      const scores = new Map<string, number>()
      for (const [neighbor, weight] of adj) {
        const lbl = labels.get(neighbor)
        if (lbl === undefined || weight <= 0) continue
        scores.set(lbl, (scores.get(lbl) ?? 0) + weight)
      }
      if (scores.size === 0) continue
      const current = labels.get(node) ?? node
      let bestLabel = current
      let bestScore = -1
      let bestSize = -1
      for (const [cand, score] of [...scores.entries()].sort(([a], [b]) => compareStringsDeterministic(a, b))) {
        const size = counts.get(cand) ?? 0
        if (
          score > bestScore + 1e-12
          || (Math.abs(score - bestScore) <= 1e-12 && size > bestSize)
          || (Math.abs(score - bestScore) <= 1e-12 && size === bestSize && compareStringsDeterministic(cand, bestLabel) < 0)
        ) {
          bestScore = score
          bestSize = size
          bestLabel = cand
        }
      }
      if (bestLabel !== current) {
        counts.set(current, Math.max(0, (counts.get(current) ?? 1) - 1))
        counts.set(bestLabel, (counts.get(bestLabel) ?? 0) + 1)
        labels.set(node, bestLabel)
        changed = true
      }
    }
    if (!changed) break
  }

  const buckets = new Map<string, string[]>()
  for (const node of ordered) {
    const lbl = labels.get(node) ?? node
    const list = buckets.get(lbl) ?? []
    list.push(node)
    buckets.set(lbl, list)
  }
  return [...buckets.values()].sort((a, b) => compareStringsDeterministic(a[0] ?? '', b[0] ?? ''))
}

function buildCommunityBuckets(
  graph: V9ActiveConsolidationGraph,
  countTokens: (text: string) => number,
  communityMaxInputTokens: number,
  maxTopicCommunities: number,
): readonly DetectedCommunityBucket[] {
  // Build undirected weighted entity co-occurrence graph from active L2 incidences.
  const entitiesByFact = new Map<string, Set<string>>()
  const displayNames = new Map<string, string>()
  for (const inc of graph.incidences) {
    if (!displayNames.has(inc.entity_norm)) displayNames.set(inc.entity_norm, inc.entity_display)
    const set = entitiesByFact.get(inc.fact_id) ?? new Set<string>()
    set.add(inc.entity_norm)
    entitiesByFact.set(inc.fact_id, set)
  }

  const neighbors = new Map<string, Map<string, number>>()
  const addLink = (a: string, b: string, weight: number): void => {
    if (a === b) return
    const aMap = neighbors.get(a) ?? new Map<string, number>()
    aMap.set(b, (aMap.get(b) ?? 0) + weight)
    neighbors.set(a, aMap)
    const bMap = neighbors.get(b) ?? new Map<string, number>()
    bMap.set(a, (bMap.get(a) ?? 0) + weight)
    neighbors.set(b, bMap)
  }

  for (const entitySet of entitiesByFact.values()) {
    const list = [...entitySet].sort()
    for (let i = 0; i < list.length; i += 1) {
      const left = list[i]
      if (left === undefined) continue
      if (!neighbors.has(left)) neighbors.set(left, new Map())
      for (let j = i + 1; j < list.length; j += 1) {
        const right = list[j]
        if (right !== undefined) addLink(left, right, 1)
      }
    }
  }

  // Partition connected components then run deterministic weighted label propagation per component.
  const allEntities = [...displayNames.keys()].sort()
  const visited = new Set<string>()
  const entityClusters: (readonly string[])[] = []
  for (const seed of allEntities) {
    if (visited.has(seed)) continue
    const comp: string[] = []
    const queue = [seed]
    visited.add(seed)
    while (queue.length > 0) {
      const cur = queue.shift()
      if (cur === undefined) break
      comp.push(cur)
      const adj = neighbors.get(cur)
      if (adj === undefined) continue
      for (const next of [...adj.keys()].sort()) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    entityClusters.push(...runWeightedLabelPropagation(comp, neighbors))
  }

  const clusterIndexByEntity = new Map<string, number>()
  for (let i = 0; i < entityClusters.length; i += 1) {
    const cluster = entityClusters[i]
    if (cluster === undefined) continue
    for (const ent of cluster) clusterIndexByEntity.set(ent, i)
  }

  const bucketItems = new Map<number, CommunityEvidenceItem[]>()
  const unassignedItems: CommunityEvidenceItem[] = []

  const obsToCluster = new Map<string, number>()
  for (const fact of graph.facts) {
    const observationTrust = graph.fact_trust?.[`${fact.fact_id}:v${String(fact.revision)}`] ?? 'untrusted'
    const item: CommunityEvidenceItem = {
      id: `F:${fact.fact_id}:v${String(fact.revision)}`,
      kind: 'assertion',
      valid_from: fact.valid_from,
      valid_to: fact.valid_to,
      text: fact.statement,
      support_groups: fact.source_refs.length > 0 ? [fact.source_refs] : [],
      token_count: Math.max(1, countTokens(fact.statement)) + 16,
      trust: resolveFactConsolidationTrust(fact, observationTrust),
    }
    const ents = entitiesByFact.get(fact.fact_id)
    let assignedIdx: number | undefined
    if (ents !== undefined) {
      for (const ent of ents) {
        const idx = clusterIndexByEntity.get(ent)
        if (idx !== undefined) {
          assignedIdx = idx
          break
        }
      }
    }
    if (assignedIdx !== undefined) {
      const list = bucketItems.get(assignedIdx) ?? []
      list.push(item)
      bucketItems.set(assignedIdx, list)
      for (const ref of fact.source_refs) {
        if (!obsToCluster.has(ref.observation_id)) obsToCluster.set(ref.observation_id, assignedIdx)
      }
    } else {
      unassignedItems.push(item)
    }
  }

  for (const ep of graph.episodes) {
    const item: CommunityEvidenceItem = {
      id: `L1:${ep.episode_id}:v1`,
      kind: 'episode',
      valid_from: ep.valid_from,
      valid_to: ep.valid_to,
      text: ep.narrative_text,
      support_groups: ep.support_groups,
      token_count: Math.max(1, countTokens(ep.narrative_text)) + 16,
      trust: ep.trust ?? 'untrusted',
    }
    let assignedIdx: number | undefined
    for (const group of ep.support_groups) {
      for (const ref of group) {
        const idx = obsToCluster.get(ref.observation_id)
        if (idx !== undefined) {
          assignedIdx = idx
          break
        }
      }
      if (assignedIdx !== undefined) break
    }
    if (assignedIdx !== undefined) {
      const list = bucketItems.get(assignedIdx) ?? []
      list.push(item)
      bucketItems.set(assignedIdx, list)
    } else {
      unassignedItems.push(item)
    }
  }

  const entityBuckets: {
    readonly keyBase: string
    readonly entities: readonly string[]
    readonly items: CommunityEvidenceItem[]
    readonly totalTokens: number
  }[] = []
  for (let i = 0; i < entityClusters.length; i += 1) {
    const cluster = entityClusters[i]
    const items = bucketItems.get(i)
    if (cluster === undefined || items === undefined || items.length === 0) continue
    items.sort((a, b) => compareStringsDeterministic(a.valid_from, b.valid_from) || compareStringsDeterministic(a.id, b.id))
    const keyHash = sha256Hex(cluster.join('|')).slice(0, 12)
    let totalTokens = 0
    for (const item of items) totalTokens += item.token_count
    entityBuckets.push({
      keyBase: `community:${keyHash}`,
      entities: cluster.map(k => displayNames.get(k) ?? k),
      items,
      totalTokens,
    })
  }
  entityBuckets.sort((a, b) =>
    (b.items.length - a.items.length)
    || (b.totalTokens - a.totalTokens)
    || compareStringsDeterministic(a.keyBase, b.keyBase),
  )
  const keptLimit = Math.max(0, maxTopicCommunities)
  const rawBuckets: { readonly keyBase: string; readonly entities: readonly string[]; readonly items: CommunityEvidenceItem[] }[] = []
  for (let i = 0; i < entityBuckets.length; i += 1) {
    const bucket = entityBuckets[i]
    if (bucket === undefined) continue
    if (i < keptLimit) {
      rawBuckets.push({
        keyBase: bucket.keyBase,
        entities: bucket.entities,
        items: bucket.items,
      })
    } else {
      for (const item of bucket.items) unassignedItems.push(item)
    }
  }
  if (unassignedItems.length > 0) {
    unassignedItems.sort((a, b) => compareStringsDeterministic(a.valid_from, b.valid_from) || compareStringsDeterministic(a.id, b.id))
    rawBuckets.push({
      keyBase: 'community:chronological',
      entities: [],
      items: unassignedItems,
    })
  }

  // Chronologically split any community exceeding `community_max_input_tokens`.
  const result: DetectedCommunityBucket[] = []
  const maxItemTokens = Math.max(256, communityMaxInputTokens - 512)
  for (const bucket of rawBuckets) {
    const slices: CommunityEvidenceItem[][] = []
    let cur: CommunityEvidenceItem[] = []
    let curTokens = 0
    for (const item of bucket.items) {
      if (cur.length > 0 && curTokens + item.token_count > maxItemTokens) {
        slices.push(cur)
        cur = []
        curTokens = 0
      }
      cur.push(item)
      curTokens += item.token_count
    }
    if (cur.length > 0) slices.push(cur)
    for (let sIdx = 0; sIdx < slices.length; sIdx += 1) {
      const slice = slices[sIdx]
      if (slice === undefined) continue
      result.push({
        community_key: slices.length === 1 ? bucket.keyBase : `${bucket.keyBase}:part${String(sIdx + 1)}`,
        entities: bucket.entities,
        items: slice,
      })
    }
  }
  return result
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/**
 * Project a V9 L3 {@link V9SynthesisRecord} onto the compatible {@link MentalModelRecord} surface
 * used by REST `GET /v1/mental-models` and Memory Studio.
 * @param syn - Active L3 synthesis record.
 * @param sourceFactIds - Optional supporting L2 fact IDs attributed to this synthesis.
 * @returns Compatible {@link MentalModelRecord} view.
 */
export function toMentalModelProjection(
  syn: V9SynthesisRecord,
  sourceFactIds: readonly string[] = [],
): MentalModelRecord {
  const sourceObsIds = [...new Set(syn.support_groups.flatMap(g => g.map(r => r.observation_id)))]
  return {
    model_id: syn.synthesis_id,
    tenant_id: syn.tenant_id,
    namespace: syn.namespace,
    model_kind: syn.community_key === 'scope_rolling_summary' ? 'profile' : 'topic',
    model_key: syn.community_key,
    title: syn.community_key === 'scope_rolling_summary' ? 'Scope Summary' : syn.community_key,
    content: syn.summary_text,
    source_fact_ids: [...new Set(sourceFactIds)],
    source_memcell_ids: [],
    source_observation_ids: sourceObsIds,
    version: syn.revision,
    dirty: syn.dirty,
    content_hash: sha256Hex(syn.summary_text),
    embedding_space_id: '',
    updated_at: syn.recorded_from,
  }
}

/**
 * Execute Phase 3 threshold-free community consolidation for a single authorized namespace,
 * updating L3 `v9_syntheses` and `scope_rolling_summary` with `D_closure` `support_groups`.
 * @param baseDeps - Storage, model runtime, config, telemetry, and reflection scan state.
 * @param principal - Server-authenticated principal with write access.
 * @param input - Target namespace and optional force flag.
 * @returns Updated L3 syntheses projected as {@link ReflectScopeResult}.
 */
export async function reflectScope(
  baseDeps: ReflectDeps,
  principal: PrincipalContext,
  input: ReflectScopeInput,
): Promise<ReflectScopeResult> {
  const scope = authorizeNamespace(principal, input.namespace, 'write', input.tenant_id)
  const deps = await pinEmbeddingOperation(baseDeps, scope.tenant_id)
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()
  const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)

  const scopeState = await deps.storage.getScopeState(scope.tenant_id, scope.namespace)
  const graph = await deps.storage.listActiveGraphForConsolidation(scope.tenant_id, scope.namespace)
  if (graph.episodes.length === 0 && graph.facts.length === 0) {
    return {
      namespace: scope.namespace,
      updated_models: [],
      skipped_reason: 'no_active_memory',
      model_run_ids: [],
    }
  }

  const existingByKey = new Map(graph.existing_syntheses.map(s => [s.community_key, s]))
  const hasDirty = graph.existing_syntheses.some(s => s.dirty)
  const scopeSummaryExisting = existingByKey.get('scope_rolling_summary')
  const hasNewLog = scopeSummaryExisting === undefined || graph.log_position > scopeSummaryExisting.covered_log_position
  if (input.force !== true && !hasDirty && !hasNewLog) {
    return {
      namespace: scope.namespace,
      updated_models: [],
      skipped_reason: 'up_to_date',
      model_run_ids: [],
    }
  }

  const buckets = buildCommunityBuckets(
    graph,
    countTokens,
    deps.config.reflect.community_max_input_tokens,
    deps.config.reflect.max_topic_models_per_run,
  )
  const spaceId = deps.embeddingSelection.id
  const expectedDim = deps.embeddingSelection.dimensions
  const encoder = deps.embeddingSelection.encoder
  const fingerprint = encoder === undefined
    ? 'v9-unified-cls'
    : `${encoder.modelId}@${encoder.modelRevision}:${encoder.documentTemplateVersion}`

  const updatedSyntheses: { readonly syn: V9SynthesisRecord; readonly factIds: readonly string[] }[] = []
  const modelRunIds: string[] = []

  const synthesizeOne = async (
    communityKey: string,
    previousSummary: string | null,
    previousTrust: V9TrustLevel | undefined,
    items: readonly CommunityEvidenceItem[],
    entities: readonly string[],
  ): Promise<{ readonly syn: V9SynthesisRecord | undefined; readonly modelRunId?: string }> => {
    if (items.length === 0) return { syn: undefined }
    const payload = JSON.stringify({
      community_key: communityKey,
      entities,
      previous_summary: previousSummary ?? '',
      items: items.map((item, index) => ({
        index,
        kind: item.kind,
        valid_from: item.valid_from,
        valid_to: item.valid_to,
        trust: item.trust,
        text: item.text,
      })),
    })
    const prompt = buildSynthesizeCommunityPrompt(payload)
    const inputSourceIds = [...new Set(items.flatMap(i => i.support_groups.flatMap(g => g.map(r => r.observation_id))))]
    const generated = await withTransientRetry(
      () => deps.models.generateJson({
        role: 'writer_llm',
        task_type: 'synthesize_community',
        prompt_version: PROMPT_VERSIONS.synthesize_community,
        schema_version: 'synthesize_community.v9',
        response_schema: SYNTHESIZE_COMMUNITY_V9_SCHEMA,
        system: prompt.system,
        user: prompt.user,
        input_source_ids: inputSourceIds,
        max_output_tokens: deps.config.runtime.reflect_max_output_tokens,
        deadline_ms: deps.config.runtime.llm_deadline_ms,
      }),
      {
        maxRetries: deps.config.runtime.transient_retry_attempts,
        baseMs: deps.config.runtime.transient_retry_base_ms,
      },
    )
    await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: scope.tenant_id })
    const modelRunId = generated.model_run.run_id

    if (!isPlainRecord(generated.data)) return { syn: undefined, modelRunId }
    const summaryText = typeof generated.data['summary_text'] === 'string'
      ? generated.data['summary_text'].trim()
      : ''
    if (summaryText.length === 0) return { syn: undefined, modelRunId }

    const citedRaw = generated.data['cited_item_indices']
    const citedItems: CommunityEvidenceItem[] = []
    if (Array.isArray(citedRaw)) {
      for (const idx of citedRaw) {
        if (typeof idx === 'number' && Number.isSafeInteger(idx) && idx >= 0 && idx < items.length) {
          const item = items[idx]
          if (item !== undefined) citedItems.push(item)
        }
      }
    }
    const groundingItems = citedItems.length > 0 ? citedItems : items
    // Taint follows every source fed into the LLM prompt (plus any prior summary text), not only cited indices.
    const synthesisTrust = resolveWorstV9Trust([
      ...items.map(item => item.trust),
      ...(previousSummary !== null && previousSummary.length > 0 ? [previousTrust ?? 'untrusted'] : []),
    ])
    const supportGroups: (readonly SourceRef[])[] = []
    for (const item of groundingItems) {
      for (const group of item.support_groups) {
        if (group.length > 0) supportGroups.push(group)
      }
    }
    const fallbackValidFrom = groundingItems[0]?.valid_from ?? nowIso
    const validFrom = normalizeIsoOrNull(generated.data['valid_from']) ?? fallbackValidFrom
    const parsedValidTo = normalizeIsoOrNull(generated.data['valid_to'])
    const validTo = parsedValidTo !== null && Date.parse(parsedValidTo) > Date.parse(validFrom)
      ? parsedValidTo
      : null

    let embeddingVector: readonly number[] | undefined
    try {
      const emb = await embedInSelectedSpace(deps, {
        texts: [summaryText],
        role: 'document',
        deadline_ms: deps.config.runtime.rerank_deadline_ms,
        bypass_cache: true,
      })
      const rawVec = emb.vectors[0]
      if (rawVec !== undefined && rawVec.length === expectedDim) {
        let normSq = 0
        for (const v of rawVec) normSq += v * v
        const norm = Math.sqrt(normSq)
        if (Number.isFinite(norm) && norm > 1e-12) {
          embeddingVector = rawVec.map(v => v / norm)
        }
      }
    } catch {
      // Embedding failure does not block lexical/temporal L3 synthesis commit.
    }

    const existing = existingByKey.get(communityKey)
    const syn = await deps.storage.upsertV9Synthesis({
      tenant_id: scope.tenant_id,
      namespace: scope.namespace,
      synthesis_id: existing?.synthesis_id ?? `syn_${randomUUID()}`,
      community_key: communityKey,
      valid_from: validFrom,
      valid_to: validTo,
      covered_log_position: graph.log_position,
      summary_text: summaryText,
      support_groups: supportGroups,
      embedding_space_id: spaceId,
      model_fingerprint: fingerprint,
      ...(embeddingVector === undefined ? {} : { embedding_vector: embeddingVector }),
      expected_scope_epoch: scopeState.deletion_epoch,
      expected_acl_version: scopeState.acl_version,
      now_iso: nowIso,
      trust: synthesisTrust,
    })
    return { syn, modelRunId }
  }

  try {
    const bucketsToRun = buckets.filter((bucket) => {
      const existing = existingByKey.get(bucket.community_key)
      return input.force === true || existing === undefined || existing.dirty || graph.log_position > existing.covered_log_position
    })
    const bucketResults = await runBoundedParallel(
      bucketsToRun,
      deps.config.retain.max_parallel_windows,
      async (bucket) => {
        const existing = existingByKey.get(bucket.community_key)
        const outcome = await synthesizeOne(
          bucket.community_key,
          existing?.summary_text ?? null,
          existing?.trust,
          bucket.items,
          bucket.entities,
        )
        const bucketFactIds = bucket.items.flatMap(it =>
          it.kind === 'assertion' ? [it.id.split(':')[1] ?? ''].filter(id => id.length > 0) : [],
        )
        return { outcome, bucketFactIds }
      },
    )
    for (const { outcome, bucketFactIds } of bucketResults) {
      if (outcome.modelRunId !== undefined) modelRunIds.push(outcome.modelRunId)
      if (outcome.syn !== undefined) {
        updatedSyntheses.push({ syn: outcome.syn, factIds: bucketFactIds })
      }
    }

    // Refresh `scope_rolling_summary` from the active community syntheses (or top chronological items).
    const summarySourceItems: CommunityEvidenceItem[] = updatedSyntheses.length > 0
      ? updatedSyntheses.map(({ syn: s }) => ({
        id: `L3:${s.synthesis_id}:v${String(s.revision)}`,
        kind: 'episode' as const,
        valid_from: s.valid_from,
        valid_to: s.valid_to,
        text: s.summary_text,
        support_groups: s.support_groups,
        token_count: Math.max(1, countTokens(s.summary_text)),
        trust: s.trust ?? 'untrusted',
      }))
      : buckets.flatMap(b => b.items).slice(-32)

    if (summarySourceItems.length > 0) {
      const rollingOutcome = await synthesizeOne(
        'scope_rolling_summary',
        scopeSummaryExisting?.summary_text ?? null,
        scopeSummaryExisting?.trust,
        summarySourceItems,
        [],
      )
      if (rollingOutcome.modelRunId !== undefined) modelRunIds.push(rollingOutcome.modelRunId)
      if (rollingOutcome.syn !== undefined) {
        updatedSyntheses.push({ syn: rollingOutcome.syn, factIds: graph.facts.map(f => f.fact_id) })
      }
    }
  } catch (error: unknown) {
    if (isLlmNotConfiguredError(error)) {
      return {
        namespace: scope.namespace,
        updated_models: [],
        skipped_reason: 'llm_not_configured',
        model_run_ids: modelRunIds,
      }
    }
    throw error
  }

  return {
    namespace: scope.namespace,
    updated_models: updatedSyntheses.map(({ syn, factIds }) => toMentalModelProjection(syn, factIds)),
    model_run_ids: modelRunIds,
  }
}

/**
 * Compatibility entrypoint for background worker source projection: triggers asynchronous
 * Phase 3 community consolidation when dirty L3 syntheses exist in the scope.
 * @param deps - Pipeline consolidation dependencies.
 * @param principal - Authenticated principal with write access.
 * @param input - Committed source scope and fence details.
 */
export async function projectSourceScenes(
  deps: ReflectDeps,
  principal: PrincipalContext,
  input: ProjectSourceScenesInput,
): Promise<void> {
  const dirty = await deps.storage.listV9Syntheses(input.tenant_id, [input.namespace], undefined, true)
  if (dirty.length === 0) return
  await reflectScope(deps, principal, {
    tenant_id: input.tenant_id,
    namespace: input.namespace,
    force: false,
  })
}
