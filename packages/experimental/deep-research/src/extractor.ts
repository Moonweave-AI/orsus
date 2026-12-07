/**
 * Default deterministic claim extractor with exact verbatim excerpt enforcement, cross-source
 * claim clustering, and explicit contradiction detection.
 * @module @moonweaveai/cantilune-experimental-deep-research/extractor
 */

import type { ClaimExtractorPort } from './ports.ts'
import type { ExtractedClaimCandidate } from './types.ts'

const EXTRACTOR_STOPWORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'these', 'those', 'are', 'was', 'were',
  'been', 'being', 'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should',
  'may', 'might', 'can', 'into', 'onto', 'over', 'under', 'about', 'above', 'below', 'between',
  'through', 'during', 'before', 'after', 'while', 'where', 'when', 'which', 'what', 'whose',
  'than', 'then', 'also', 'such', 'more', 'most', 'very', 'only', 'some', 'many', 'each',
  'both', 'their', 'there', 'they', 'them', 'its', 'our', 'your', 'his', 'her', 'she', 'him',
  'who', 'whom', 'how', 'why', 'all', 'any', 'but', 'per', 'via', 'using', 'used', 'based',
  'not', 'never', 'none', 'without', 'no', 'neither', 'nor', 'cannot', 'failed', 'fails',
  'increase', 'increased', 'increases', 'decrease', 'decreased', 'decreases', 'higher', 'lower',
  'faster', 'slower', 'larger', 'smaller', 'greater', 'less', 'improved', 'degraded', 'true', 'false',
])

const POLARITY_NEGATION_WORDS = [
  'no', 'not', 'never', 'none', 'neither', 'nor', 'cannot', "can't", "won't",
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't",
  'without', 'lack', 'lacks', 'failed', 'fails', 'refute', 'refutes', 'refuted',
  'false', 'incorrect', 'unsupported', 'absent', 'disprove', 'disproves', 'disproved',
]
const POLARITY_NEGATION = new RegExp(`\\b(?:${POLARITY_NEGATION_WORDS.join('|')})\\b`, 'i')

const POLARITY_ANTONYMS: readonly (readonly [string, string])[] = [
  ['increase', 'decrease'],
  ['increased', 'decreased'],
  ['increases', 'decreases'],
  ['higher', 'lower'],
  ['faster', 'slower'],
  ['larger', 'smaller'],
  ['greater', 'less'],
  ['improved', 'degraded'],
  ['improves', 'degrades'],
  ['enable', 'disable'],
  ['enabled', 'disabled'],
  ['supported', 'unsupported'],
  ['accepted', 'rejected'],
  ['allow', 'forbid'],
  ['allowed', 'forbidden'],
  ['present', 'absent'],
  ['true', 'false'],
  ['pass', 'fail'],
  ['passed', 'failed'],
  ['passes', 'fails'],
  ['outperform', 'underperform'],
  ['outperforms', 'underperforms'],
  ['rise', 'fall'],
  ['rose', 'fell'],
]

function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3)
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2)
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2)
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1)
  return token
}

function topicTokens(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []
  const tokens: string[] = []
  for (const word of words) {
    if (word.length < 3 || EXTRACTOR_STOPWORDS.has(word)) continue
    tokens.push(stem(word))
  }
  return [...new Set(tokens)]
}

function rawWords(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z]+/g) ?? [])
}

function normalizeNumber(raw: string): string {
  const plain = raw.replace(/,/g, '')
  const percent = plain.endsWith('%')
  const numeric = Number(percent ? plain.slice(0, -1) : plain)
  if (!Number.isFinite(numeric)) return plain
  return percent ? `${numeric}%` : String(numeric)
}

function numbersOf(text: string): string[] {
  const matches = text.match(/(?<![a-z0-9_])\d+(?:,\d{3})*(?:\.\d+)?%?(?![a-z0-9_])/gi) ?? []
  return matches.map(normalizeNumber)
}

function antonymConflict(left: string, right: string): boolean {
  const leftWords = rawWords(left)
  const rightWords = rawWords(right)
  for (const [a, b] of POLARITY_ANTONYMS) {
    if (leftWords.has(a) && rightWords.has(b) && !rightWords.has(a)) return true
    if (leftWords.has(b) && rightWords.has(a) && !rightWords.has(b)) return true
  }
  return false
}

function topicOverlap(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0
  const rightSet = new Set(right)
  let shared = 0
  for (const token of left) {
    if (rightSet.has(token)) shared += 1
  }
  return shared / Math.min(left.length, right.length)
}

function compatibleNumbers(left: readonly string[], right: readonly string[]): boolean {
  if (left.length === 0 || right.length === 0) return true
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  const leftInRight = left.every(value => rightSet.has(value))
  const rightInLeft = right.every(value => leftSet.has(value))
  return leftInRight || rightInLeft
}

/**
 * Determine whether two claim statements contradict each other on the same subject.
 * Detects negation flips, directional antonym inversions, and conflicting quantitative figures
 * when both statements share substantial topic overlap.
 * @param leftText - first claim statement.
 * @param rightText - second claim statement.
 * @returns `true` when the two statements express conflicting facts about the same topic.
 */
