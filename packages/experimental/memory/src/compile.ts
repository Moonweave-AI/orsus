/**
 * Pure rules of compiled recall: request resolution, the token estimate, contradiction grouping, and budget packing.
 * Providers gather candidates and apply these functions, so every implementation of `ctx.memory` builds the same bundle.
 */

import type { RecallSize } from './engine-types.ts'
import { MemoryError } from './errors.ts'
import { isTrustAtLeast, leastTrusted, resolveRecallQuery, scoreFact, TRUST_LEVELS } from './semantics.ts'
import type {
  CompileOptions, CompileQuery, CompileSpec, MemoryBundle, MemoryContradiction, MemoryEpisodeItem, MemoryFact,
  MemoryItem, MemoryProcedureItem, Trust,
} from './types.ts'
import type { FactId } from './ids.ts'

/** What {@link packBundle} arranges. */
export interface BundleInput {
  /** Ranked candidate facts that hold at the instant, best first. */
  readonly facts: readonly MemoryItem[]
  /** Every current fact of each relationship that has two or more current facts, including non-candidates. */
  readonly groups: readonly (readonly MemoryFact[])[]
  /** Ranked candidate episodes, best first. */
  readonly episodes: readonly MemoryEpisodeItem[]
  /** Ranked candidate procedures compiled into the prompt bundle when supplied. */
  readonly procedures?: readonly MemoryProcedureItem[] | undefined
  readonly tokenBudget: number
  /** Characters per estimated token; a positive finite number. */
  readonly charsPerToken: number
  /** Factor in [0, 1] that gives a conflicting non-candidate fact its score. */
  readonly untrustedWeight: number
}

/**
 * Estimate the tokens of a text without a tokenizer, so a bundle's size is the same on every provider and run.
 * @param text - statement or summary.
 * @param charsPerToken - characters per token; a positive finite number.
 * @returns `ceil(length / charsPerToken)` where length counts UTF-16 code units.
 */
export function estimateTokens(text: string, charsPerToken: number): number {
  return Math.ceil(text.length / charsPerToken)
}

const RECALL_SIZE_TOKENS = { small: 800, medium: 2000, large: 6000 } as const

/** Minimum custom recall token budget accepted by {@link RecallSize}. */
export const RECALL_SIZE_MIN_TOKENS = 64

/** Maximum custom recall token budget accepted by {@link RecallSize}. */
export const RECALL_SIZE_MAX_TOKENS = 128_000

/**
 * Validate whether an untrusted value is a supported {@link RecallSize} preset or custom token integer.
 * @param value - candidate recall size.
 * @returns true when `value` is a known preset or a safe integer in `[64, 128000]`.
 */
export function isValidRecallSize(value: unknown): value is RecallSize {
  if (value === 'auto' || value === 'small' || value === 'medium' || value === 'large') return true
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= RECALL_SIZE_MIN_TOKENS
    && value <= RECALL_SIZE_MAX_TOKENS
}

/**
 * Most tokens a recalled memory block may use. A block holds only what matched, so a simple question stays
 * small under any ceiling.
 * @param size - the person's choice (`'auto'`, named preset, or custom token budget).
 * @param contextWindow - the answering model's context window, when known.
 * @returns the ceiling in estimated tokens: `'auto'` is one percent of the window (between 1500 and 6000),
 * named presets return fixed ceilings, and numeric values are rounded and clamped to `[64, 128000]`.
 */
export function recallTokenCeiling(size: RecallSize, contextWindow?: number): number {
  if (typeof size === 'number') {
    if (!Number.isFinite(size)) return RECALL_SIZE_TOKENS.medium
    return Math.min(RECALL_SIZE_MAX_TOKENS, Math.max(RECALL_SIZE_MIN_TOKENS, Math.round(size)))
  }
  if (size !== 'auto') return RECALL_SIZE_TOKENS[size]
  if (contextWindow === undefined || contextWindow <= 0) return RECALL_SIZE_TOKENS.medium
  return Math.min(RECALL_SIZE_TOKENS.large, Math.max(1500, Math.round(contextWindow / 100)))
}

/**
 * Apply compile defaults and range checks.
 * @param query - the caller's request.
 * @param options - the instant and token budget.
 * @param now - the instant that replaces an omitted `asOf`.
 * @returns the recall request with every default, and the budget.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `tokenBudget` or `limit` is not a positive safe integer, or `asOf` or
 * `recordedBy` is invalid.
 */
