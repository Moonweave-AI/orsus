/**
 * Citation verifier registered under `ctx.verifiers` as `'citation'`. Rejects any citation whose
 * claim is missing or retracted, whose excerpt is missing or absent from source text, or whose
 * excerpt contradicts or fails to support the citing sentence.
 * @module @moonweaveai/cantilune-experimental-deep-research/citation-verifier
 */

import { ClaimId, SourceId, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { Finding, Verdict, Verifier } from '@moonweaveai/cantilune-experimental-verify'
import { z } from 'zod'
import type { CitationJudgePort } from './ports.ts'
import type { CitationCheckSummary } from './types.ts'

/** Registered verifier kind name in `ctx.verifiers`. */
export const CITATION_VERIFIER_KIND = 'citation'

/** Zod schema for one citation entry checked by the `'citation'` verifier. */
export const citationEntrySchema = z.strictObject({
  /** Sentence that cites the claim. */
  sentence: z.string().min(1),
  /** Evidence ledger claim identifier referenced by the sentence. */
  claimId: z.string().min(1),
  /** Optional specific source id linked to `claimId`. */
  sourceId: z.string().min(1).optional(),
  /** Optional explicit excerpt; must match the stored excerpt of a source linked to `claimId` in `ctx.evidence`. */
  excerpt: z.string().min(1).optional(),
  /** Optional full source text; when present, the excerpt must appear verbatim inside it. */
  sourceText: z.string().min(1).optional(),
  /** Whether the citing sentence explicitly frames a contradiction rather than asserting uncontested support. */
  disclosesContradiction: z.boolean().optional(),
})

/** One validated citation entry. */
export type CitationEntry = z.infer<typeof citationEntrySchema>

/** Zod schema for the `'citation'` verifier artifact. */
export const citationArtifactSchema = z.strictObject({
  /** Citations to check against the evidence ledger and their excerpts. */
  citations: z.array(citationEntrySchema).min(1),
  /** Optional override for the lexical support threshold in `(0, 1]`. */
  supportThreshold: z.number().min(0.01).max(1).optional(),
  /** Optional override for the minimum keyword length. */
  minKeywordLength: z.number().int().min(1).optional(),
})

/** Validated artifact passed to `ctx.verifiers.verify('citation', artifact, options)`. */
export type CitationArtifact = z.infer<typeof citationArtifactSchema>

/** Options for deterministic excerpt-to-sentence support checking. */
export interface CitationSupportOptions {
  /** Minimum content-word support score in `(0, 1]`. */
  readonly supportThreshold: number
  /** Minimum character length of content tokens. */
  readonly minKeywordLength: number
}

/** Result of evaluating whether one source excerpt supports one citing sentence. */
export interface ExcerptSupportEvaluation {
  /** Whether the excerpt supports the sentence. */
  readonly supported: boolean
  /** Support score in `[0, 1]`. */
  readonly score: number
  /** Finding code when unsupported. */
  readonly code?:
    | 'EXCERPT_EMPTY'
    | 'EXCERPT_CONTRADICTS_SENTENCE'
    | 'NUMBER_MISMATCH'
    | 'EXCERPT_DOES_NOT_SUPPORT_SENTENCE'
    | undefined
  /** Human-readable diagnostic when unsupported. */
  readonly reason?: string | undefined
}

const STOPWORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'these', 'those', 'are', 'was', 'were',
  'been', 'being', 'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should',
  'may', 'might', 'can', 'into', 'onto', 'over', 'under', 'about', 'above', 'below', 'between',
  'through', 'during', 'before', 'after', 'while', 'where', 'when', 'which', 'what', 'whose',
  'than', 'then', 'also', 'such', 'more', 'most', 'very', 'only', 'some', 'many', 'each',
  'both', 'their', 'there', 'they', 'them', 'its', 'our', 'your', 'his', 'her', 'she', 'him',
  'who', 'whom', 'how', 'why', 'all', 'any', 'but', 'per', 'via', 'using', 'used', 'based',
  'according', 'report', 'reports', 'reported', 'study', 'studies', 'paper', 'source', 'sources',
  'shows', 'showed', 'shown', 'found', 'finds', 'indicate', 'indicates', 'indicated', 'suggest',
  'suggests', 'claim', 'claims', 'state', 'states', 'stated', 'noted', 'notes', 'evidence',
  'conflicting', 'conflict', 'conflicts', 'contradict', 'contradicts', 'contradicted', 'disagree',
  'disagrees', 'disagreement', 'however', 'whereas', 'although', 'contrast', 'contested',
])

