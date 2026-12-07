/**
 * Default deterministic sub-question planner, breadth-first query expander, locator normalizer,
 * and canonical source-independence origin derivation.
 * @module @moonweaveai/cantilune-experimental-deep-research/planner
 */

import type { SourceKind } from '@moonweaveai/cantilune-experimental-evidence'
import { unwrapArchiveUrl } from './cutoff.ts'
import { SourceOriginKey } from './ids.ts'
import type { QueryPlannerPort } from './ports.ts'

const TRACKING_PARAMS: ReadonlySet<string> = new Set([
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'utm_campaign',
  'utm_content',
  'utm_id',
  'utm_medium',
  'utm_source',
  'utm_term',
])

const CLAUSE_SEPARATORS = [
  ';\\s*',
  '\\?\\s+',
  '\\band\\s+how\\b',
  '\\band\\s+what\\b',
  '\\band\\s+why\\b',
  '\\bversus\\b',
  '\\bvs\\.?\\b',
  '\\bcompared\\s+to\\b',
  '\\bcompared\\s+with\\b',
]
const CLAUSE_SPLIT_PATTERN = new RegExp(`\\s*(?:${CLAUSE_SEPARATORS.join('|')})\\s*`, 'i')

/**
 * Normalize a source locator for cross-backend deduplication.
 * Strips URL fragments and common tracking parameters, lowercases DOIs, and strips arXiv version suffixes.
 * @param kind - evidence source kind.
 * @param locator - raw locator string.
 * @returns canonical normalized locator string.
 */
export function normalizeLocator(kind: SourceKind, locator: string): string {
  const trimmed = locator.trim()
  if (kind === 'url') {
    try {
      const parsed = new URL(trimmed)
      parsed.hash = ''
      parsed.hostname = parsed.hostname.toLowerCase()
      const kept: [string, string][] = []
      for (const [key, value] of parsed.searchParams.entries()) {
        if (!TRACKING_PARAMS.has(key.toLowerCase())) kept.push([key, value])
      }
      kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
      parsed.search = ''
      for (const [key, value] of kept) parsed.searchParams.append(key, value)
      let pathname = parsed.pathname
      if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1)
      parsed.pathname = pathname
      return parsed.toString()
    } catch (error) {
      // Malformed URL falls back to trimmed literal; `evidence.addSource` validates URL syntax at record time.
      void error
      return trimmed
    }
  }
  if (kind === 'doi') {
    return trimmed.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase()
  }
  if (kind === 'arxiv') {
    return trimmed.replace(/^arxiv:/i, '').replace(/v\d+$/i, '')
  }
  return trimmed
}

/**
 * Derive the canonical independence key of a source so multiple URLs on the same host
 * or duplicate versions of the same paper count as one independent origin.
 * @param kind - evidence source kind.
 * @param locator - canonical or raw locator.
 * @returns branded {@link SourceOriginKey}.
 */
export function deriveOriginKey(kind: SourceKind, locator: string): SourceOriginKey {
  const normalized = normalizeLocator(kind, locator)
  if (kind === 'url') {
    const originUrl = unwrapArchiveUrl(normalized) ?? normalized
    try {
      const parsed = new URL(originUrl)
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
      const parts = host.split('.')
      if (parts.length >= 2) {
        const tail = parts.slice(-2).join('.')
        // Preserve common two-label public suffixes such as `.co.uk` or `.org.uk`.
        const twoLabelSuffixes = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'edu.au', 'co.jp', 'ne.jp', 'or.jp', 'com.cn'])
        if (twoLabelSuffixes.has(tail) && parts.length >= 3) {
          return SourceOriginKey(`url:${parts.slice(-3).join('.')}`)
        }
        return SourceOriginKey(`url:${tail}`)
      }
      return SourceOriginKey(`url:${host}`)
    } catch (error) {
      void error
      return SourceOriginKey(`url:${normalized.toLowerCase()}`)
    }
  }
  if (kind === 'doi') {
    const registrant = normalized.split('/')[0] ?? normalized
    return SourceOriginKey(`doi:${registrant}`)
  }
  if (kind === 'arxiv') {
    return SourceOriginKey(`arxiv:${normalized}`)
  }
  if (kind === 'file') {
    return SourceOriginKey(`file:${normalized}`)
  }
  return SourceOriginKey(`${kind}:${normalized.toLowerCase()}`)
}

