/**
 * Pure semantics of as-of recall, trust weighting, and listing order. Providers apply these functions so that every
 * implementation of `ctx.memory` ranks and filters facts identically.
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import { MemoryError } from './errors.ts'
import type { ResidentId } from './ids.ts'
import type {
  MemoryActor, MemoryFact, MemoryItem, MemoryScope, MemoryScopeLayer, RecallQuery, RecallSpec, Trust,
} from './types.ts'

/** Every trust level, most trusted first. */
export const TRUST_LEVELS: readonly Trust[] = ['verified', 'internal', 'untrusted']

/** All five memory scope layers ordered from narrowest (ephemeral) to broadest (cross-space user). */
export const MEMORY_SCOPE_LAYERS: readonly MemoryScopeLayer[] = ['session', 'agent', 'project', 'space', 'global']

/**
 * Derive the default backward-compatible scope for a resident id.
 * @param resident - resident owner identifier.
 * @returns an `agent`-layer scope keyed by the resident id.
 */
export function defaultScopeForResident(resident: ResidentId): MemoryScope {
  return { layer: 'agent', id: resident }
}

/**
 * Format a memory scope as a deterministic composite key (`layer:id`).
 * @param scope - scope layer and identifier.
 * @returns canonical scope key string.
 */
export function scopeKey(scope: MemoryScope): string {
  return `${scope.layer}:${scope.id}`
}

/**
 * Resolve the ordered list of scopes a query should search across the 5-layer hierarchy.
 * @param resident - legacy resident owner identifier used when no explicit scope is provided.
 * @param scope - single target scope.
 * @param scopes - explicit ordered inheritance chain (e.g. session -> agent -> project -> space -> global).
 * @param layers - optional layer filter restricting which scopes are included.
 * @returns deduplicated scopes in precedence order.
 */
export function resolveScopeChain(
  resident: ResidentId,
  scope?: MemoryScope,
  scopes?: readonly MemoryScope[],
  layers?: readonly MemoryScopeLayer[],
): readonly MemoryScope[] {
  const base: readonly MemoryScope[] = scopes !== undefined && scopes.length > 0
    ? scopes
    : scope !== undefined
      ? [scope]
      : [defaultScopeForResident(resident)]
  const allowed = layers === undefined || layers.length === 0 ? undefined : new Set<MemoryScopeLayer>(layers)
  const seen = new Set<string>()
  const resolved: MemoryScope[] = []
  for (const entry of base) {
    if (allowed !== undefined && !allowed.has(entry.layer)) continue
    const key = scopeKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    resolved.push(entry)
  }
  return resolved
}

/**
 * Compare a trust level with a minimum.
 * @param trust - the level of a fact.
 * @param minimum - the least trusted level the caller admits.
 * @returns true when `trust` is as trusted as `minimum` or more.
 */
export function isTrustAtLeast(trust: Trust, minimum: Trust): boolean {
  return TRUST_LEVELS.indexOf(trust) <= TRUST_LEVELS.indexOf(minimum)
}

/**
 * Combine the trust of several origins into the trust of a fact derived from all of them.
 * @param levels - the trust of every origin; at least one.
 * @returns the least trusted level among them.
 */
export function leastTrusted(levels: readonly [Trust, ...Trust[]]): Trust {
  let least: Trust = levels[0]
  for (const level of levels) if (!isTrustAtLeast(level, least)) least = level
  return least
}

/**
 * Decide whether a fact holds at an instant: it holds from `validFrom` inclusive until `invalidAt` exclusive.
 * @param fact - the fact's validity interval.
 * @param asOf - the instant to evaluate.
 * @returns true when `validFrom <= asOf` and the fact has no `invalidAt` or `invalidAt > asOf`.
 */
export function isCurrentAt(fact: Pick<MemoryFact, 'validFrom' | 'invalidAt'>, asOf: Date): boolean {
  if (fact.validFrom.getTime() > asOf.getTime()) return false
  return fact.invalidAt === undefined || fact.invalidAt.getTime() > asOf.getTime()
}

