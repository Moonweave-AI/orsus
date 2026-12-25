/** The page's deep links: `#/review` and `#/review/<provider>/<repository>/<number>`, each part URL-encoded. */
import type { ReviewKey } from '@moonweaveai/orsus-experimental-code-review/types'

/** Address of the page without an open review. */
export const REVIEW_HASH = '#/review'

/**
 * Format the address of one review.
 * @param key - the review.
 * @returns the hash fragment.
 */
export function reviewHash(key: ReviewKey): string {
  return [REVIEW_HASH, ...[key.provider, key.repository, key.number].map(encodeURIComponent)].join('/')
}

/**
 * Read the review a hash names.
 * @param hash - `window.location.hash`.
 * @returns the key, or `undefined` when the hash names no single review.
 */
export function parseReviewHash(hash: string): ReviewKey | undefined {
  const parts = hash.split('?')[0]?.split('/') ?? []
  if (parts.length !== 5 || `${parts[0]}/${parts[1]}`.toLowerCase() !== REVIEW_HASH) return undefined
  try {
    const [provider, repository, number] = parts.slice(2).map(decodeURIComponent)
    if (!provider || !repository || !number) return undefined
    return { provider, repository, number }
  } catch (_error: unknown) {
    // URIError: a hand-typed address with a broken escape names no review.
    return undefined
  }
}

/**
 * Text identity of a review, for maps and comparisons.
 * @param key - the review.
 * @returns the joined parts.
 */
export function keyId(key: ReviewKey): string {
  return reviewHash(key)
}
