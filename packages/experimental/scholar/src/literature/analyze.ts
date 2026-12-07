/**
 * Deterministic analysis of extracted text into the literature database fields and located claims. The funnel
 * makes no model call; a host that wants model-written fields supplies its own {@link PaperAnalyzer}.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/analyze
 */

import type { Candidate, ClaimLocator, ExtractedPaper, LocatedClaim, PaperAnalysis, PaperAnalyzer } from './types.ts'

/** Bounds of the heuristic analyzer. */
export interface AnalyzerLimits {
  /** Longest field or claim, in characters. */
  readonly maxFieldChars: number
  /** Most claims. */
  readonly maxClaims: number
  /** Most equations. */
  readonly maxEquations: number
}

const IDEA = /\b(?:we (?:propose|introduce|present|develop|show)|this paper|our (?:method|approach|model|framework))\b/iu
const RESULT_SECTION = /result|experiment|evaluation|ablation|analysis/iu
const MEASURE = /\d+(?:\.\d+)?\s?(?:%|×|x\b|points?\b)|\b(?:accuracy|bleu|f1|score|improv|outperform|achiev|reduc)/iu
const LIMIT_SECTION = /limitation|discussion|conclusion/iu
const LIMIT_SENTENCE = /\b(?:limit(?:ation|ed)?s?|fails?|cannot|drawbacks?|future work)\b/iu
const DATASET = /\b([A-Z][A-Za-z0-9-]*(?:\s[A-Z][A-Za-z0-9-]*)*)\s(?:dataset|benchmark)s?\b/gu
const BASELINE = /\b(?:baselines? (?:such as|including)|compared (?:with|to)|outperforms?|than)\s+((?:[A-Z][\w-]*(?:,?\s(?:and\s)?)?)+)/gu
const CODE_URL = /https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|huggingface\.co)\/[\w.-]+\/[\w-]+(?:\.[\w-]+)*/u

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z0-9\\$(])/u).map(sentence => sentence.trim()).filter(sentence => sentence !== '')
}

/** A sentence that states a number or a measured outcome. */
function measured(text: string): boolean {
  return /\d/u.test(text) && MEASURE.test(text)
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function unique(values: readonly string[], max: number): string[] {
  return [...new Set(values.map(value => value.trim()).filter(value => value !== ''))].slice(0, max)
}

/**
 * Build the heuristic analyzer.
 * @param limits - field, claim, and equation bounds.
 * @returns an analyzer that applies sentence patterns to the abstract, result sections, captions, and limitation sections.
 */
export function createHeuristicAnalyzer(limits: AnalyzerLimits): PaperAnalyzer {
  return {
    analyze(paper: ExtractedPaper, candidate: Candidate): PaperAnalysis {
      const abstract = paper.abstract ?? candidate.abstract ?? ''
      const lead = sentencesOf(abstract)
      const problem = lead[0] ?? candidate.title
      const idea = lead.find(sentence => sentence !== problem && IDEA.test(sentence)) ?? lead[1] ?? problem
      const everything = [abstract, ...paper.sections.map(section => section.text), ...paper.floats.map(entry => entry.caption)].join(' ')
      const bodySentences = paper.sections.flatMap(section => sentencesOf(section.text).map(text => ({ section, text })))
      const resultSentences = bodySentences.filter(entry => RESULT_SECTION.test(entry.section.title) && measured(entry.text))
      const sectionLimits = bodySentences
        .filter(entry => LIMIT_SECTION.test(entry.section.title) && LIMIT_SENTENCE.test(entry.text))
        .map(entry => entry.text)
      const limitations = sectionLimits.length > 0
        ? sectionLimits
        : sentencesOf(everything).filter(sentence => /\blimitations?\b/iu.test(sentence))
      const claims: LocatedClaim[] = [
        ...lead.filter(measured).map(text => ({ text, locator: { section: 'Abstract' } satisfies ClaimLocator })),
        ...resultSentences.map(entry => ({
          text: entry.text, locator: { section: entry.section.title, page: entry.section.page } satisfies ClaimLocator,
        })),
        ...paper.floats.filter(entry => /\d/u.test(entry.caption)).map(entry => ({
          text: entry.caption, locator: { figure: entry.label, page: entry.page } satisfies ClaimLocator,
        })),
      ]
      const seen = new Set<string>()
      const located = claims.filter((claim) => {
        if (seen.has(claim.text)) return false
        seen.add(claim.text)
        return true
      }).slice(0, limits.maxClaims).map(claim => ({ text: clip(claim.text, limits.maxFieldChars), locator: claim.locator }))
      const datasets = [...everything.matchAll(DATASET)].flatMap(match => match.slice(1))
      const baselines = [...everything.matchAll(BASELINE)].flatMap(match => match.slice(1).flatMap(group => group.split(/,|\band\b/u)))
      return {
        problem: clip(problem, limits.maxFieldChars),
        coreIdea: clip(idea, limits.maxFieldChars),
        keyEquations: paper.equations.slice(0, limits.maxEquations).map(equation => clip(equation, limits.maxFieldChars)),
        datasets: unique(datasets, 8),
        baselines: unique(baselines, 8),
        headlineNumbers: unique([...lead, ...resultSentences.map(entry => entry.text)].filter(measured), 3)
          .map(sentence => clip(sentence, limits.maxFieldChars)),
        limitations: unique(limitations, 3).map(sentence => clip(sentence, limits.maxFieldChars)),
        codeUrl: CODE_URL.exec(everything)?.[0],
        figures: paper.floats.map(entry => clip(`${entry.label}: ${entry.caption}`, limits.maxFieldChars)),
        claims: located,
      }
    },
  }
}
