/** Event clustering for feed items: embedding similarity inside a time window plus shared entities or links. */

import { canonicalizeSubject } from '../cloud-event.ts'

/** One feed item offered to a resident's duty source. All fields come from an outside publisher. */
export interface DutyFeedItem {
  /** Publisher-assigned id, unique within one subscription. */
  readonly id: string
  /** Canonical item URL. */
  readonly url: string
  /** Headline. */
  readonly title: string
  /** Short summary or excerpt. */
  readonly summary?: string | undefined
  /** Publication time in Unix epoch milliseconds. */
  readonly publishedAt: number
  /** Outlet display name. */
  readonly outlet?: string | undefined
  /** Entities the reader already extracted; omitted entities come from {@link extractEntities}. */
  readonly entities?: readonly string[] | undefined
}

/** Embedding and signals of one item inside a cluster. */
export interface ClusterMember {
  /** Subscription the item came from, as a stable key. */
  readonly subscription: string
  /** The item. */
  readonly item: DutyFeedItem
  /** Embedding vector of the item text. */
  readonly vector: readonly number[]
  /** Lowercase entities of the item. */
  readonly entities: ReadonlySet<string>
  /** Canonical links of the item: its own URL and links in its summary. */
  readonly links: ReadonlySet<string>
}

/** Similarity rules of one clusterer. */
export interface ClusterRules {
  /** Smallest cosine similarity, in (0, 1], between an item and a cluster member. */
  readonly similarity: number
  /** Largest publication-time distance in milliseconds between an item and a cluster member. */
  readonly windowMs: number
  /** Smallest count of shared entities plus shared links. */
  readonly minSharedSignals: number
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/giu
const ENTITY = /\p{Lu}[\p{L}\p{N}]{2,}/gu

/**
 * Extract proper-noun-like entities from text: Latin-script words that start with an uppercase letter and have
 * at least three characters. Scripts without letter case yield none; inject entities for them.
 * @param text - headline and summary text.
 * @returns distinct lowercase entities in order of first appearance.
 */
export function extractEntities(text: string): readonly string[] {
  const found = new Set<string>()
  for (const match of text.normalize('NFKC').matchAll(ENTITY)) found.add(match[0].toLowerCase())
  return [...found]
}

/**
 * Collect the canonical links of an item.
 * @param item - feed item.
 * @returns the canonical item URL and the canonical URLs written in the summary.
 */
export function extractLinks(item: DutyFeedItem): ReadonlySet<string> {
  const links = new Set<string>([canonicalizeSubject(item.url)])
  for (const match of (item.summary ?? '').matchAll(URL_IN_TEXT)) links.add(canonicalizeSubject(match[0].replace(/[.,;:!?]+$/u, '')))
  return links
}

/**
 * Cosine similarity of two vectors.
 * @param a - first vector.
 * @param b - second vector of the same length.
 * @returns a value in [-1, 1]; 0 when either vector has no magnitude.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0
  let normA = 0
  let normB = 0
  for (const [index, x] of a.entries()) {
    const y = b[index] ?? 0
    dot += x * y
    normA += x * x
    normB += y * y
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB)
}

function sharedCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const value of a) if (b.has(value)) count += 1
  return count
}

/**
 * Decide whether an item belongs with one existing member.
 * @param candidate - the new item.
 * @param member - an item already in a cluster.
 * @param rules - similarity rules.
 * @returns the cosine similarity when every rule holds; `undefined` otherwise.
 */
export function matchMember(candidate: ClusterMember, member: ClusterMember, rules: ClusterRules): number | undefined {
  if (Math.abs(candidate.item.publishedAt - member.item.publishedAt) > rules.windowMs) return undefined
  const similarity = cosineSimilarity(candidate.vector, member.vector)
  if (similarity < rules.similarity) return undefined
  const shared = sharedCount(candidate.entities, member.entities) + sharedCount(candidate.links, member.links)
  return shared >= rules.minSharedSignals ? similarity : undefined
}

/**
 * Find the cluster that best fits a new item.
 * @param candidate - the new item.
 * @param clusters - member lists of the open clusters of one resident, by cluster id.
 * @param rules - similarity rules.
 * @returns the id of the cluster holding the most similar matching member; `undefined` when none matches.
 */
export function bestCluster(
  candidate: ClusterMember,
  clusters: ReadonlyMap<string, readonly ClusterMember[]>,
  rules: ClusterRules,
): string | undefined {
  let best: { id: string; similarity: number } | undefined
  for (const [id, members] of clusters) {
    for (const member of members) {
      const similarity = matchMember(candidate, member, rules)
      if (similarity !== undefined && (best === undefined || similarity > best.similarity)) best = { id, similarity }
    }
  }
  return best?.id
}