const NEGATION_WORDS = [
  'no', 'not', 'never', 'none', 'neither', 'nor', 'cannot', "can't", "won't",
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't",
  "hasn't", "haven't", "hadn't", "wouldn't", "couldn't", "shouldn't",
  'without', 'lack', 'lacks', 'lacking', 'failed', 'fails', 'refute', 'refutes', 'refuted',
  'false', 'incorrect', 'unsupported', 'absent', 'disprove', 'disproves', 'disproved',
  'contrary', 'unlike',
]
const NEGATION_PATTERN = new RegExp(`\\b(?:${NEGATION_WORDS.join('|')})\\b`, 'i')

const ANTONYM_PAIRS: readonly (readonly [string, string])[] = [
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
  ['include', 'exclude'],
  ['included', 'excluded'],
  ['present', 'absent'],
  ['true', 'false'],
  ['pass', 'fail'],
  ['passed', 'failed'],
  ['passes', 'fails'],
  ['outperform', 'underperform'],
  ['outperforms', 'underperforms'],
  ['outperformed', 'underperformed'],
  ['gain', 'loss'],
  ['rise', 'fall'],
  ['rose', 'fell'],
]

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Strip inline citation brackets such as `[claim-abc123]` or `[1]` before comparing prose. */
function stripCitationMarkers(text: string): string {
  return text
    .replace(/\[(?:claim|source)-[0-9a-f]+\]/gi, ' ')
    .replace(/\[\d+(?:\s*,\s*\d+)*\]/g, ' ')
    .replace(/\b(?:claim|source)-[0-9a-f]{8,}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3)
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2)
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2)
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1)
  return token
}

function tokenizeContent(text: string, minKeywordLength: number): string[] {
  const cleaned = stripCitationMarkers(text).toLowerCase()
  const raw = cleaned.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []
  const tokens: string[] = []
  for (const part of raw) {
    if (part.length < minKeywordLength) continue
    if (/^\d+$/.test(part)) continue
    if (STOPWORDS.has(part)) continue
    tokens.push(stemToken(part))
  }
  return tokens
}

function rawWordSet(text: string): Set<string> {
  const cleaned = stripCitationMarkers(text).toLowerCase()
  return new Set(cleaned.match(/[a-z]+/g) ?? [])
}

function normalizeNumberToken(raw: string): string {
  const withoutCommas = raw.replace(/,/g, '')
  const hasPercent = withoutCommas.endsWith('%')
  const numericText = hasPercent ? withoutCommas.slice(0, -1) : withoutCommas
  const parsed = Number(numericText)
  if (!Number.isFinite(parsed)) return withoutCommas
  return hasPercent ? `${parsed}%` : String(parsed)
}

function extractNumbers(text: string): string[] {
  const cleaned = stripCitationMarkers(text)
  const matches = cleaned.match(/(?<![a-z0-9_.]|\d\.)\d+(?:,\d{3})*(?:\.\d+)?%?(?![a-z0-9_%]|\.\d)/gi) ?? []
  return matches.map(normalizeNumberToken)
}

function isWordOrDigit(char: string | undefined): boolean {
  return char !== undefined && /[a-z0-9_]/i.test(char)
}

function containsBoundedPhrase(haystack: string, needle: string): boolean {
  const lowerHaystack = haystack.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  if (lowerNeedle.length === 0) return false
  const startsWord = isWordOrDigit(lowerNeedle[0])
  const endsWord = isWordOrDigit(lowerNeedle[lowerNeedle.length - 1])
  let offset = 0
  while (offset <= lowerHaystack.length - lowerNeedle.length) {
    const index = lowerHaystack.indexOf(lowerNeedle, offset)
    if (index === -1) return false
    const leftOk = !startsWord || !isWordOrDigit(lowerHaystack[index - 1])
    const rightOk = !endsWord || !isWordOrDigit(lowerHaystack[index + lowerNeedle.length])
    if (leftOk && rightOk) return true
    offset = index + 1
  }
  return false
}

function hasAntonymConflict(sentence: string, excerpt: string): readonly [string, string] | undefined {
  const sentenceWords = rawWordSet(sentence)
  const excerptWords = rawWordSet(excerpt)
  for (const [left, right] of ANTONYM_PAIRS) {
    if (sentenceWords.has(left) && excerptWords.has(right) && !excerptWords.has(left)) {
      return [left, right]
    }
    if (sentenceWords.has(right) && excerptWords.has(left) && !excerptWords.has(right)) {
      return [right, left]
    }
  }
  return undefined
}