export function resolveCompile(query: CompileQuery, options: CompileOptions, now: Date): CompileSpec {
  if (!Number.isSafeInteger(options.tokenBudget) || options.tokenBudget < 1) {
    throw new MemoryError(`memory: compile tokenBudget must be a positive safe integer, got ${options.tokenBudget}`, 'MEMORY_INVALID_REQUEST')
  }
  return {
    query: resolveRecallQuery({
      resident: query.resident,
      text: query.text,
      limit: query.limit,
      ...query.scope === undefined ? {} : { scope: query.scope },
      ...query.scopes === undefined ? {} : { scopes: query.scopes },
      ...query.layers === undefined ? {} : { layers: query.layers },
      ...query.kinds === undefined ? {} : { kinds: query.kinds },
      ...query.entities === undefined ? {} : { entities: query.entities },
      ...options.asOf === undefined ? {} : { asOf: options.asOf },
      ...options.recordedBy === undefined ? {} : { recordedBy: options.recordedBy },
      ...query.minTrust === undefined ? {} : { minTrust: query.minTrust },
      ...query.recordUse === undefined ? {} : { recordUse: query.recordUse },
      ...query.clientId === undefined ? {} : { clientId: query.clientId },
    }, now),
    tokenBudget: options.tokenBudget,
  }
}

/**
 * Normalize a subject or predicate for conflict grouping: Unicode NFC, collapsed whitespace, lower case.
 * @param name - entity or predicate as written.
 * @returns the grouping key part.
 */
