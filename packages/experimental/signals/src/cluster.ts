/**
 * Online story membership: at least two shared body tags and embedding cosine,
 * inside a fixed time span.
 * @module @moonweaveai/dsh-experimental-signals/cluster
 */

import { cosine } from './normalize.ts'

/** Tunables for one membership decision. */
export interface ClusterConfig {
  /** Inclusive maximum of `lastSeen - firstSeen` after the signal is added. */
  readonly windowMs: number
  /** Minimum overlap coefficient against the story anchor. */
  readonly entityOverlapMin: number
  /** Minimum cosine against the story centroid. */
  readonly embeddingSimilarityMin: number
}

/** Fields of a new signal that membership uses. */
export interface ClusterSignal {
  readonly publishedAt: number
  readonly entities: readonly string[]
  readonly embedding: readonly number[]
}

/** Fields of a stored story that membership uses. */
export interface ClusterStory {
  readonly id: string
  readonly firstSeen: number
  readonly lastSeen: number
  readonly anchorEntities: readonly string[]
  readonly embedding: readonly number[]
}

/**
 * Overlap coefficient `|A ∩ B| / min(|A|, |B|)`. Empty sets score 0.
 * @param left - one entity set.
 * @param right - the other entity set.
 * @returns a value in `[0, 1]`.
 */
export function entityOverlap(left: readonly string[], right: readonly string[]): number {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  if (leftSet.size === 0 || rightSet.size === 0) return 0
  let shared = 0
  for (const item of leftSet) if (rightSet.has(item)) shared += 1
  return shared / Math.min(leftSet.size, rightSet.size)
}

/**
 * Whether adding a signal keeps the story inside the window.
 * @param firstSeen - current earliest published time.
 * @param lastSeen - current latest published time.
 * @param publishedAt - the candidate signal.
 * @param windowMs - inclusive span limit.
 * @returns true when the combined span is within the window.
 */
export function spanFits(firstSeen: number, lastSeen: number, publishedAt: number, windowMs: number): boolean {
  const first = Math.min(firstSeen, publishedAt)
  const last = Math.max(lastSeen, publishedAt)
  return last - first <= windowMs
}

/**
 * Pick the story a signal joins, if any.
 * The winner has the highest anchor overlap, then the highest cosine, then the lowest id.
 * @param signal - the candidate.
 * @param stories - stories already stored.
 * @param config - window and similarity floors.
 * @returns the chosen story, or `undefined` when none qualifies.
 */
export function selectStory<T extends ClusterStory>(
  signal: ClusterSignal,
  stories: readonly T[],
  config: ClusterConfig,
): T | undefined {
  let best: T | undefined
  let bestOverlap = -1
  let bestCosine = -1
  for (const story of stories) {
    if (!spanFits(story.firstSeen, story.lastSeen, signal.publishedAt, config.windowMs)) continue
    const overlap = entityOverlap(signal.entities, story.anchorEntities)
    const similarity = cosine(signal.embedding, story.embedding)
    const overlaps = overlap >= config.entityOverlapMin
    const similar = similarity >= config.embeddingSimilarityMin
    const shared = new Set(signal.entities.filter(entity => story.anchorEntities.includes(entity))).size
    if (shared < 2 || !overlaps || !similar) continue
    if (best === undefined) {
      best = story
      bestOverlap = overlap
      bestCosine = similarity
      continue
    }
    const higherOverlap = overlap > bestOverlap
    const higherCosine = overlap === bestOverlap && similarity > bestCosine
    const lowerId = overlap === bestOverlap && similarity === bestCosine && story.id < best.id
    if (!higherOverlap && !higherCosine && !lowerId) continue
    best = story
    bestOverlap = overlap
    bestCosine = similarity
  }
  return best
}