/**
 * Deterministically evaluate whether a source excerpt supports a citing sentence.
 * Checks verbatim non-emptiness, negation and antonym polarity consistency, quantitative
 * number fidelity, and stemmed content-word overlap against `options.supportThreshold`.
 * @param sentence - the citing sentence in a report.
 * @param excerpt - the verbatim source excerpt linked to the citation.
 * @param options - threshold and minimum keyword length from validated settings.
 * @returns support verdict, normalized score, and diagnostic code/reason when unsupported.
 */
export function checkExcerptSupportsSentence(
  sentence: string,
  excerpt: string,
  options: CitationSupportOptions,
): ExcerptSupportEvaluation {
  const cleanSentence = stripCitationMarkers(sentence)
  const cleanExcerpt = collapseWhitespace(excerpt)
  if (cleanSentence.length === 0 || cleanExcerpt.length === 0) {
    return {
      supported: false,
      score: 0,
      code: 'EXCERPT_EMPTY',
      reason: 'the citing sentence or source excerpt is empty',
    }
  }

  // 1. Numeric fidelity: every quantitative figure asserted in the sentence must appear with exact boundaries in the excerpt.
  const sentenceNumbers = extractNumbers(cleanSentence)
  if (sentenceNumbers.length > 0) {
    const excerptNumbers = new Set(extractNumbers(cleanExcerpt))
    const missing = sentenceNumbers.filter(num => !excerptNumbers.has(num))
    if (missing.length > 0) {
      return {
        supported: false,
        score: 0,
        code: 'NUMBER_MISMATCH',
        reason: `citing sentence states numbers not present in the source excerpt (${missing.join(', ')})`,
      }
    }
  }

  // 2. Polarity / negation flip detection (must run before any substring match so stripped negation is rejected).
  const sentenceNegated = NEGATION_PATTERN.test(cleanSentence)
  const excerptNegated = NEGATION_PATTERN.test(cleanExcerpt)
  if (sentenceNegated !== excerptNegated) {
    return {
      supported: false,
      score: 0,
      code: 'EXCERPT_CONTRADICTS_SENTENCE',
      reason: 'polarity mismatch: the excerpt negates or reverses the citing sentence',
    }
  }

  const antonymConflict = hasAntonymConflict(cleanSentence, cleanExcerpt)
  if (antonymConflict !== undefined) {
    return {
      supported: false,
      score: 0,
      code: 'EXCERPT_CONTRADICTS_SENTENCE',
      reason: `directional conflict: sentence uses "${antonymConflict[0]}" while excerpt uses "${antonymConflict[1]}"`,
    }
  }

  // 3. Exact bounded substring match after numeric fidelity and polarity checks pass.
  if (containsBoundedPhrase(cleanExcerpt, cleanSentence)) {
    return { supported: true, score: 1 }
  }

  // 4. Content-word overlap coverage.
  const sentenceTokens = [...new Set(tokenizeContent(cleanSentence, options.minKeywordLength))]
  const excerptTokenSet = new Set(tokenizeContent(cleanExcerpt, options.minKeywordLength))
  if (sentenceTokens.length === 0) {
    return { supported: true, score: 1 }
  }
  let matched = 0
  for (const token of sentenceTokens) {
    if (excerptTokenSet.has(token)) matched += 1
  }
  const score = matched / sentenceTokens.length
  if (score < options.supportThreshold) {
    return {
      supported: false,
      score,
      code: 'EXCERPT_DOES_NOT_SUPPORT_SENTENCE',
      reason: `excerpt support score ${score.toFixed(2)} is below threshold ${options.supportThreshold.toFixed(2)}`,
    }
  }
  return { supported: true, score }
}

/** Configuration options for {@link createCitationVerifier} and {@link verifyCitationsDirect}. */
export interface CitationVerifierOptions {
  /** Default minimum deterministic support score in `(0, 1]`. */
  readonly supportThreshold: number
  /** Default minimum keyword length for token matching. */
  readonly minKeywordLength: number
  /** Optional semantic judge run after deterministic checks pass. */
  readonly judge?: CitationJudgePort | undefined
}