/**
 * Apply recall defaults and range checks to a request.
 * @param query - the caller's request.
 * @param now - the instant that replaces an omitted `asOf`.
 * @returns the request with `asOf`, `recordedBy` (default `asOf`), `entities`, `minTrust`, and `recordUse` filled in.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `limit` is not a positive safe integer or `asOf` or `recordedBy` is an invalid date.
 */
export function resolveRecallQuery(query: RecallQuery, now: Date): RecallSpec {
  if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
    throw new MemoryError(`memory: recall limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
  }
  const asOf = query.asOf ?? now
  if (Number.isNaN(asOf.getTime())) throw new MemoryError('memory: recall asOf is an invalid date', 'MEMORY_INVALID_REQUEST')
  const recordedBy = query.recordedBy ?? asOf
  if (Number.isNaN(recordedBy.getTime())) throw new MemoryError('memory: recall recordedBy is an invalid date', 'MEMORY_INVALID_REQUEST')
  return {
    resident: query.resident,
    ...(query.scope === undefined ? {} : { scope: query.scope }),
    ...(query.scopes === undefined ? {} : { scopes: query.scopes }),
    ...(query.layers === undefined ? {} : { layers: query.layers }),
    ...(query.kinds === undefined ? {} : { kinds: query.kinds }),
    text: query.text,
    entities: query.entities ?? [],
    asOf,
    recordedBy,
    limit: query.limit,
    minTrust: query.minTrust ?? 'untrusted',
    recordUse: query.recordUse ?? true,
    ...(query.clientId === undefined ? {} : { clientId: query.clientId }),
  }
}

/**
 * Turn a matched fact into a recall item.
 * @param fact - the matched fact.
 * @param relevance - the provider's relevance score before trust weighting.
 * @param untrustedWeight - factor in [0, 1] applied to untrusted facts only.
 * @returns the item with the weighted score and an `untrustedMarker` that is true exactly for untrusted facts.
 */
export function scoreFact(fact: MemoryFact, relevance: number, untrustedWeight: number): MemoryItem {
  const untrusted = fact.trust === 'untrusted'
  return {
    id: fact.id,
    statement: fact.statement,
    entities: fact.entities,
    ...(fact.entity === undefined ? {} : { entity: fact.entity }),
    ...(fact.predicate === undefined ? {} : { predicate: fact.predicate }),
    ...(fact.scope === undefined ? {} : { scope: fact.scope }),
    ...(fact.kind === undefined ? {} : { kind: fact.kind }),
    ...(fact.pinned === undefined ? {} : { pinned: fact.pinned }),
    ...(fact.paused === undefined ? {} : { paused: fact.paused }),
    ...(fact.pausedAt === undefined ? {} : { pausedAt: fact.pausedAt }),
    ...(fact.accessCount === undefined ? {} : { accessCount: fact.accessCount }),
    validFrom: fact.validFrom,
    ...(fact.invalidAt === undefined ? {} : { invalidAt: fact.invalidAt }),
    ...(fact.archivedAt === undefined ? {} : { archivedAt: fact.archivedAt }),
    ...(fact.supersedesFactId === undefined ? {} : { supersedesFactId: fact.supersedesFactId }),
    ...(fact.tags === undefined ? {} : { tags: fact.tags }),
    ...(fact.metadata === undefined ? {} : { metadata: fact.metadata }),
    source: fact.source,
    trust: fact.trust,
    score: untrusted ? relevance * untrustedWeight : relevance,
    untrustedMarker: untrusted,
  }
}

/**
 * Order recall items: higher score first, then later `validFrom`, then smaller fact id, so equal scores rank the same
 * way on every run.
 * @param a - first item.
 * @param b - second item.
 * @returns a negative number when `a` ranks before `b`, positive when after, zero only for the same fact.
 */
export function compareRecallItems(a: MemoryItem, b: MemoryItem): number {
  if (a.score !== b.score) return b.score - a.score
  return compareValidFromThenId(a, b)
}

/**
 * Order current-fact listings: later `validFrom` first, then smaller fact id. The order does not depend on the
 * instant of listing, so a `MemoryPageRequest.after` cursor stays valid while facts are invalidated between pages.
 * @param a - first fact.
 * @param b - second fact.
 * @returns a negative number when `a` lists before `b`, positive when after, zero only for the same fact.
 */
export function compareListedFacts(a: MemoryFact, b: MemoryFact): number {
  return compareValidFromThenId(a, b)
}

function compareValidFromThenId(a: MemoryFact, b: MemoryFact): number {
  const byValidFrom = b.validFrom.getTime() - a.validFrom.getTime()
  if (byValidFrom !== 0) return byValidFrom
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

/**
 * Select the items a recall may return. This is the last step of every provider's `recall`: it enforces the
 * visibility rule even when an index returned stale candidates.
 * @param candidates - scored matches; may include facts that are not current at `spec.asOf`.
 * @param spec - the resolved request.
 * @returns at most `spec.limit` items that hold at `spec.asOf` and meet `spec.minTrust`, ordered by {@link compareRecallItems}.
 */
export function selectRecall(candidates: readonly MemoryItem[], spec: RecallSpec): readonly MemoryItem[] {
  return candidates
    .filter(item => item.paused !== true && isCurrentAt(item, spec.asOf) && isTrustAtLeast(item.trust, spec.minTrust))
    .sort(compareRecallItems)
    .slice(0, spec.limit)
}

/**
 * Render an actor as the stable text a provider stores with an invalidation.
 * @param actor - who invalidated the fact.
 * @returns `human:<principal>`, `agent:<resident>`, or `system:<job>`.
 */
export function formatActor(actor: MemoryActor): string {
  switch (actor.kind) {
    case 'human': return `human:${actor.principal}`
    case 'agent': return `agent:${actor.resident}`
    case 'system': return `system:${actor.job}`
    default: return assertNever(actor, 'memory actor kind')
  }
}

/** Standard Reciprocal Rank Fusion rank-smoothing constant `k`. */
export const DEFAULT_RRF_K = 60

/** Default modality weights for hybrid Graphiti RRF fusion across lexical, semantic, and graph channels. */
export const DEFAULT_RRF_WEIGHTS = { lex: 1.0, sem: 0.9, graph: 1.1 } as const

/** Default MMR relevance-vs-diversity trade-off parameter (`lambda`). */
export const DEFAULT_MMR_LAMBDA = 0.7

/** Modality scores and age for one candidate entering {@link rrfFuseScores}. */
export interface RrfCandidateInput {
  readonly id: string
  /** Positive lexical BM25 / FTS5 score (0 when unmatched). */
  readonly lexScore: number
  /** Positive semantic / vector cosine score (0 when unmatched). */
  readonly semScore: number
  /** Positive Personalized PageRank graph score (0 when unmatched). */
  readonly graphScore: number
  /** Non-negative age in days (`Delta t`) for exponential temporal decay. */
  readonly ageDays: number
}

/** Tuning parameters for {@link rrfFuseScores}. */
export interface RrfFusionOptions {
  /** Rank smoothing constant `k`; defaults to {@link DEFAULT_RRF_K} (60). */
  readonly k?: number | undefined
  /** Half-life in days controlling decay constant `gamma = ln(2) / halfLifeDays`; defaults to 30. */
  readonly halfLifeDays?: number | undefined
  /** Explicit exponential decay rate `gamma` per day; overrides `halfLifeDays` when supplied. */
  readonly decayRate?: number | undefined
  /** Per-modality fusion weights; defaults to {@link DEFAULT_RRF_WEIGHTS}. */
  readonly weights?: {
    readonly lex: number
    readonly sem: number
    readonly graph: number
  } | undefined
}

/**
 * Compute bounded Ebbinghaus-style reinforcement multiplier from recall access count.
 * Returns `1` for unused facts and grows logarithmically up to `1.45` for frequently validated facts.
 * @param accessCount - recorded recall uses.
 * @returns reinforcement multiplier in `[1, 1.45]`.
 */
export function ebbinghausBoost(accessCount: number | undefined): number {
  const count = accessCount !== undefined && Number.isFinite(accessCount) && accessCount > 0 ? accessCount : 0
  if (count === 0) return 1
  return Math.min(1.45, 1 + 0.12 * Math.log1p(count))
}

const MULTI_VALUED_RELATION_EXACT = new Set([
  'depends_on', 'blocked_by', 'references', 'includes', 'integrates_with', 'mentions',
  'relates_to', 'documents', 'discusses', 'supports', 'collaborates_with', 'targets',
  'part_of', 'member_of', 'tags', 'built_with', 'contains', 'links_to', 'cites',
])

/**
 * Determine whether a knowledge-graph edge relation is single-valued (functional 1:1) and should automatically
 * supersede older edges from the same source entity when a newer target is recorded.
 * Associative many-to-many relations (`depends_on`, `blocked_by`, `references`, `includes`, `integrates_with`,
 * `mentions`, `relates_to`, `documents`, `discusses`, etc.) return `false` so multiple simultaneous targets remain valid.
 * @param relation - normalized or raw edge relation label.
 * @returns true when at most one active target should hold for `(scope, sourceEntity, relation)`.
 */
export function isSingleValuedRelation(relation: string): boolean {
  const normalized = relation.normalize('NFC').trim().toLowerCase().replace(/[\s-]+/gu, '_')
  return !MULTI_VALUED_RELATION_EXACT.has(normalized)
}

/**
 * Compute exponential temporal recency decay `exp(-gamma * ageDays)` in `(0, 1]`.
 * @param ageDays - elapsed time in days (clamped to `>= 0`).
 * @param halfLifeDays - age in days at which decay reaches `0.5`; defaults to 30.
 * @returns decay multiplier in `(0, 1]`.
 */
export function exponentialDecay(ageDays: number, halfLifeDays = 30): number {
  const clampedAge = Math.max(0, Number.isFinite(ageDays) ? ageDays : 0)
  const gamma = Math.LN2 / Math.max(1e-6, halfLifeDays)
  return Math.exp(-gamma * clampedAge)
}

function buildModalityRanks(
  candidates: readonly RrfCandidateInput[],
  selector: (candidate: RrfCandidateInput) => number,
): ReadonlyMap<string, number> {
  const positive = candidates
    .filter(candidate => selector(candidate) > 0)
    .sort((left, right) => {
      const diff = selector(right) - selector(left)
      return diff !== 0 ? diff : left.id.localeCompare(right.id)
    })
  const ranks = new Map<string, number>()
  let lastScore: number | undefined
  let lastRank = 1
  positive.forEach((candidate, index) => {
    const score = selector(candidate)
    const rank = lastScore !== undefined && Math.abs(score - lastScore) <= 1e-12 ? lastRank : index + 1
    ranks.set(candidate.id, rank)
    lastScore = score
    lastRank = rank
  })
  return ranks
}

/** Default recency half-life in days when `decayRate` is omitted (Spec Ch. 15.2 recency decay). */
export const DEFAULT_RRF_HALF_LIFE_DAYS = 30

/** Resolved RRF fusion parameters produced by {@link resolveRrfFusionSpec}. */
export interface ResolvedRrfFusionSpec {
  readonly k: number
  readonly weights: { readonly lex: number; readonly sem: number; readonly graph: number }
  readonly gamma: number
}

/**
 * Resolve RRF fusion weights, smoothing constant, and decay rate explicitly before scoring.
 * @param options - optional RRF fusion overrides.
 * @returns resolved RRF specification.
 */
export function resolveRrfFusionSpec(options: RrfFusionOptions = {}): ResolvedRrfFusionSpec {
  const k = options.k !== undefined ? options.k : DEFAULT_RRF_K
  const weights = options.weights !== undefined ? options.weights : DEFAULT_RRF_WEIGHTS
  const halfLifeDays = options.halfLifeDays !== undefined ? options.halfLifeDays : DEFAULT_RRF_HALF_LIFE_DAYS
  const gamma = options.decayRate !== undefined
    ? Math.max(0, options.decayRate)
    : Math.LN2 / Math.max(1e-6, halfLifeDays)
  return { k, weights, gamma }
}

/**
 * Fuse lexical, semantic, and graph rankings with Reciprocal Rank Fusion and recency decay.
 * @param candidates - scored candidates across modalities.
 * @param options - optional RRF smoothing constant, modality weights, and decay rate.
 * @returns map from candidate id to fused RRF score.
 */
export function rrfFuseScores(
  candidates: readonly RrfCandidateInput[],
  options: RrfFusionOptions = {},
): ReadonlyMap<string, number> {
  const scores = new Map<string, number>()
  if (candidates.length === 0) return scores
  const { k, weights, gamma } = resolveRrfFusionSpec(options)

  const lexRanks = buildModalityRanks(candidates, candidate => candidate.lexScore)
  const semRanks = buildModalityRanks(candidates, candidate => candidate.semScore)
  const graphRanks = buildModalityRanks(candidates, candidate => candidate.graphScore)

  for (const candidate of candidates) {
    const decay = Math.exp(-gamma * Math.max(0, candidate.ageDays))
    let total = 0
    const rLex = lexRanks.get(candidate.id)
    if (rLex !== undefined) total += (weights.lex / (k + rLex)) * decay
    const rSem = semRanks.get(candidate.id)
    if (rSem !== undefined) total += (weights.sem / (k + rSem)) * decay
    const rGraph = graphRanks.get(candidate.id)
    if (rGraph !== undefined) total += (weights.graph / (k + rGraph)) * decay
    scores.set(candidate.id, total)
  }
  return scores
}

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

function buildTextShingles(text: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  const add = (key: string, weight: number): void => {
    counts.set(key, (counts.get(key) ?? 0) + weight)
  }
  const normalized = text.normalize('NFC').toLowerCase()
  for (const token of normalized.split(/[^\p{L}\p{N}\p{M}]+/u)) {
    if (token.length === 0) continue
    const chars = Array.from(token)
    if (CJK_CHAR_RE.test(token)) {
      if (chars.length >= 2) {
        for (let i = 0; i + 2 <= chars.length; i += 1) add(`c2:${chars.slice(i, i + 2).join('')}`, 1)
      } else {
        add(`c1:${token}`, 0.5)
      }
      if (chars.length >= 3) {
        for (let i = 0; i + 3 <= chars.length; i += 1) add(`c3:${chars.slice(i, i + 3).join('')}`, 1.2)
      }
    } else if (chars.length >= 2) {
      add(`w:${token}`, 1.5)
      if (chars.length >= 4) {
        for (let i = 0; i + 3 <= chars.length; i += 1) add(`g3:${chars.slice(i, i + 3).join('')}`, 0.4)
      }
    }
  }
  return counts
}

function shingleCosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (const [key, val] of a) {
    normA += val * val
    const other = b.get(key)
    if (other !== undefined) dot += val * other
  }
  for (const val of b.values()) normB += val * val
  if (normA === 0 || normB === 0) return 0
  return Math.min(1, Math.max(0, dot / Math.sqrt(normA * normB)))
}

/**
 * Compute multilingual (English + CJK) lexical-shingle cosine similarity between two strings in `[0, 1]`.
 * @param left - first text.
 * @param right - second text.
 * @returns cosine similarity in `[0, 1]`.
 */
export function textSimilarity(left: string, right: string): number {
  return shingleCosine(buildTextShingles(left), buildTextShingles(right))
}

/** Minimal candidate item accepted by {@link rerankWithMmr}. */
export interface MmrCandidate {
  readonly id: string
  readonly text: string
  /** Query-relative relevance score (`>= 0`). */
  readonly score: number
  /** Optional unit-normalized embedding vector for exact dense pairwise cosine similarity. */
  readonly vector?: Float32Array | undefined
}

/** Options controlling {@link rerankWithMmr}. */
export interface MmrOptions {
  /** Relevance vs diversity trade-off `lambda` in `[0, 1]`; defaults to {@link DEFAULT_MMR_LAMBDA} (0.7). */
  readonly lambda?: number | undefined
  /** Maximum items to return; defaults to all items. */
  readonly limit?: number | undefined
}

function pairSimilarity(
  a: MmrCandidate,
  b: MmrCandidate,
  shingles: ReadonlyMap<string, ReadonlyMap<string, number>>,
): number {
  if (a.vector !== undefined && b.vector !== undefined && a.vector.length === b.vector.length) {
    let dot = 0
    for (let i = 0; i < a.vector.length; i += 1) {
      dot += (a.vector[i] ?? 0) * (b.vector[i] ?? 0)
    }
    return Math.min(1, Math.max(0, dot))
  }
  const sa = shingles.get(a.id)
  const sb = shingles.get(b.id)
  return sa !== undefined && sb !== undefined ? shingleCosine(sa, sb) : 0
}

/**
 * Diversify ranked retrieval candidates using Maximal Marginal Relevance (MMR):
 * `MMR(f_i) = lambda * sim(q, f_i) - (1 - lambda) * max_{f_j in S} sim(f_i, f_j)`.
 * @param items - pre-ranked candidates (best relevance first).
 * @param options - trade-off parameter `lambda` and optional `limit`.
 * @returns reranked subset balancing relevance and topical diversity.
 */
export function rerankWithMmr<T extends MmrCandidate>(
  items: readonly T[],
  options: MmrOptions = {},
): readonly T[] {
  const limit = options.limit === undefined ? items.length : Math.min(items.length, Math.max(0, options.limit))
  if (limit === 0) return []
  if (items.length <= 1 || limit === 1) return items.slice(0, limit)

  const lambda = Math.min(1, Math.max(0, options.lambda ?? DEFAULT_MMR_LAMBDA))
  const maxScore = Math.max(Number.MIN_VALUE, ...items.map(item => Math.max(0, item.score)))
  const shingles = new Map<string, ReadonlyMap<string, number>>()
  for (const item of items) {
    if (item.vector === undefined) shingles.set(item.id, buildTextShingles(item.text))
  }

  const remaining = [...items]
  const selected: T[] = []
  const first = remaining.shift()
  if (first !== undefined) selected.push(first)

  while (selected.length < limit && remaining.length > 0) {
    let bestIdx = 0
    let bestMmr = Number.NEGATIVE_INFINITY
    for (let i = 0; i < remaining.length; i += 1) {
      const candidate = remaining[i]
      if (candidate === undefined) continue
      const relevance = Math.max(0, candidate.score) / maxScore
      let maxRedundancy = 0
      for (const chosen of selected) {
        const sim = pairSimilarity(candidate, chosen, shingles)
        if (sim > maxRedundancy) maxRedundancy = sim
      }
      const mmrScore = lambda * relevance - (1 - lambda) * maxRedundancy
      if (mmrScore > bestMmr + 1e-12) {
        bestMmr = mmrScore
        bestIdx = i
      }
    }
    const [picked] = remaining.splice(bestIdx, 1)
    if (picked !== undefined) selected.push(picked)
  }

  return selected
}
