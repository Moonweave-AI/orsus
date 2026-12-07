/**
 * Deep research service (`ctx.deepResearch`): orchestrates sub-question planning, breadth-first
 * web and scholarly search, multi-channel source reading, evidence-backed claim extraction,
 * independent-source verification, explicit contradiction marking, citation verification,
 * and structured cited report generation.
 * @module @moonweaveai/cantilune-experimental-deep-research/service
 */

import { randomUUID } from 'node:crypto'
import {
  type ClaimId,
  type ClaimKind,
  type ClaimStatus,
  type EvidenceService,
  type LinkRelation,
  type SourceId,
  type SourceKind,
} from '@moonweaveai/cantilune-experimental-evidence'
import type { ScholarPaper } from '@moonweaveai/cantilune-experimental-scholar'
import type { VerifierService } from '@moonweaveai/cantilune-experimental-verify'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import {
  CITATION_VERIFIER_KIND,
  verifyCitationsDirect,
  type CitationArtifact,
  type CitationEntry,
} from './citation-verifier.ts'
import { evaluateCandidateCutoff, isValidCalendarDay, type CutoffViolation } from './cutoff.ts'
import { DeepResearchError } from './errors.ts'
import {
  areEquivalentClaims,
  createDefaultClaimExtractor,
  detectClaimContradiction,
  excerptAppearsInSource,
} from './extractor.ts'
import { ResearchRunId, SubQuestionId, type SourceOriginKey } from './ids.ts'
import {
  createDefaultQueryPlanner,
  deriveOriginKey,
  normalizeLocator,
  normalizeSubQuestionKey,
} from './planner.ts'
import {
  readCandidateSource,
  type ClaimExtractorPort,
  type DeepResearchPorts,
  type QueryPlannerPort,
} from './ports.ts'
import { evaluateCitedReport } from './rubric.ts'
import type { DeepResearchSettings } from './settings.ts'
import type {
  CandidateSource,
  CitationCheckSummary,
  CitationVerifyCallOptions,
  CitedReportRubricResult,
  CitedSentence,
  ContradictionRecord,
  DeepResearchReport,
  DeepResearchRequest,
  DeepResearchRunSpec,
  DeepResearchService,
  DeepResearchWorkflowArgs,
  DeepResearchWorkflowStartTemplate,
  DeepResearchWorkflowTemplate,
  ReadSourceDocument,
  ReportSection,
  ReportSourceSummary,
  SubQuestion,
  VerifiedClaimSummary,
} from './types.ts'
import { buildWorkflowStartRequest, createWorkflowTemplate } from './workflow-template.ts'

/** Same-process dependencies of {@link DeepResearchServiceImpl}. */
export interface DeepResearchServiceOptions {
  /** Evidence ledger recording every source, claim, link, and verification verdict. */
  readonly evidence: EvidenceService
  /** Resolved deployment settings. */
  readonly settings: DeepResearchSettings
  /** Search, reading, planning, extraction, and judging ports. */
  readonly ports: DeepResearchPorts
  /** Optional lazy lookup for `ctx.verifiers` so citation verification records through the registry when mounted. */
  readonly getVerifiers?: (() => VerifierService | undefined) | undefined
  /** Clock for timestamps and durations; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Run id minter; defaults to a random UUID prefixed with `research-`. */
  readonly newRunId?: (() => ResearchRunId) | undefined
}

interface ClaimBucket {
  claimId: ClaimId
  text: string
  kind: Exclude<ClaimKind, 'result'>
  confidence: number
  subQuestionIds: Set<SubQuestionId>
  supportingSourceIds: Set<SourceId>
  contradictingSourceIds: Set<SourceId>
  supportingOrigins: Set<SourceOriginKey>
  contradictingOrigins: Set<SourceOriginKey>
  excerpts: {
    readonly sourceId: SourceId
    readonly locator: string
    readonly relation: LinkRelation
    readonly excerpt: string
  }[]
  excerptKeys: Set<string>
}

function defaultRunId(): ResearchRunId {
  return ResearchRunId(`research-${randomUUID()}`)
}

/**
 * Resolve explicit per-run limits from deployment settings and optional request overrides.
 * Rejects invalid request fields and overrides exceeding deployment ceilings.
 * @param request - caller research request.
 * @param settings - deployment settings.
 * @returns resolved per-run spec.
 * @throws DeepResearchError `DEEP_RESEARCH_INPUT_INVALID` or `DEEP_RESEARCH_BUDGET_EXCEEDED`.
 */
