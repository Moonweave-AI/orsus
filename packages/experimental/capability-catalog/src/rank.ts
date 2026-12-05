/**
 * Deterministic ranking of catalog entries: text relevance, evaluator verdict, and publisher trust.
 * @module @moonweaveai/dsh-experimental-capability-catalog/rank
 */

import type { CapabilityEntry, CapabilityEvaluator, CapabilityQuery, RankedCapability, RankingSettings } from './types.ts'

const NAME_TOKEN_MATCH = 1
const NAME_SUBSTRING_MATCH = 0.8
const DESCRIPTION_MATCH = 0.5
const PUBLISHER_MATCH = 0.4

/**
 * Split text into lowercase letter and digit runs.
 * @param text - any text.
 * @returns the tokens in order of appearance.
 */
export function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(token => token !== '')
}

function relevanceOf(entry: CapabilityEntry, tokens: readonly string[]): number {
  const nameTokens = tokenize(entry.name)
  const name = entry.name.toLowerCase()
  const description = `${entry.description} ${entry.costNotes}`.toLowerCase()
  const publisher = entry.publisher.toLowerCase()
  let total = 0
  for (const token of tokens) {
    if (nameTokens.includes(token)) total += NAME_TOKEN_MATCH
    else if (name.includes(token)) total += NAME_SUBSTRING_MATCH
    else if (description.includes(token)) total += DESCRIPTION_MATCH
    else if (publisher.includes(token)) total += PUBLISHER_MATCH
  }
  return total / tokens.length
}

/** Evaluator part of the score: the pass rate of a passing verdict, the shortfall below 1 of a failing one, 0 without one. */
function evaluatorScore(evaluator: CapabilityEvaluator | undefined): number {
  if (evaluator === undefined) return 0
  return evaluator.passed ? evaluator.passRate : -(1 - evaluator.passRate)
}

function round(value: number): number {
  return Math.round(value * 1e9) / 1e9
}

/**
 * Rank entries for a query. With query text, entries that match no token are dropped.
 * @param entries - candidate entries.
 * @param query - text, kind filter, and limit.
 * @param settings - validated ranking settings.
 * @returns results ordered by descending score, then ascending id by code unit, so equal scores order the same on every run.
 */
export function rankEntries(
  entries: readonly CapabilityEntry[],
  query: CapabilityQuery,
  settings: RankingSettings,
): RankedCapability[] {
  const tokens = [...new Set(tokenize(query.text ?? ''))]
  const levels = new Map(Object.entries(settings.publishers))
  const ranked: RankedCapability[] = []
  for (const entry of entries) {
    if (query.kind !== undefined && entry.kind !== query.kind) continue
    const relevance = tokens.length === 0 ? 0 : relevanceOf(entry, tokens)
    if (tokens.length > 0 && relevance === 0) continue
    const trust = levels.get(entry.publisher) ?? settings.defaultLevel
    const score = round(
      settings.weights.relevance * relevance
      + settings.weights.evaluator * evaluatorScore(entry.evaluator)
      + settings.weights.trust * settings.levelWeights[trust],
    )
    ranked.push({ entry, score, relevance: round(relevance), trust })
  }
  ranked.sort((a, b) => b.score - a.score || (a.entry.id < b.entry.id ? -1 : 1))
  return query.limit === undefined ? ranked : ranked.slice(0, query.limit)
}