async function evaluateCitationArtifact(
  evidence: EvidenceService,
  artifact: CitationArtifact,
  options: CitationVerifierOptions,
  signal: AbortSignal,
): Promise<{ readonly verdict: Verdict; readonly rejectedCount: number }> {
  const supportOptions: CitationSupportOptions = {
    supportThreshold: artifact.supportThreshold ?? options.supportThreshold,
    minKeywordLength: artifact.minKeywordLength ?? options.minKeywordLength,
  }
  const findings: Finding[] = []
  let minScore = 1
  let rejectedCount = 0

  for (let index = 0; index < artifact.citations.length; index += 1) {
    signal.throwIfAborted()
    const entry = artifact.citations[index]
    if (entry === undefined) continue
    const location = `citation[${index}]`
    const claimId = ClaimId(entry.claimId)
    const claim = evidence.getClaim(claimId)
    if (claim === undefined) {
      rejectedCount += 1
      findings.push({
        code: 'CLAIM_NOT_FOUND',
        message: `cited claim "${entry.claimId}" does not exist in the evidence ledger`,
        location,
      })
      continue
    }
    if (claim.status === 'retracted') {
      rejectedCount += 1
      findings.push({
        code: 'CLAIM_RETRACTED',
        message: `cited claim "${entry.claimId}" is retracted`,
        location,
      })
      continue
    }

    const links = evidence.linksOf(claimId)
    const suppliedExcerpt = entry.excerpt === undefined ? undefined : collapseWhitespace(entry.excerpt)
    let resolvedExcerpt: string | undefined

    if (entry.sourceId !== undefined) {
      const sourceId = SourceId(entry.sourceId)
      const linked = links.find(link => link.sourceId === sourceId)
      if (linked === undefined) {
        rejectedCount += 1
        findings.push({
          code: 'SOURCE_NOT_LINKED',
          message: `source "${entry.sourceId}" is not linked to claim "${entry.claimId}"`,
          location,
        })
        continue
      }
      const source = evidence.getSource(sourceId)
      if (source === undefined) {
        rejectedCount += 1
        findings.push({
          code: 'SOURCE_NOT_FOUND',
          message: `cited source "${entry.sourceId}" does not exist in the evidence ledger`,
          location,
        })
        continue
      }
      const storedExcerpt = source.excerpt === undefined ? '' : collapseWhitespace(source.excerpt)
      if (storedExcerpt.length === 0) {
        rejectedCount += 1
        findings.push({
          code: 'EXCERPT_MISSING',
          message: `cited source "${entry.sourceId}" for claim "${entry.claimId}" has no stored source excerpt`,
          location,
        })
        continue
      }
      if (suppliedExcerpt !== undefined && suppliedExcerpt !== storedExcerpt) {
        rejectedCount += 1
        findings.push({
          code: 'EXCERPT_MISMATCH',
          message: `supplied excerpt does not match the stored excerpt of linked source "${entry.sourceId}"`,
          location,
        })
        continue
      }
      resolvedExcerpt = source.excerpt
    } else {
      if (links.length === 0) {
        rejectedCount += 1
        findings.push({
          code: 'SOURCE_NOT_LINKED',
          message: `claim "${entry.claimId}" has no linked sources in the evidence ledger`,
          location,
        })
        continue
      }
      const candidateExcerpts: string[] = []
      for (const link of links) {
        const source = evidence.getSource(link.sourceId)
        if (source?.excerpt !== undefined && source.excerpt.trim().length > 0) {
          candidateExcerpts.push(source.excerpt)
        }
      }
      if (candidateExcerpts.length === 0) {
        rejectedCount += 1
        findings.push({
          code: 'EXCERPT_MISSING',
          message: `citation for claim "${entry.claimId}" has no stored source excerpt`,
          location,
        })
        continue
      }
      if (suppliedExcerpt !== undefined) {
        const matched = candidateExcerpts.find(stored => collapseWhitespace(stored) === suppliedExcerpt)
        if (matched === undefined) {
          rejectedCount += 1
          findings.push({
            code: 'EXCERPT_MISMATCH',
            message: `supplied excerpt does not match any stored source linked to claim "${entry.claimId}"`,
            location,
          })
          continue
        }
        resolvedExcerpt = matched
      } else {
        // Choose the linked excerpt with highest deterministic support for this sentence.
        let bestExcerpt = candidateExcerpts[0]
        let bestSupportedScore = -1
        let bestFallbackScore = -1
        for (const candidate of candidateExcerpts) {
          const check = checkExcerptSupportsSentence(entry.sentence, candidate, supportOptions)
          if (check.supported && check.score > bestSupportedScore) {
            bestSupportedScore = check.score
            bestExcerpt = candidate
          } else if (bestSupportedScore < 0 && check.score > bestFallbackScore) {
            bestFallbackScore = check.score
            bestExcerpt = candidate
          }
        }
        resolvedExcerpt = bestExcerpt
      }
    }

    if (resolvedExcerpt === undefined || resolvedExcerpt.trim().length === 0) {
      rejectedCount += 1
      findings.push({
        code: 'EXCERPT_MISSING',
        message: `citation for claim "${entry.claimId}" has no source excerpt`,
        location,
      })
      continue
    }

    if (entry.sourceText !== undefined) {
      if (!collapseWhitespace(entry.sourceText).includes(collapseWhitespace(resolvedExcerpt))) {
        rejectedCount += 1
        findings.push({
          code: 'EXCERPT_NOT_IN_SOURCE',
          message: 'the quoted excerpt does not appear verbatim in the source text',
          location,
        })
        continue
      }
    }

    // Sentences explicitly disclosing a contradiction must match at least one linked excerpt on topic/entities,
    // while allowing polarity terms such as "disagree" or "contradict" in the framing.
    if (entry.disclosesContradiction === true) {
      const sentenceTokens = [...new Set(tokenizeContent(entry.sentence, supportOptions.minKeywordLength))]
      const excerptTokens = new Set(tokenizeContent(resolvedExcerpt, supportOptions.minKeywordLength))
      const matched = sentenceTokens.filter(token => excerptTokens.has(token)).length
      const overlap = sentenceTokens.length === 0 ? 1 : matched / sentenceTokens.length
      if (overlap < supportOptions.supportThreshold) {
        rejectedCount += 1
        findings.push({
          code: 'EXCERPT_DOES_NOT_SUPPORT_SENTENCE',
          message: `contradiction disclosure overlap ${overlap.toFixed(2)} is below threshold ${supportOptions.supportThreshold.toFixed(2)}`,
          location,
        })
        continue
      }
      minScore = Math.min(minScore, overlap)
      continue
    }

    const deterministic = checkExcerptSupportsSentence(entry.sentence, resolvedExcerpt, supportOptions)
    if (!deterministic.supported) {
      rejectedCount += 1
      findings.push({
        code: deterministic.code ?? 'EXCERPT_DOES_NOT_SUPPORT_SENTENCE',
        message: deterministic.reason ?? 'the source excerpt does not support the citing sentence',
        location,
      })
      continue
    }
    minScore = Math.min(minScore, deterministic.score)

    if (options.judge !== undefined) {
      const judged = await options.judge.judgeSupport({ sentence: entry.sentence, excerpt: resolvedExcerpt }, signal)
      if (!judged.supported) {
        rejectedCount += 1
        findings.push({
          code: 'CITATION_JUDGE_REJECTED',
          message: judged.reason ?? 'the citation judge determined that the excerpt does not support the sentence',
          location,
        })
        continue
      }
      minScore = Math.min(minScore, judged.confidence)
    }
  }

  const subjectContent = JSON.stringify(artifact.citations.map(item => ({
    claimId: item.claimId,
    sourceId: item.sourceId,
    sentence: item.sentence,
  })))
  const verdict: Verdict = findings.length === 0
    ? {
      status: 'supported',
      confidence: Number(minScore.toFixed(4)),
      findings: [],
      subject: { label: 'deep-research/citations', content: subjectContent },
    }
    : {
      status: 'contradicted',
      confidence: 1,
      findings,
      subject: { label: 'deep-research/citations', content: subjectContent },
    }
  return { verdict, rejectedCount }
}