export function resolveRunSpec(request: DeepResearchRequest, settings: DeepResearchSettings): DeepResearchRunSpec {
  if (request.query.trim().length === 0) {
    throw new DeepResearchError('deep-research: request.query must be non-empty', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (request.createdBy.id.trim().length === 0) {
    throw new DeepResearchError('deep-research: request.createdBy.id must be non-empty', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (!Number.isInteger(request.seq) || request.seq < 0) {
    throw new DeepResearchError('deep-research: request.seq must be a non-negative integer', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (request.cwd.trim().length === 0) {
    throw new DeepResearchError('deep-research: request.cwd must be non-empty', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (request.asOf !== undefined && !isValidCalendarDay(request.asOf)) {
    throw new DeepResearchError('deep-research: request.asOf must use a valid YYYY-MM-DD calendar date', 'DEEP_RESEARCH_INPUT_INVALID')
  }

  const checkCeiling = (name: string, override: number | undefined, ceiling: number): number => {
    if (override === undefined) return ceiling
    if (!Number.isInteger(override) || override < 1) {
      throw new DeepResearchError(`deep-research: limits.${name} must be an integer >= 1`, 'DEEP_RESEARCH_INPUT_INVALID')
    }
    if (override > ceiling) {
      throw new DeepResearchError(
        `deep-research: limits.${name} (${override}) exceeds configured ceiling (${ceiling})`,
        'DEEP_RESEARCH_BUDGET_EXCEEDED',
      )
    }
    return override
  }

  const maxSubQuestions = checkCeiling('maxSubQuestions', request.limits?.maxSubQuestions, settings.maxSubQuestions)
  const maxDepth = checkCeiling('maxDepth', request.limits?.maxDepth, settings.maxDepth)
  const maxBreadth = checkCeiling('maxBreadth', request.limits?.maxBreadth, settings.maxBreadth)
  const maxSourcesPerRun = checkCeiling('maxSourcesPerRun', request.limits?.maxSourcesPerRun, settings.maxSourcesPerRun)
  const timeoutMs = checkCeiling('timeoutMs', request.limits?.timeoutMs, settings.timeoutMs)

  const minIndependentSources = request.limits?.minIndependentSources ?? settings.minIndependentSources
  if (!Number.isInteger(minIndependentSources) || minIndependentSources < 1) {
    throw new DeepResearchError('deep-research: limits.minIndependentSources must be an integer >= 1', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (minIndependentSources > maxSourcesPerRun) {
    throw new DeepResearchError(
      'deep-research: limits.minIndependentSources must not exceed maxSourcesPerRun',
      'DEEP_RESEARCH_BUDGET_EXCEEDED',
    )
  }

  return {
    maxSubQuestions,
    maxDepth,
    maxBreadth,
    maxSourcesPerRun,
    minIndependentSources,
    maxClaimsPerSource: settings.maxClaimsPerSource,
    maxExcerptChars: settings.maxExcerptChars,
    maxDocumentChars: settings.maxDocumentChars,
    timeoutMs,
    citationSupportThreshold: settings.citationSupportThreshold,
    citationMinKeywordLength: settings.citationMinKeywordLength,
    rubricPassScore: settings.rubricPassScore,
  }
}

function paperToCandidate(paper: ScholarPaper, subQuestionId: SubQuestionId, depth: number): CandidateSource | undefined {
  let kind: SourceKind
  let rawLocator: string
  if (paper.arxivId !== undefined && paper.arxivId.trim().length > 0) {
    kind = 'arxiv'
    rawLocator = paper.arxivId
  } else if (paper.doi !== undefined && paper.doi.trim().length > 0) {
    kind = 'doi'
    rawLocator = paper.doi
  } else if (paper.url !== undefined && paper.url.trim().length > 0) {
    kind = 'url'
    rawLocator = paper.url
  } else if (paper.openAccessUrl !== undefined && paper.openAccessUrl.trim().length > 0) {
    kind = 'url'
    rawLocator = paper.openAccessUrl
  } else {
    return undefined
  }
  const locator = normalizeLocator(kind, rawLocator)
  const fetchUrl = paper.openAccessUrl ?? paper.url
  return {
    kind,
    locator,
    title: paper.title,
    ...paper.abstract === undefined ? {} : { snippet: paper.abstract },
    ...paper.publishedAt === undefined ? {} : { publishedAt: paper.publishedAt },
    subQuestionId,
    depth,
    discoveredVia: 'scholar',
    ...fetchUrl === undefined ? {} : { fetchUrl },
  }
}

function ensureSentencePunctuation(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return trimmed
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

function renderMarkdownReport(
  query: string,
  asOf: string | undefined,
  cutoffSkips: readonly CutoffViolation[],
  subQuestions: readonly SubQuestion[],
  sections: readonly ReportSection[],
  contradictions: readonly ContradictionRecord[],
  claims: readonly VerifiedClaimSummary[],
  sources: readonly ReportSourceSummary[],
): string {
  const lines: string[] = [`# Deep Research Report: ${query}`, '']
  if (asOf !== undefined) {
    const skipNote = cutoffSkips.length > 0
      ? ` (${cutoffSkips.length} source${cutoffSkips.length === 1 ? '' : 's'} skipped: CUTOFF_VIOLATION)`
      : ''
    lines.push(`> Point-in-time cutoff: ${asOf}${skipNote}`, '')
  }

  lines.push('## Sub-Questions', '')
  for (const sq of subQuestions) {
    lines.push(`- (${sq.id}, depth ${sq.depth}) ${sq.text}`)
  }
  lines.push('')

  for (const section of sections) {
    lines.push(`## ${section.heading}`, '')
    for (const sentence of section.sentences) {
      lines.push(`- ${sentence.text}`)
    }
    lines.push('')
  }

  if (contradictions.length > 0) {
    lines.push('## Contradictions', '')
    for (const contradiction of contradictions) {
      lines.push(`- **[${contradiction.claimId}]** ${contradiction.summary}`)
      for (const sup of contradiction.supporting) {
        lines.push(`  - Supporting (${sup.locator}): "${sup.excerpt}"`)
      }
      for (const con of contradiction.contradicting) {
        lines.push(`  - Contradicting (${con.locator}): "${con.excerpt}"`)
      }
    }
    lines.push('')
  }

  const unverified = claims.filter(claim => claim.status === 'unverified')
  if (unverified.length > 0) {
    lines.push('## Unverified Claims', '')
    for (const claim of unverified) {
      lines.push(
        `- [${claim.claimId}] ${claim.text} (${claim.supportingOrigins.length} independent supporting origin${claim.supportingOrigins.length === 1 ? '' : 's'})`,
      )
    }
    lines.push('')
  }

  lines.push('## Sources', '')
  for (const source of sources) {
    lines.push(`- **${source.title}** — \`${source.locator}\` (${source.kind}, reader: ${source.readerUsed}, origin: ${source.originKey})`)
  }
  lines.push('')

  return lines.join('\n')
}

/** Concrete implementation behind `ctx.deepResearch`. */
export class DeepResearchServiceImpl implements DeepResearchService {
  readonly settings: DeepResearchSettings
  readonly workflowTemplate: DeepResearchWorkflowTemplate

  private readonly evidence: EvidenceService
  private readonly ports: DeepResearchPorts
  private readonly planner: QueryPlannerPort
  private readonly extractor: ClaimExtractorPort
  private readonly getVerifiers: () => VerifierService | undefined
  private readonly clock: Clock
  private readonly newRunId: () => ResearchRunId
  private readonly disposal = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()

  /**
   * @param options - evidence ledger, settings, ports, optional verifier lookup, clock, and run id minter.
   */
  constructor(options: DeepResearchServiceOptions) {
    this.evidence = options.evidence
    this.settings = options.settings
    this.ports = options.ports
    this.planner = options.ports.planner ?? createDefaultQueryPlanner()
    this.extractor = options.ports.extractor ?? createDefaultClaimExtractor()
    this.getVerifiers = options.getVerifiers ?? (() => undefined)
    this.clock = options.clock ?? systemClock
    this.newRunId = options.newRunId ?? defaultRunId
    this.workflowTemplate = createWorkflowTemplate(options.settings)
  }

  run(request: DeepResearchRequest): Promise<DeepResearchReport> {
    if (this.disposal.signal.aborted) {
      return Promise.reject(new DeepResearchError('the deep-research service is closed', 'DEEP_RESEARCH_CLOSED'))
    }
    const execution = this.executeRun(request)
    this.inFlight.add(execution)
    const release = (): void => {
      this.inFlight.delete(execution)
    }
    execution.then(release, release)
    return execution
  }

  async verifyReportCitations(
    report: DeepResearchReport,
    options: CitationVerifyCallOptions,
  ): Promise<CitationCheckSummary> {
    if (this.disposal.signal.aborted) {
      throw new DeepResearchError('the deep-research service is closed', 'DEEP_RESEARCH_CLOSED')
    }
    const signal = options.signal === undefined
      ? this.disposal.signal
      : AbortSignal.any([options.signal, this.disposal.signal])
    const citations = this.buildCitationEntries(report.sections, report.claims)
    if (citations.length === 0) {
      return {
        status: 'unverified',
        confidence: 0,
        totalChecked: 0,
        rejectedCount: 0,
        findings: [{ code: 'NO_CITATIONS', message: 'report contains no citations to verify' }],
      }
    }
    const artifact: CitationArtifact = {
      citations,
      supportThreshold: this.settings.citationSupportThreshold,
      minKeywordLength: this.settings.citationMinKeywordLength,
    }
    const verifiers = this.getVerifiers()
    if (verifiers !== undefined && verifiers.kinds().includes(CITATION_VERIFIER_KIND)) {
      const result = await verifiers.verifyDetailed(CITATION_VERIFIER_KIND, artifact, {
        claim: `All ${citations.length} citations in deep-research report ${report.runId} are supported by their source excerpts.`,
        claimKind: 'citation',
        createdBy: options.createdBy,
        session: options.session,
        seq: options.seq,
        cwd: options.cwd,
        signal,
      })
      const rejectedLocations = new Set(result.findings.map(finding => finding.location ?? finding.code))
      return {
        verificationClaimId: result.claimId,
        status: result.status,
        confidence: result.confidence,
        totalChecked: citations.length,
        rejectedCount: result.status === 'supported' ? 0 : Math.max(1, rejectedLocations.size),
        findings: result.findings,
      }
    }
    return verifyCitationsDirect(
      this.evidence,
      artifact,
      {
        supportThreshold: this.settings.citationSupportThreshold,
        minKeywordLength: this.settings.citationMinKeywordLength,
        judge: this.ports.citationJudge,
      },
      signal,
    )
  }

  evaluateReport(report: DeepResearchReport): CitedReportRubricResult {
    return evaluateCitedReport(report, {
      minIndependentSources: this.settings.minIndependentSources,
      passScore: this.settings.rubricPassScore,
    })
  }

  buildWorkflowStartRequest(args: DeepResearchWorkflowArgs): DeepResearchWorkflowStartTemplate {
    return buildWorkflowStartRequest(this.settings, args)
  }

  /**
   * Abort all in-flight runs, await their settlement, and refuse subsequent calls.
   * @returns resolution once every active run has settled.
   */
  async dispose(): Promise<void> {
    this.disposal.abort()
    await Promise.allSettled([...this.inFlight])
  }

  private buildCitationEntries(
    sections: readonly ReportSection[],
    claims: readonly VerifiedClaimSummary[],
  ): CitationEntry[] {
    const claimById = new Map<ClaimId, VerifiedClaimSummary>(claims.map(claim => [claim.claimId, claim]))
    const entries: CitationEntry[] = []
    for (const section of sections) {
      for (const sentence of section.sentences) {
        for (const claimId of sentence.claimIds) {
          const claim = claimById.get(claimId)
          const preferredExcerpt = claim?.excerpts.find(item => item.relation === 'supports') ?? claim?.excerpts[0]
          entries.push({
            sentence: sentence.text,
            claimId,
            ...preferredExcerpt === undefined ? {} : { sourceId: preferredExcerpt.sourceId, excerpt: preferredExcerpt.excerpt },
            ...sentence.disclosesContradiction ? { disclosesContradiction: true } : {},
          })
        }
      }
    }
    return entries
  }

  private async executeRun(request: DeepResearchRequest): Promise<DeepResearchReport> {
    const startedAt = this.clock.now().getTime()
    const spec = resolveRunSpec(request, this.settings)
    const runId = this.newRunId()

    const timeoutController = new AbortController()
    const timer = this.clock.setTimeout(() => {
      timeoutController.abort()
    }, spec.timeoutMs)

    const signals: AbortSignal[] = [this.disposal.signal, timeoutController.signal]
    if (request.signal !== undefined) signals.push(request.signal)
    const combinedSignal = AbortSignal.any(signals)

    const throwIfCancelled = (): void => {
      if (this.disposal.signal.aborted) {
        throw new DeepResearchError('the deep-research service was disposed while running', 'DEEP_RESEARCH_CLOSED')
      }
      if (timeoutController.signal.aborted) {
        throw new DeepResearchError(`deep-research run exceeded timeout of ${spec.timeoutMs} ms`, 'DEEP_RESEARCH_TIMEOUT')
      }
      if (request.signal?.aborted === true) {
        throw new DeepResearchError('deep-research run was aborted by caller', 'DEEP_RESEARCH_ABORTED')
      }
    }

    try {
      throwIfCancelled()

      // Phase 1: Plan depth-0 sub-questions.
      const initialTexts = await this.planner.plan({
        query: request.query.trim(),
        maxSubQuestions: spec.maxSubQuestions,
        ...request.asOf === undefined ? {} : { asOf: request.asOf },
      }, combinedSignal)
      throwIfCancelled()

      const plannedSubQuestions: SubQuestion[] = []
      const seenSubQuestions = new Set<string>()
      const addSubQuestion = (text: string, depth: number, parentId?: SubQuestionId): SubQuestion | undefined => {
        if (plannedSubQuestions.length >= spec.maxSubQuestions) return undefined
        const trimmed = text.trim()
        const key = normalizeSubQuestionKey(trimmed)
        if (key.length === 0 || seenSubQuestions.has(key)) return undefined
        seenSubQuestions.add(key)
        const sq: SubQuestion = {
          id: SubQuestionId(`sq-${plannedSubQuestions.length + 1}`),
          text: trimmed,
          depth,
          ...parentId === undefined ? {} : { parentId },
        }
        plannedSubQuestions.push(sq)
        return sq
      }

      for (const text of initialTexts) {
        addSubQuestion(text, 0)
      }
      if (plannedSubQuestions.length === 0) {
        addSubQuestion(request.query.trim(), 0)
      }

      // Phase 2: Breadth-first search across web_search and ctx.scholar.
      const candidateByKey = new Map<string, CandidateSource>()
      const cutoffSkips: CutoffViolation[] = []
      let candidatesFound = 0
      let depthReached = 0

      const addCandidate = (candidate: CandidateSource): boolean => {
        candidatesFound += 1
        const normalized = normalizeLocator(candidate.kind, candidate.locator)
        let normalizedCandidate: CandidateSource = { ...candidate, locator: normalized }
        if (request.asOf !== undefined) {
          const cutoffVerdict = evaluateCandidateCutoff(normalizedCandidate, request.asOf)
          if (!cutoffVerdict.ok) {
            cutoffSkips.push(cutoffVerdict.violation)
            return false
          }
          if (normalizedCandidate.publishedAt === undefined) {
            normalizedCandidate = { ...normalizedCandidate, publishedAt: cutoffVerdict.effectiveDate }
          }
        }
        const key = `${normalizedCandidate.kind}:${normalized}`
        if (candidateByKey.has(key)) return false
        candidateByKey.set(key, normalizedCandidate)
        return true
      }

      // Seed candidates attached to the first sub-question.
      const firstSq = plannedSubQuestions[0]
      if (firstSq !== undefined && request.seedSources !== undefined) {
        for (const seed of request.seedSources) {
          addCandidate({
            ...seed,
            subQuestionId: firstSq.id,
            depth: 0,
            discoveredVia: 'seed',
          })
        }
      }

      let frontier: SubQuestion[] = [...plannedSubQuestions]
      for (let depth = 0; depth < spec.maxDepth && frontier.length > 0; depth += 1) {
        throwIfCancelled()
        depthReached = depth + 1
        const nextFrontier: SubQuestion[] = []

        for (const sq of frontier) {
          throwIfCancelled()
          const discoveredForSq: CandidateSource[] = []

          if (this.ports.webSearch !== undefined) {
            const webHits = await this.ports.webSearch.search({ query: sq.text, maxResults: spec.maxBreadth }, combinedSignal)
            throwIfCancelled()
            for (const hit of webHits.slice(0, spec.maxBreadth)) {
              const candidate: CandidateSource = {
                kind: 'url',
                locator: hit.url,
                ...hit.title === undefined ? {} : { title: hit.title },
                ...hit.snippet === undefined ? {} : { snippet: hit.snippet },
                ...hit.publishedAt === undefined ? {} : { publishedAt: hit.publishedAt },
                subQuestionId: sq.id,
                depth,
                discoveredVia: 'web-search',
              }
              if (addCandidate(candidate)) discoveredForSq.push(candidate)
            }
          }

          if (this.ports.scholar !== undefined && this.settings.scholarSources.length > 0) {
            for (const source of this.settings.scholarSources) {
              throwIfCancelled()
              const papers = await this.ports.scholar.search({
                source,
                query: sq.text,
                limit: spec.maxBreadth,
                ...request.asOf === undefined ? {} : { publishedBefore: request.asOf },
              }, combinedSignal)
              throwIfCancelled()
              for (const paper of papers.slice(0, spec.maxBreadth)) {
                const candidate = paperToCandidate(paper, sq.id, depth)
                if (candidate !== undefined && addCandidate(candidate)) {
                  discoveredForSq.push(candidate)
                }
              }
            }
          }

          if (depth + 1 < spec.maxDepth && this.planner.expand !== undefined && plannedSubQuestions.length < spec.maxSubQuestions) {
            const followUps = await this.planner.expand({
              query: request.query.trim(),
              parent: sq,
              candidates: discoveredForSq,
              existing: seenSubQuestions,
              remainingBudget: spec.maxSubQuestions - plannedSubQuestions.length,
            }, combinedSignal)
            throwIfCancelled()
            for (const followUp of followUps) {
              const created = addSubQuestion(followUp, depth + 1, sq.id)
              if (created !== undefined) nextFrontier.push(created)
            }
          }
        }

        frontier = nextFrontier
      }

      // Phase 3: Read deduplicated candidate sources up to maxSourcesPerRun.
      const dedupedCandidates = [...candidateByKey.values()].slice(0, spec.maxSourcesPerRun)
      const readDocuments: ReadSourceDocument[] = []
      let sourcesFailed = 0

      for (const candidate of dedupedCandidates) {
        throwIfCancelled()
        const document = await readCandidateSource(candidate, this.ports, {
          maxDocumentChars: spec.maxDocumentChars,
          clock: this.clock,
          signal: combinedSignal,
          ...request.asOf === undefined ? {} : {
            asOf: request.asOf,
            onCutoffViolation: (violation) => {
              cutoffSkips.push(violation)
            },
          },
        })
        throwIfCancelled()
        if (document === undefined) {
          sourcesFailed += 1
        } else {
          readDocuments.push(document)
        }
      }

      // Phase 4: Extract claims with verbatim excerpts and record into ctx.evidence.
      const subQuestionMap = new Map<SubQuestionId, SubQuestion>(plannedSubQuestions.map(sq => [sq.id, sq]))
      const sourceSummaries = new Map<string, {
        readonly doc: ReadSourceDocument
        readonly sourceIds: Set<SourceId>
      }>()
      const claimBuckets: ClaimBucket[] = []

      for (const doc of readDocuments) {
        throwIfCancelled()
        const docKey = `${doc.kind}:${doc.locator}`
        const summaryEntry = sourceSummaries.get(docKey) ?? { doc, sourceIds: new Set<SourceId>() }
        sourceSummaries.set(docKey, summaryEntry)

        const sq = subQuestionMap.get(doc.subQuestionId) ?? plannedSubQuestions[0]
        if (sq === undefined) continue
        const extracted = await this.extractor.extract({
          query: request.query.trim(),
          subQuestion: sq,
          document: doc,
          maxClaims: spec.maxClaimsPerSource,
          maxExcerptChars: spec.maxExcerptChars,
        }, combinedSignal)
        throwIfCancelled()

        for (const candidate of extracted.slice(0, spec.maxClaimsPerSource)) {
          const trimmedExcerpt = candidate.excerpt.trim().slice(0, spec.maxExcerptChars)
          const trimmedClaim = candidate.text.trim()
          if (trimmedClaim.length === 0 || trimmedExcerpt.length === 0) continue
          // Enforce verbatim excerpt invariant: never record fabricated excerpts.
          if (!excerptAppearsInSource(doc.text, trimmedExcerpt)) continue

          const storedSource = await this.evidence.addSource({
            kind: doc.kind,
            locator: doc.locator,
            contentHash: doc.contentHash,
            retrievedAt: doc.retrievedAt,
            excerpt: trimmedExcerpt,
            ...candidate.page === undefined ? {} : { page: candidate.page },
            ...candidate.section === undefined ? {} : { section: candidate.section },
            ...candidate.figure === undefined ? {} : { figure: candidate.figure },
          })
          summaryEntry.sourceIds.add(storedSource.id)

          const originKey = doc.originKey
          // Check whether this candidate matches or contradicts an existing recorded claim bucket.
          let matchedBucket: ClaimBucket | undefined
          let effectiveRelation: LinkRelation = candidate.relation

          for (const bucket of claimBuckets) {
            if (areEquivalentClaims(bucket.text, trimmedClaim)) {
              matchedBucket = bucket
              effectiveRelation = candidate.relation
              break
            }
            if (detectClaimContradiction(bucket.text, trimmedClaim)) {
              matchedBucket = bucket
              effectiveRelation = candidate.relation === 'supports' ? 'contradicts' : 'supports'
              break
            }
          }

          if (matchedBucket !== undefined) {
            await this.evidence.linkSource({
              claimId: matchedBucket.claimId,
              sourceId: storedSource.id,
              relation: effectiveRelation,
              actor: request.createdBy,
            })
            matchedBucket.subQuestionIds.add(doc.subQuestionId)
            if (effectiveRelation === 'supports') {
              matchedBucket.supportingSourceIds.add(storedSource.id)
              matchedBucket.supportingOrigins.add(originKey)
            } else {
              matchedBucket.contradictingSourceIds.add(storedSource.id)
              matchedBucket.contradictingOrigins.add(originKey)
            }
            const excerptKey = `${storedSource.id}:${effectiveRelation}`
            if (!matchedBucket.excerptKeys.has(excerptKey)) {
              matchedBucket.excerptKeys.add(excerptKey)
              matchedBucket.excerpts.push({
                sourceId: storedSource.id,
                locator: doc.locator,
                relation: effectiveRelation,
                excerpt: trimmedExcerpt,
              })
            }
          } else {
            const storedClaim = await this.evidence.addClaim({
              text: trimmedClaim,
              kind: candidate.kind,
              confidence: Math.max(0, Math.min(1, candidate.confidence)),
              createdBy: request.createdBy,
              session: request.session,
              seq: request.seq,
              status: 'unverified',
              sources: [{ sourceId: storedSource.id, relation: candidate.relation }],
            })
            const existing = claimBuckets.find(bucket => bucket.claimId === storedClaim.id)
            if (existing !== undefined) {
              existing.subQuestionIds.add(doc.subQuestionId)
              if (candidate.relation === 'supports') {
                existing.supportingSourceIds.add(storedSource.id)
                existing.supportingOrigins.add(originKey)
              } else {
                existing.contradictingSourceIds.add(storedSource.id)
                existing.contradictingOrigins.add(originKey)
              }
              const excerptKey = `${storedSource.id}:${candidate.relation}`
              if (!existing.excerptKeys.has(excerptKey)) {
                existing.excerptKeys.add(excerptKey)
                existing.excerpts.push({
                  sourceId: storedSource.id,
                  locator: doc.locator,
                  relation: candidate.relation,
                  excerpt: trimmedExcerpt,
                })
              }
            } else {
              const bucket: ClaimBucket = {
                claimId: storedClaim.id,
                text: storedClaim.text,
                kind: candidate.kind,
                confidence: storedClaim.confidence,
                subQuestionIds: new Set([doc.subQuestionId]),
                supportingSourceIds: new Set(candidate.relation === 'supports' ? [storedSource.id] : []),
                contradictingSourceIds: new Set(candidate.relation === 'contradicts' ? [storedSource.id] : []),
                supportingOrigins: new Set(candidate.relation === 'supports' ? [originKey] : []),
                contradictingOrigins: new Set(candidate.relation === 'contradicts' ? [originKey] : []),
                excerpts: [{
                  sourceId: storedSource.id,
                  locator: doc.locator,
                  relation: candidate.relation,
                  excerpt: trimmedExcerpt,
                }],
                excerptKeys: new Set([`${storedSource.id}:${candidate.relation}`]),
              }
              claimBuckets.push(bucket)
            }
          }
        }
      }

      // Phase 5: Verify each claim against minIndependentSources and mark contradictions in ctx.evidence.
      const verifiedClaims: VerifiedClaimSummary[] = []
      const contradictions: ContradictionRecord[] = []

      for (const bucket of claimBuckets) {
        throwIfCancelled()
        // Also inspect any pre-existing links in ctx.evidence so prior sources count cleanly.
        for (const link of this.evidence.linksOf(bucket.claimId)) {
          const source = this.evidence.getSource(link.sourceId)
          if (source === undefined) continue
          const origin = deriveOriginKey(source.kind, source.locator)
          if (link.relation === 'supports') {
            bucket.supportingSourceIds.add(source.id)
            bucket.supportingOrigins.add(origin)
          } else {
            bucket.contradictingSourceIds.add(source.id)
            bucket.contradictingOrigins.add(origin)
          }
        }

        const supportOriginCount = bucket.supportingOrigins.size
        const contradictOriginCount = bucket.contradictingOrigins.size
        let finalStatus: ClaimStatus = 'unverified'
        let finalConfidence = bucket.confidence
        let note: string

        if (contradictOriginCount > 0) {
          finalStatus = 'contradicted'
          finalConfidence = 1
          note = `contradicted across ${supportOriginCount} supporting and ${contradictOriginCount} contradicting independent origins`
        } else if (supportOriginCount >= spec.minIndependentSources) {
          finalStatus = 'supported'
          finalConfidence = Number(Math.min(1, 0.75 + 0.05 * Math.min(5, supportOriginCount)).toFixed(4))
          note = `supported by ${supportOriginCount} independent origins (threshold ${spec.minIndependentSources})`
        } else {
          finalStatus = 'unverified'
          note = `only ${supportOriginCount} of ${spec.minIndependentSources} independent origins confirmed`
        }

        const currentRecord = this.evidence.getClaim(bucket.claimId)
        if (currentRecord !== undefined && currentRecord.status !== 'retracted') {
          if (currentRecord.status !== finalStatus || currentRecord.verifier !== 'deep-research:multi-source') {
            await this.evidence.setStatus(bucket.claimId, finalStatus, {
              actor: request.createdBy,
              verifier: 'deep-research:multi-source',
              confidence: finalConfidence,
              note,
            })
          }
        }

        const summary: VerifiedClaimSummary = {
          claimId: bucket.claimId,
          text: bucket.text,
          kind: bucket.kind,
          status: finalStatus,
          confidence: finalConfidence,
          subQuestionIds: [...bucket.subQuestionIds],
          supportingSourceIds: [...bucket.supportingSourceIds],
          contradictingSourceIds: [...bucket.contradictingSourceIds],
          supportingOrigins: [...bucket.supportingOrigins],
          contradictingOrigins: [...bucket.contradictingOrigins],
          excerpts: bucket.excerpts,
        }
        verifiedClaims.push(summary)

        if (finalStatus === 'contradicted') {
          const supporting = bucket.excerpts
            .filter(item => item.relation === 'supports')
            .map(({ sourceId, locator, excerpt }) => ({ sourceId, locator, excerpt }))
          const contradicting = bucket.excerpts
            .filter(item => item.relation === 'contradicts')
            .map(({ sourceId, locator, excerpt }) => ({ sourceId, locator, excerpt }))
          contradictions.push({
            claimId: bucket.claimId,
            claimText: bucket.text,
            supporting,
            contradicting,
            summary: `Conflicting evidence on "${bucket.text}": ${supporting.length} supporting vs ${contradicting.length} contradicting source excerpt(s).`,
          })
        }
      }

      // Phase 6: Compose structured cited report, run citation verifier, and score internal rubric.
      const reportSources: ReportSourceSummary[] = [...sourceSummaries.values()].map(({ doc, sourceIds }) => ({
        sourceIds: [...sourceIds],
        kind: doc.kind,
        locator: doc.locator,
        title: doc.title,
        readerUsed: doc.readerUsed,
        originKey: doc.originKey,
        contentHash: doc.contentHash,
        ...doc.publishedAt === undefined ? {} : { publishedAt: doc.publishedAt },
      }))

      const sections: ReportSection[] = []
      const emittedClaimIds = new Set<ClaimId>()
      for (const sq of plannedSubQuestions) {
        const sqClaims = verifiedClaims.filter(claim => claim.subQuestionIds.includes(sq.id) && !emittedClaimIds.has(claim.claimId))
        if (sqClaims.length === 0) continue
        const sentences: CitedSentence[] = sqClaims.map((claim) => {
          emittedClaimIds.add(claim.claimId)
          const isContradicted = claim.status === 'contradicted'
          const body = isContradicted
            ? `Sources disagree regarding the claim: ${ensureSentencePunctuation(claim.text)} [${claim.claimId}]`
            : `${ensureSentencePunctuation(claim.text)} [${claim.claimId}]`
          return {
            text: body,
            claimIds: [claim.claimId],
            sourceIds: [...claim.supportingSourceIds, ...claim.contradictingSourceIds],
            disclosesContradiction: isContradicted,
          }
        })
        sections.push({
          heading: sq.text,
          subQuestionId: sq.id,
          sentences,
        })
      }

      const markdown = renderMarkdownReport(
        request.query.trim(),
        request.asOf,
        cutoffSkips,
        plannedSubQuestions,
        sections,
        contradictions,
        verifiedClaims,
        reportSources,
      )

      const preliminaryReport: DeepResearchReport = {
        runId,
        query: request.query.trim(),
        ...request.asOf === undefined ? {} : { asOf: request.asOf },
        subQuestions: plannedSubQuestions,
        sources: reportSources,
        claims: verifiedClaims,
        contradictions,
        sections,
        markdown,
        citationVerification: {
          status: 'unverified',
          confidence: 0,
          totalChecked: 0,
          rejectedCount: 0,
          findings: [],
        },
        rubric: {
          passed: false,
          score: 0,
          passScore: spec.rubricPassScore,
          criteria: [],
          findings: [],
        },
        stats: {
          subQuestionsPlanned: plannedSubQuestions.length,
          depthReached,
          candidatesFound,
          candidatesDeduplicated: candidateByKey.size,
          sourcesRead: readDocuments.length,
          sourcesFailed,
          claimsRecorded: verifiedClaims.length,
          claimsSupported: verifiedClaims.filter(claim => claim.status === 'supported').length,
          claimsContradicted: verifiedClaims.filter(claim => claim.status === 'contradicted').length,
          claimsUnverified: verifiedClaims.filter(claim => claim.status === 'unverified').length,
          durationMs: Math.max(0, this.clock.now().getTime() - startedAt),
        },
      }

      throwIfCancelled()
      const citationVerification = await this.verifyReportCitations(preliminaryReport, {
        createdBy: request.createdBy,
        session: request.session,
        seq: request.seq,
        cwd: request.cwd,
        signal: combinedSignal,
      })
      throwIfCancelled()

      if (request.strictCitations === true && citationVerification.status !== 'supported') {
        throw new DeepResearchError(
          `citation verification failed (${citationVerification.rejectedCount} rejected citations)`,
          'DEEP_RESEARCH_CITATION_FAILED',
        )
      }

      const withVerification: DeepResearchReport = {
        ...preliminaryReport,
        citationVerification,
        stats: {
          ...preliminaryReport.stats,
          durationMs: Math.max(0, this.clock.now().getTime() - startedAt),
        },
      }

      const rubric = evaluateCitedReport(withVerification, {
        minIndependentSources: spec.minIndependentSources,
        passScore: spec.rubricPassScore,
      })

      return {
        ...withVerification,
        rubric,
      }
    } catch (error) {
      if (error instanceof DeepResearchError) throw error
      if (this.disposal.signal.aborted) {
        throw new DeepResearchError('the deep-research service was disposed while running', 'DEEP_RESEARCH_CLOSED', { cause: error })
      }
      if (timeoutController.signal.aborted) {
        throw new DeepResearchError(`deep-research run exceeded timeout of ${spec.timeoutMs} ms`, 'DEEP_RESEARCH_TIMEOUT', { cause: error })
      }
      if (request.signal?.aborted === true) {
        throw new DeepResearchError('deep-research run was aborted by caller', 'DEEP_RESEARCH_ABORTED', { cause: error })
      }
      throw error
    } finally {
      this.clock.clearTimeout(timer)
    }
  }
}
