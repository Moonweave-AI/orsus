/**
 * Story relevance: max cosine against caller-supplied descriptions, times
 * source credibility, times novelty against recent stories.
 * @module @moonweaveai/dsh-experimental-signals/score
 */

import type { StoryId } from './types.ts'
import type { StoredScore } from './types.ts'
import { cosine, embed } from './normalize.ts'

/** One description already checked for a non-blank id and text. */
export interface ScoreText {
  readonly id: string
  readonly text: string
}

/** One other story the novelty window may include. */
export interface NoveltyNeighbor {
  readonly id: StoryId
  readonly embedding: readonly number[]
  readonly lastSeen: number
}

/** Inputs of one score. */
export interface ScoreRequest {
  readonly embedding: readonly number[]
  readonly sources: readonly string[]
  readonly selfId: StoryId
  readonly neighbors: readonly NoveltyNeighbor[]
  readonly descriptions: readonly ScoreText[]
  readonly now: number
  readonly noveltyWindowMs: number
  readonly dimensions: number
  /** Cosine at or above this value also counts as a description match. */
  readonly similarityMin: number
  /** Credibility weight of one source. Unknown sources use the default. */
  readonly credibilityOf: (source: string) => number
}

/**
 * Credibility of a story is the maximum weight among its sources.
 * @param sources - source ids on the story. The first is the fallback name.
 * @param credibilityOf - weight lookup.
 * @returns the winning weight and the source that produced it.
 */
export function storyCredibility(
  sources: readonly string[],
  credibilityOf: (source: string) => number,
): { readonly value: number; readonly source: string } {
  let value = 0
  let source = sources[0] ?? ''
  let seen = false
  for (const candidate of sources) {
    const weight = credibilityOf(candidate)
    if (!seen || weight > value) {
      value = weight
      source = candidate
      seen = true
    }
  }
  return { value, source }
}

/**
 * `1` minus the strongest cosine against another story in the novelty window.
 * @param embedding - this story's centroid.
 * @param selfId - excluded neighbor.
 * @param neighbors - other stories.
 * @param now - pipeline clock in epoch milliseconds.
 * @param windowMs - inclusive distance from `now` to a neighbor's `lastSeen`.
 * @returns novelty in `[0, 1]`.
 */
export function storyNovelty(
  embedding: readonly number[],
  selfId: StoryId,
  neighbors: readonly NoveltyNeighbor[],
  now: number,
  windowMs: number,
): number {
  let best = 0
  for (const neighbor of neighbors) {
    if (neighbor.id === selfId) continue
    if (Math.abs(now - neighbor.lastSeen) > windowMs) continue
    best = Math.max(best, cosine(embedding, neighbor.embedding))
  }
  return 1 - best
}

/**
 * Description ids that explain the cosine component.
 * The ids that tie for the maximum positive cosine are included, and so is
 * every description whose cosine reaches `similarityMin`.
 * @param embedding - story centroid.
 * @param descriptions - caller texts.
 * @param dimensions - embedding width.
 * @param similarityMin - extra-match floor.
 * @returns the max cosine and the matching ids in first-seen order.
 */
export function matchingDescriptions(
  embedding: readonly number[],
  descriptions: readonly ScoreText[],
  dimensions: number,
  similarityMin: number,
): { readonly cosine: number; readonly ids: readonly string[] } {
  let best = 0
  const winners: string[] = []
  const extra: string[] = []
  for (const description of descriptions) {
    const value = cosine(embedding, embed(description.text, dimensions))
    if (value > best) {
      best = value
      winners.length = 0
      winners.push(description.id)
    } else if (value === best && value > 0) {
      winners.push(description.id)
    }
    if (value >= similarityMin && value > 0) extra.push(description.id)
  }
  const ids: string[] = []
  for (const id of [...winners, ...extra]) if (!ids.includes(id)) ids.push(id)
  return { cosine: best, ids }
}

/**
 * Compute `relevance = cosine * credibility * novelty` and its components.
 * An empty description list yields cosine 0.
 * @param request - story, neighbors, and description texts.
 * @returns the stored score.
 */
export function computeScore(request: ScoreRequest): StoredScore {
  const matched = matchingDescriptions(
    request.embedding, request.descriptions, request.dimensions, request.similarityMin,
  )
  const credibility = storyCredibility(request.sources, request.credibilityOf)
  const novelty = storyNovelty(
    request.embedding, request.selfId, request.neighbors, request.now, request.noveltyWindowMs,
  )
  return {
    relevance: matched.cosine * credibility.value * novelty,
    cosine: matched.cosine,
    credibility: credibility.value,
    novelty,
    credibilitySource: credibility.source,
    matchedDescriptionIds: matched.ids,
    scoredAt: request.now,
  }
}