/**
 * Create a {@link Verifier} suitable for `ctx.verifiers.register('citation', ...)`.
 * @param options - validated support threshold, keyword length, and optional semantic judge.
 * @returns verifier checking that every citation's excerpt supports its citing sentence.
 */
export function createCitationVerifier(options: CitationVerifierOptions): Verifier<CitationArtifact> {
  return {
    schema: citationArtifactSchema,
    run: async (artifact, runtime) => {
      const { verdict } = await evaluateCitationArtifact(runtime.evidence, artifact, options, runtime.signal)
      return verdict
    },
  }
}

/**
 * Run citation verification directly against `ctx.evidence` without requiring `ctx.verifiers`.
 * @param evidence - evidence ledger holding claims and sources.
 * @param artifact - citations to verify.
 * @param options - validated thresholds and optional judge.
 * @param signal - aborts verification.
 * @returns citation verification summary.
 */
export async function verifyCitationsDirect(
  evidence: EvidenceService,
  artifact: CitationArtifact,
  options: CitationVerifierOptions,
  signal: AbortSignal,
): Promise<CitationCheckSummary> {
  const { verdict, rejectedCount } = await evaluateCitationArtifact(evidence, artifact, options, signal)
  return {
    status: verdict.status,
    confidence: verdict.confidence,
    totalChecked: artifact.citations.length,
    rejectedCount,
    findings: verdict.findings,
  }
}
