/**
 * Relevance scoring of candidate papers against campaigns and interests, and the one-paragraph takeaway.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/score
 */

import type { Candidate } from './types.ts'

/** One thing a paper can match: a campaign or an interest. */
export interface ScoringTerm {
  /** Name shown in `matches`, such as `campaign:Sparse attention` or `interest:interest.rl`. */
  readonly label: string
  /** Words that describe it. */
  readonly words: ReadonlySet<string>
  /** Weight in `(0, 1]` of a full match. */
  readonly weight: number
}

/** Score and the reasons for it. */
export interface Scored {
  /** Relevance in `[0, 1]`, rounded to four decimals. */
  readonly score: number
  /** One entry per matched term: its label and the matched words. */
  readonly matches: readonly string[]
}

const STOP_WORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'has', 'have', 'not', 'but', 'its', 'our',
  'can', 'via', 'into', 'than', 'then', 'their', 'which', 'using', 'based', 'new',
])

/**
 * Split text into comparable words: lowercase letters and digits, at least three characters, without common function words.
 * @param value - free text.
 * @returns the distinct words.
 */
export function words(value: string): ReadonlySet<string> {
  const found = value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !STOP_WORDS.has(word))
  return new Set(found)
}

/**
 * Score one paper. A term contributes its weight times the share of its words that appear in the title or abstract;
 * contributions combine as `1 - product(1 - contribution)`, so more matching terms never lower the score.
 * @param candidate - the paper.
 * @param terms - campaigns and interests to match.
 * @returns the score and the matched terms.
 */
export function scoreCandidate(candidate: Candidate, terms: readonly ScoringTerm[]): Scored {
  const present = words(`${candidate.title} ${candidate.abstract ?? ''}`)
  let remaining = 1
  const matches: string[] = []
  for (const term of terms) {
    if (term.words.size === 0) continue
    const hit = [...term.words].filter(word => present.has(word))
    if (hit.length === 0) continue
    remaining *= 1 - term.weight * (hit.length / term.words.size)
    matches.push(`${term.label} (${hit.sort().join(', ')})`)
  }
  return { score: Math.round((1 - remaining) * 10_000) / 10_000, matches }
}

/**
 * Write the one-paragraph takeaway: the opening sentences of the abstract, then why the paper matters.
 * @param candidate - the paper.
 * @param matches - matched terms from {@link scoreCandidate}.
 * @param maxChars - longest takeaway.
 * @returns a single paragraph without line breaks, cut with an ellipsis at `maxChars`.
 */
export function takeawayOf(candidate: Candidate, matches: readonly string[], maxChars: number): string {
  const abstract = (candidate.abstract ?? '').replace(/\s+/gu, ' ').trim()
  const lead = abstract === '' ? candidate.title : abstract.split(/(?<=[.!?])\s+/u).slice(0, 2).join(' ')
  const why = matches.length === 0 ? '' : ` Why it matters: it matches ${matches.join('; ')}.`
  const paragraph = `${lead}${why}`
  return paragraph.length <= maxChars ? paragraph : `${paragraph.slice(0, maxChars - 1).trimEnd()}…`
}