export function detectClaimContradiction(leftText: string, rightText: string): boolean {
  const leftTokens = topicTokens(leftText)
  const rightTokens = topicTokens(rightText)
  if (topicOverlap(leftTokens, rightTokens) < 0.55) return false

  if (POLARITY_NEGATION.test(leftText) !== POLARITY_NEGATION.test(rightText)) return true
  if (antonymConflict(leftText, rightText)) return true

  const leftNums = numbersOf(leftText)
  const rightNums = numbersOf(rightText)
  if (leftNums.length > 0 && rightNums.length > 0 && !compatibleNumbers(leftNums, rightNums)) {
    return true
  }
  return false
}

/**
 * Determine whether two claim statements express the same non-conflicting proposition so
 * independent sources supporting the same finding merge onto one evidence claim.
 * @param leftText - first claim statement.
 * @param rightText - second claim statement.
 * @returns `true` when the two claims agree on topic, polarity, and asserted figures.
 */
export function areEquivalentClaims(leftText: string, rightText: string): boolean {
  if (leftText.trim().toLowerCase() === rightText.trim().toLowerCase()) return true
  if (detectClaimContradiction(leftText, rightText)) return false
  const leftTokens = topicTokens(leftText)
  const rightTokens = topicTokens(rightText)
  if (topicOverlap(leftTokens, rightTokens) < 0.65) return false
  const leftNums = numbersOf(leftText)
  const rightNums = numbersOf(rightText)
  if (leftNums.length > 0 && rightNums.length > 0 && !compatibleNumbers(leftNums, rightNums)) {
    return false
  }
  return true
}

/**
 * Split document text into candidate verbatim sentences while preserving exact substrings of `text`
 * and never splitting across decimal numbers (such as `33.9%`) or version identifiers.
 * @param text - full source document text.
 * @returns verbatim sentence segments in appearance order.
 */
export function splitVerbatimSentences(text: string): string[] {
  const segments: string[] = []
  for (const line of text.split(/\r?\n+/)) {
    const trimmedLine = line.trim()
    if (trimmedLine.length === 0) continue
    // Split only at sentence-ending punctuation followed by whitespace, never inside decimals like `33.9%`.
    const parts = trimmedLine.split(/(?<=[.!?])(?=\s+)/)
    for (const part of parts) {
      const clean = part.trim()
      if (clean.length >= 20) {
        segments.push(clean)
      }
    }
  }
  if (segments.length === 0 && text.trim().length > 0) {
    segments.push(text.trim())
  }
  return segments
}

/**
 * Verify that `excerpt` appears verbatim in `sourceText` after collapsing whitespace.
 * @param sourceText - full text of the read source.
 * @param excerpt - candidate excerpt.
 * @returns `true` iff `excerpt` is non-empty and contained in `sourceText`.
 */
export function excerptAppearsInSource(sourceText: string, excerpt: string): boolean {
  const cleanExcerpt = excerpt.replace(/\s+/g, ' ').trim()
  if (cleanExcerpt.length === 0) return false
  const cleanSource = sourceText.replace(/\s+/g, ' ').trim()
  return cleanSource.includes(cleanExcerpt)
}

function classifyKind(sentence: string): ExtractedClaimCandidate['kind'] {
  if (/(?:doi:|10\.\d{4,9}\/|arxiv:\d{4}\.\d{4,5})/i.test(sentence)) return 'citation'
  if (numbersOf(sentence).length > 0) return 'number'
  return 'fact'
}

/**
 * Create the default deterministic {@link ClaimExtractorPort}.
 * Scores verbatim sentences from the read source against query and sub-question keywords and
 * emits exact excerpts bounded by `maxExcerptChars`.
 * @returns deterministic claim extractor.
 */
export function createDefaultClaimExtractor(): ClaimExtractorPort {
  return {
    extract(input, signal) {
      signal.throwIfAborted()
      const sentences = splitVerbatimSentences(input.document.text)
      const queryKeywords = new Set([
        ...topicTokens(input.query),
        ...topicTokens(input.subQuestion.text),
      ])

      const scored = sentences.map((sentence, index) => {
        const sentenceTokens = topicTokens(sentence)
        let overlap = 0
        for (const token of sentenceTokens) {
          if (queryKeywords.has(token)) overlap += 1
        }
        const coverage = queryKeywords.size === 0 ? 0.5 : overlap / Math.max(1, Math.min(queryKeywords.size, 6))
        const hasNumber = numbersOf(sentence).length > 0 ? 0.15 : 0
        const score = Math.min(1, coverage + hasNumber)
        return { sentence, index, score, overlap }
      })

      const relevant = scored.filter(item => item.overlap > 0 || queryKeywords.size === 0)
      const pool = relevant.length > 0 ? relevant : scored.slice(0, 1)
      pool.sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score))

      const selected = pool.slice(0, input.maxClaims)
      const claims: ExtractedClaimCandidate[] = selected.map((item) => {
        const excerpt = item.sentence.length <= input.maxExcerptChars
          ? item.sentence
          : item.sentence.slice(0, input.maxExcerptChars).trimEnd()
        const keyTokens = topicTokens(excerpt).slice(0, 6).sort()
        return {
          text: excerpt,
          kind: classifyKind(excerpt),
          excerpt,
          relation: 'supports',
          confidence: Number(Math.max(0.5, Math.min(0.95, item.score)).toFixed(4)),
          ...keyTokens.length === 0 ? {} : { topicKey: keyTokens.join('|') },
          ...input.document.page === undefined ? {} : { page: input.document.page },
          ...input.document.section === undefined ? {} : { section: input.document.section },
          ...input.document.figure === undefined ? {} : { figure: input.document.figure },
        }
      })

      return Promise.resolve(claims)
    },
  }
}