/**
 * Normalize a sub-question string for case- and punctuation-insensitive deduplication.
 * @param text - raw sub-question string.
 * @returns canonical lowercase space-collapsed key.
 */
export function normalizeSubQuestionKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function cleanClause(text: string): string {
  return text.replace(/^[?\s,;:.-]+|[?\s,;:.-]+$/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * Extract salient multi-word entity phrases (capitalized phrases or technical terms) from candidate
 * titles and snippets for depth > 0 breadth-first follow-up queries.
 */
function extractFollowUpTopics(query: string, texts: readonly string[]): string[] {
  const queryLower = query.toLowerCase()
  const counts = new Map<string, number>()
  for (const text of texts) {
    // Match multi-word proper nouns or hyphenated technical identifiers.
    const matches = text.match(/\b(?:[A-Z][a-zA-Z0-9-]{2,}(?:\s+[A-Z][a-zA-Z0-9-]{2,}){0,2}|[A-Z]{2,}[0-9-]*)\b/g) ?? []
    for (const raw of matches) {
      const phrase = raw.trim()
      const lower = phrase.toLowerCase()
      if (phrase.length < 3 || queryLower.includes(lower)) continue
      if (lower === 'the' || lower === 'this' || lower === 'that' || lower === 'however' || lower === 'according') continue
      counts.set(phrase, (counts.get(phrase) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] === a[1] ? a[0].localeCompare(b[0]) : b[1] - a[1]))
    .map(([phrase]) => phrase)
}

/**
 * Create the default deterministic {@link QueryPlannerPort}.
 * Splits compound queries into focused depth-0 sub-questions and expands depth > 0 follow-up
 * questions from salient entities discovered in earlier search hits.
 * @returns deterministic query planner.
 */
export function createDefaultQueryPlanner(): QueryPlannerPort {
  return {
    plan(input, signal) {
      signal.throwIfAborted()
      const root = input.query.trim()
      const clauses = root
        .split(CLAUSE_SPLIT_PATTERN)
        .map(cleanClause)
        .filter(clause => clause.length >= 4)

      const planned: string[] = []
      const seen = new Set<string>()
      const add = (text: string): void => {
        if (planned.length >= input.maxSubQuestions) return
        const trimmed = text.trim()
        const key = normalizeSubQuestionKey(trimmed)
        if (key.length === 0 || seen.has(key)) return
        seen.add(key)
        planned.push(trimmed)
      }

      // Always keep the full root question first so single-hop queries search directly.
      add(root)
      if (clauses.length > 1) {
        for (const clause of clauses) {
          add(clause)
        }
      }
      return Promise.resolve(planned)
    },

    expand(input, signal) {
      signal.throwIfAborted()
      if (input.remainingBudget <= 0 || input.candidates.length === 0) {
        return Promise.resolve([])
      }
      const corpus = input.candidates.flatMap(candidate => [
        ...candidate.title === undefined ? [] : [candidate.title],
        ...candidate.snippet === undefined ? [] : [candidate.snippet],
      ])
      const topics = extractFollowUpTopics(input.query, corpus)
      const followUps: string[] = []
      for (const topic of topics) {
        if (followUps.length >= input.remainingBudget) break
        const candidateQuery = `${input.parent.text.replace(/\?+$/, '')} ${topic}`
        const key = normalizeSubQuestionKey(candidateQuery)
        if (!input.existing.has(key)) {
          followUps.push(candidateQuery)
        }
      }
      return Promise.resolve(followUps)
    },
  }
}