export function conflictPart(name: string): string {
  return name.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

/**
 * Group facts by their single-valued relationship.
 * @param facts - current facts; those without both `entity` and `predicate` never conflict.
 * @returns the facts of each relationship that has two or more distinct statements, keyed by relationship.
 */
export function conflictingGroups(facts: readonly MemoryFact[]): MemoryFact[][] {
  const groups = new Map<string, MemoryFact[]>()
  for (const fact of facts) {
    if (fact.entity === undefined || fact.predicate === undefined) continue
    const key = JSON.stringify([conflictPart(fact.entity), conflictPart(fact.predicate)])
    groups.set(key, [...groups.get(key) ?? [], fact])
  }
  return [...groups.values()].filter(group => new Set(group.map(fact => conflictPart(fact.statement))).size >= 2)
}

/**
 * Order facts of one relationship by trust, most trusted first, then later `validFrom`, then smaller id.
 * @param a - first fact.
 * @param b - second fact.
 * @returns a negative number when `a` is preferred over `b`, positive when after, zero only for the same fact.
 */
export function comparePreferred(a: MemoryFact, b: MemoryFact): number {
  const byTrust = TRUST_LEVELS.indexOf(a.trust) - TRUST_LEVELS.indexOf(b.trust)
  if (byTrust !== 0) return byTrust
  const byValidFrom = b.validFrom.getTime() - a.validFrom.getTime()
  if (byValidFrom !== 0) return byValidFrom
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

/**
 * Describe the conflict among current facts of one relationship.
 * @param group - current facts sharing an entity and predicate.
 * @returns the contradiction, or undefined when fewer than two distinct statements remain.
 */
export function describeConflict(group: readonly MemoryFact[]): MemoryContradiction | undefined {
  const [preferred, ...others] = [...group].sort(comparePreferred)
  const [second, ...rest] = others
  if (preferred === undefined || second === undefined) return undefined
  if (preferred.entity === undefined || preferred.predicate === undefined) return undefined
  if (new Set(group.map(fact => conflictPart(fact.statement))).size < 2) return undefined
  return {
    entity: preferred.entity,
    predicate: preferred.predicate,
    preferred: preferred.id,
    facts: [preferred.id, second.id, ...rest.map(fact => fact.id)],
  }
}

interface Unit {
  readonly items: readonly MemoryItem[]
  readonly contradiction?: MemoryContradiction
}

/**
 * Pack ranked candidates into a bundle that fits a token budget. Facts are placed first, each contradiction as one
 * unit with all its members, then episodes. A unit that does not fit is dropped whole and later, smaller units are
 * still tried, so the result does not depend on the order of equal-cost items.
 * @param input - candidates, conflict groups, and sizing.
 * @returns the bundle; `tokens` never exceeds the budget.
 */
export function packBundle(input: BundleInput): MemoryBundle {
  const described = input.groups.map(group => ({ group, contradiction: describeConflict(group) }))
  const byFact = new Map<FactId, { group: readonly MemoryFact[]; contradiction: MemoryContradiction }>()
  for (const { group, contradiction } of described) {
    if (contradiction === undefined) continue
    for (const fact of group) byFact.set(fact.id, { group, contradiction })
  }
  const ranked = new Map(input.facts.map(item => [item.id, item]))
  const placed = new Set<FactId>()
  const units: Unit[] = []
  for (const item of input.facts) {
    if (placed.has(item.id)) continue
    const conflict = byFact.get(item.id)
    if (conflict === undefined) {
      placed.add(item.id)
      units.push({ items: [item] })
      continue
    }
    const members = [...conflict.group].sort(comparePreferred)
    for (const member of members) placed.add(member.id)
    units.push({
      contradiction: conflict.contradiction,
      items: members.map(member => ranked.get(member.id) ?? scoreFact(member, 0, input.untrustedWeight)),
    })
  }
  let tokens = 0
  let omitted = 0
  const facts: MemoryItem[] = []
  const contradictions: MemoryContradiction[] = []
  for (const unit of units) {
    const cost = unit.items.reduce((sum, item) => sum + estimateTokens(item.statement, input.charsPerToken), 0)
    if (tokens + cost > input.tokenBudget) {
      omitted += 1
      continue
    }
    tokens += cost
    facts.push(...unit.items)
    if (unit.contradiction !== undefined) contradictions.push(unit.contradiction)
  }
  const episodes: MemoryEpisodeItem[] = []
  for (const episode of input.episodes) {
    const cost = estimateTokens(episode.summary, input.charsPerToken)
    if (tokens + cost > input.tokenBudget) {
      omitted += 1
      continue
    }
    tokens += cost
    episodes.push(episode)
  }
  const procedures: MemoryProcedureItem[] | undefined = input.procedures === undefined ? undefined : []
  if (input.procedures !== undefined && procedures !== undefined) {
    for (const procedure of input.procedures) {
      const cost = estimateTokens(`${procedure.name}: ${procedure.description}`, input.charsPerToken)
      if (tokens + cost > input.tokenBudget) {
        omitted += 1
        continue
      }
      tokens += cost
      procedures.push(procedure)
    }
  }
  const levels: Trust[] = [
    ...facts.map(item => item.trust),
    ...episodes.map(item => item.trust),
    ...(procedures ?? []).map(item => item.trust),
  ]
  const [first, ...more] = levels
  return {
    facts,
    episodes,
    ...(procedures === undefined ? {} : { procedures }),
    contradictions,
    trustFloor: first === undefined ? 'verified' : leastTrusted([first, ...more]),
    tokens,
    omitted,
  }
}

/**
 * Check a trust level against a minimum for procedures and rank by score, success rate, then id.
 * @param procedures - scored candidate procedures.
 * @param minTrust - least trusted level admitted.
 * @param limit - maximum number returned.
 * @returns the admitted procedures, best score first, truncated to `limit`.
 */
export function selectProcedures(
  procedures: readonly MemoryProcedureItem[],
  minTrust: Trust,
  limit: number,
): readonly MemoryProcedureItem[] {
  return procedures
    .filter(item => isTrustAtLeast(item.trust, minTrust))
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      if (a.successes !== b.successes) return b.successes - a.successes
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })
    .slice(0, limit)
}

/**
 * Check a trust level against a minimum for episodes, the counterpart of the fact filter in `selectRecall`.
 * @param episodes - scored candidates.
 * @param minTrust - least trusted level admitted.
 * @param limit - maximum number returned.
 * @returns the admitted episodes, best score first, then later `recordedAt`, then smaller id, truncated to `limit`.
 */
export function selectEpisodes(episodes: readonly MemoryEpisodeItem[], minTrust: Trust, limit: number): readonly MemoryEpisodeItem[] {
  return episodes
    .filter(item => isTrustAtLeast(item.trust, minTrust))
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      const byRecorded = b.recordedAt.getTime() - a.recordedAt.getTime()
      if (byRecorded !== 0) return byRecorded
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })
    .slice(0, limit)
}
