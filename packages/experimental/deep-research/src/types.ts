/**
 * Request, report, citation-verification, rubric, and service contracts of `ctx.deepResearch`.
 * @module @moonweaveai/cantilune-experimental-deep-research/types
 */

import type {} from '@moonweaveai/cordis'
import type { ParsedDocument } from '@moonweaveai/cantilune-experimental-environment-images'
import type {
  ClaimId,
  ClaimKind,
  ClaimStatus,
  ContentHash,
  EvidenceActor,
  LinkRelation,
  SourceId,
  SourceKind,
} from '@moonweaveai/cantilune-experimental-evidence'
import type { Finding, VerdictStatus } from '@moonweaveai/cantilune-experimental-verify'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { WorkflowMeta, WorkflowStartRequest } from '@moonweaveai/cantilune-workflow'
import type { ResearchRunId, SourceOriginKey, SubQuestionId } from './ids.ts'
import type { DeepResearchSettings } from './settings.ts'

/** How a source document was retrieved during reading. */
export type SourceReaderKind = 'web-fetch' | 'browser' | 'document-parser' | 'abstract'

/** One planned sub-question in the breadth-first search tree. */
export interface SubQuestion {
  /** Stable identifier within the run. */
  readonly id: SubQuestionId
  /** Searchable sub-question text. */
  readonly text: string
  /** Zero-based BFS depth at which this sub-question was planned. */
  readonly depth: number
  /** Parent sub-question id when expanded at `depth > 0`. */
  readonly parentId?: SubQuestionId | undefined
}

/** One deduplicated search candidate queued for reading. */
export interface CandidateSource {
  /** Evidence source kind (`url`, `doi`, `arxiv`, `file`, or `dataset`). */
  readonly kind: SourceKind
  /** Canonical locator passed to the reader and stored in `ctx.evidence`. */
  readonly locator: string
  /** Human-readable title, when returned by search. */
  readonly title?: string | undefined
  /** Search snippet or paper abstract returned before full reading. */
  readonly snippet?: string | undefined
  /** Publication timestamp (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`), when known. */
  readonly publishedAt?: string | undefined
  /** Sub-question that first discovered this candidate. */
  readonly subQuestionId: SubQuestionId
  /** BFS depth at which this candidate was discovered. */
  readonly depth: number
  /** Search channel that discovered the candidate. */
  readonly discoveredVia: 'web-search' | 'scholar' | 'seed'
  /** Optional reader hint forcing browser rendering or S2-10 document parsing. */
  readonly readerHint?: 'web-fetch' | 'browser' | 'document-parser' | undefined
  /** Direct full-text URL when distinct from `locator` (for example an arXiv PDF or open-access URL). */
  readonly fetchUrl?: string | undefined
}

/** Normalized full text of a read source ready for claim extraction. */
export interface ReadSourceDocument {
  /** Evidence source kind. */
  readonly kind: SourceKind
  /** Canonical locator recorded in `ctx.evidence`. */
  readonly locator: string
  /** Title of the document or page. */
  readonly title: string
  /** Full extracted text, bounded by `maxDocumentChars`. */
  readonly text: string
  /** SHA-256 hash of `text`. */
  readonly contentHash: ContentHash
  /** Reader channel that retrieved `text`. */
  readonly readerUsed: SourceReaderKind
  /** Epoch milliseconds when the content was read. */
  readonly retrievedAt: number
  /** Canonical independence key used when counting independent sources. */
  readonly originKey: SourceOriginKey
  /** Sub-question that triggered discovery of this source. */
  readonly subQuestionId: SubQuestionId
  /** Publication timestamp, when known. */
  readonly publishedAt?: string | undefined
  /** One-based page locator, when supplied by a document parser. */
  readonly page?: number | undefined
  /** Section heading, when supplied by a document parser. */
  readonly section?: string | undefined
  /** Figure or table label, when supplied by a document parser. */
  readonly figure?: string | undefined
  /** S2-10 parsed document manifest metadata, when produced by a document parser. */
  readonly parsedDocument?: ParsedDocument | undefined
}

/** One candidate claim extracted from a single read source. */
export interface ExtractedClaimCandidate {
  /** Canonical claim statement to record in `ctx.evidence`. */
  readonly text: string
  /** Evidence claim kind (`fact`, `number`, `citation`, or `hypothesis`). */
  readonly kind: Exclude<ClaimKind, 'result'>
  /** Exact verbatim passage present in the source text that bears on the claim. */
  readonly excerpt: string
  /** Whether the source supports or contradicts the claim statement. */
  readonly relation: LinkRelation
  /** Extractor confidence in `[0, 1]`. */
  readonly confidence: number
  /** Normalization key used to group equivalent claims across independent sources. */
  readonly topicKey?: string | undefined
  /** One-based page of the excerpt, when known. */
  readonly page?: number | undefined
  /** Section heading of the excerpt, when known. */
  readonly section?: string | undefined
  /** Figure or table label of the excerpt, when known. */
  readonly figure?: string | undefined
}

/** One read source summary included in the final research report. */
export interface ReportSourceSummary {
  /** Stored evidence source ids created from this document (one per distinct excerpt). */
  readonly sourceIds: readonly SourceId[]
  /** Evidence source kind. */
  readonly kind: SourceKind
  /** Canonical locator. */
  readonly locator: string
  /** Document title. */
  readonly title: string
  /** Reader channel that retrieved the document. */
  readonly readerUsed: SourceReaderKind
  /** Canonical independence key. */
  readonly originKey: SourceOriginKey
  /** SHA-256 of the read text. */
  readonly contentHash: ContentHash
  /** Publication date when available. */
  readonly publishedAt?: string | undefined
}

/** One verified claim entry in the final research report. */
export interface VerifiedClaimSummary {
  /** Evidence ledger claim identifier. */
  readonly claimId: ClaimId
  /** Claim statement text. */
  readonly text: string
  /** Claim kind. */
  readonly kind: ClaimKind
  /** Final verification status after independent-source and contradiction checks. */
  readonly status: ClaimStatus
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Sub-question ids associated with this claim. */
  readonly subQuestionIds: readonly SubQuestionId[]
  /** Supporting source ids linked to this claim. */
  readonly supportingSourceIds: readonly SourceId[]
  /** Contradicting source ids linked to this claim. */
  readonly contradictingSourceIds: readonly SourceId[]
  /** Distinct independent origins supporting this claim. */
  readonly supportingOrigins: readonly SourceOriginKey[]
  /** Distinct independent origins contradicting this claim. */
  readonly contradictingOrigins: readonly SourceOriginKey[]
  /** Verbatim supporting or contradicting excerpts recorded for this claim. */
  readonly excerpts: readonly {
    readonly sourceId: SourceId
    readonly locator: string
    readonly relation: LinkRelation
    readonly excerpt: string
  }[]
}

/** Explicit record of a contradiction between independent sources on a claim. */
export interface ContradictionRecord {
  /** Claim id whose sources disagree. */
  readonly claimId: ClaimId
  /** Claim statement. */
  readonly claimText: string
  /** Supporting source excerpts. */
  readonly supporting: readonly { readonly sourceId: SourceId; readonly locator: string; readonly excerpt: string }[]
  /** Contradicting source excerpts. */
  readonly contradicting: readonly { readonly sourceId: SourceId; readonly locator: string; readonly excerpt: string }[]
  /** Short human-readable summary of the disagreement. */
  readonly summary: string
}

/** One citing sentence in a structured report section. */
export interface CitedSentence {
  /** Sentence text referencing the cited claims. */
  readonly text: string
  /** Claim ids cited by this sentence. */
  readonly claimIds: readonly ClaimId[]
  /** Specific source ids backing the cited claims for this sentence. */
  readonly sourceIds: readonly SourceId[]
  /** Whether this sentence explicitly discloses a contradiction. */
  readonly disclosesContradiction: boolean
}

/** One section of the structured cited report. */
export interface ReportSection {
  /** Section heading. */
  readonly heading: string
  /** Associated sub-question id, when section corresponds to a sub-question. */
  readonly subQuestionId?: SubQuestionId | undefined
  /** Cited sentences making up the section body. */
  readonly sentences: readonly CitedSentence[]
}

/** Outcome of verifying citations in a report. */
export interface CitationCheckSummary {
  /** Claim id recorded by `ctx.verifiers` when the registry was mounted; absent in direct checks. */
  readonly verificationClaimId?: ClaimId | undefined
  /** Overall citation verdict status. */
  readonly status: VerdictStatus
  /** Minimum support score across checked citations (or `1` when supported with exact match). */
  readonly confidence: number
  /** Total citations checked. */
  readonly totalChecked: number
  /** Number of citations that failed verification. */
  readonly rejectedCount: number
  /** Detailed findings for rejected citations. */
  readonly findings: readonly Finding[]
}

/** Score for one criterion of the internal cited-report rubric. */
export interface CitedReportRubricCriterion {
  /** Criterion identifier. */
  readonly id:
    | 'claim-coverage'
    | 'citation-support'
    | 'independent-verification'
    | 'contradiction-disclosure'
    | 'structure-completeness'
  /** Weight in the overall rubric score. */
  readonly weight: number
  /** Normalized score in `[0, 1]`. */
  readonly score: number
  /** Short explanation of how the score was earned. */
  readonly note: string
}

/** Evaluation of a {@link DeepResearchReport} against the internal cited-report rubric. */
export interface CitedReportRubricResult {
  /** Whether `score >= passScore` and citation support passed without fatal findings. */
  readonly passed: boolean
  /** Weighted normalized score in `[0, 1]`. */
  readonly score: number
  /** Configured pass threshold. */
  readonly passScore: number
  /** Per-criterion scores. */
  readonly criteria: readonly CitedReportRubricCriterion[]
  /** Actionable findings when a criterion is below 1.0. */
  readonly findings: readonly Finding[]
}

/** Execution statistics for one deep-research run. */
export interface DeepResearchStats {
  /** Planned sub-questions executed. */
  readonly subQuestionsPlanned: number
  /** Maximum BFS depth reached (1-indexed count of levels explored). */
  readonly depthReached: number
  /** Raw hits returned by search before deduplication. */
  readonly candidatesFound: number
  /** Unique candidates remaining after deduplication. */
  readonly candidatesDeduplicated: number
  /** Sources successfully read. */
  readonly sourcesRead: number
  /** Sources that failed to read and were skipped. */
  readonly sourcesFailed: number
  /** Claims recorded in `ctx.evidence`. */
  readonly claimsRecorded: number
  /** Claims verified as `supported`. */
  readonly claimsSupported: number
  /** Claims marked `contradicted`. */
  readonly claimsContradicted: number
  /** Claims remaining `unverified`. */
  readonly claimsUnverified: number
  /** Elapsed wall-clock duration in milliseconds. */
  readonly durationMs: number
}

/** Optional per-run overrides; each value is validated against deployment ceilings in {@link DeepResearchSettings}. */
export interface DeepResearchRunOverrides {
  /** Cap sub-questions below the deployment `maxSubQuestions`. */
  readonly maxSubQuestions?: number | undefined
  /** Cap BFS depth below the deployment `maxDepth`. */
  readonly maxDepth?: number | undefined
  /** Cap per-sub-question breadth below the deployment `maxBreadth`. */
  readonly maxBreadth?: number | undefined
  /** Cap total sources read below the deployment `maxSourcesPerRun`. */
  readonly maxSourcesPerRun?: number | undefined
  /** Override minimum independent sources for this run (bounded by `maxSourcesPerRun`). */
  readonly minIndependentSources?: number | undefined
  /** Cap run timeout below the deployment `timeoutMs`. */
  readonly timeoutMs?: number | undefined
}

/** Input to {@link DeepResearchService.run}. */
export interface DeepResearchRequest {
  /** Primary research question. */
  readonly query: string
  /** Principal recording claims into `ctx.evidence`. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the producing event. */
  readonly session: SessionId
  /** Sequence number of the producing event in the Session log. */
  readonly seq: number
  /** Working directory in the Session execution environment (used for verifier calls and document paths). */
  readonly cwd: string
  /** Optional point-in-time cutoff (`YYYY-MM-DD`) forwarded to scholarly search and recorded on the report. */
  readonly asOf?: string | undefined
  /** Optional seed candidates (for example workspace documents or pre-selected URLs) included alongside search. */
  readonly seedSources?: readonly Omit<CandidateSource, 'subQuestionId' | 'depth' | 'discoveredVia'>[] | undefined
  /** Optional per-run caps bounded by deployment settings. */
  readonly limits?: DeepResearchRunOverrides | undefined
  /** When `true`, throw `DEEP_RESEARCH_CITATION_FAILED` if citation verification rejects any citation. */
  readonly strictCitations?: boolean | undefined
  /** Stops the research run when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Resolved per-run limits computed explicitly from deployment settings and request overrides. */
export interface DeepResearchRunSpec {
  readonly maxSubQuestions: number
  readonly maxDepth: number
  readonly maxBreadth: number
  readonly maxSourcesPerRun: number
  readonly minIndependentSources: number
  readonly maxClaimsPerSource: number
  readonly maxExcerptChars: number
  readonly maxDocumentChars: number
  readonly timeoutMs: number
  readonly citationSupportThreshold: number
  readonly citationMinKeywordLength: number
  readonly rubricPassScore: number
}

/** Structured cited report returned by {@link DeepResearchService.run}. */
export interface DeepResearchReport {
  /** Minted identifier of this run. */
  readonly runId: ResearchRunId
  /** Original research query. */
  readonly query: string
  /** Optional point-in-time cutoff applied during this run. */
  readonly asOf?: string | undefined
  /** Sub-questions planned and searched in breadth-first order. */
  readonly subQuestions: readonly SubQuestion[]
  /** Deduplicated sources that were read. */
  readonly sources: readonly ReportSourceSummary[]
  /** Claims recorded and verified in `ctx.evidence`. */
  readonly claims: readonly VerifiedClaimSummary[]
  /** Explicit contradictions detected across independent sources. */
  readonly contradictions: readonly ContradictionRecord[]
  /** Structured sections containing cited sentences. */
  readonly sections: readonly ReportSection[]
  /** Rendered Markdown report with inline `[claimId]` citations, contradictions, and source references. */
  readonly markdown: string
  /** Citation verification result across every cited sentence in the report. */
  readonly citationVerification: CitationCheckSummary
  /** Internal cited-report rubric evaluation. */
  readonly rubric: CitedReportRubricResult
  /** Execution statistics. */
  readonly stats: DeepResearchStats
}

/** Call options for {@link DeepResearchService.verifyReportCitations}. */
export interface CitationVerifyCallOptions {
  /** Principal recording the citation verification verdict. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the producing event. */
  readonly session: SessionId
  /** Sequence number of that event. */
  readonly seq: number
  /** Working directory in the Session execution environment. */
  readonly cwd: string
  /** Stops verification when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Metadata descriptor of the deep-research workflow template. */
export interface DeepResearchWorkflowTemplate {
  /** Validated workflow identity and phase list compatible with `ctx.workflowEngine`. */
  readonly meta: WorkflowMeta
  /** Plain-JavaScript workflow script body compatible with `ctx.workflowEngine.start()`. */
  readonly script: string
  /** Default child agent ceiling derived from configuration. */
  readonly maxTotalAgents: number
  /** Default subagent provider derived from configuration. */
  readonly subagentProvider: string
}

/** Arguments passed when instantiating a workflow start request from the deep-research template. */
export interface DeepResearchWorkflowArgs {
  /** Primary research question. */
  readonly query: string
  /** Optional point-in-time cutoff (`YYYY-MM-DD`). */
  readonly asOf?: string | undefined
  /** Optional per-run limit overrides. */
  readonly limits?: DeepResearchRunOverrides | undefined
}

/** Workflow start request minus the live `parent` Agent (caller supplies `parent` when starting on `ctx.workflowEngine`). */
export type DeepResearchWorkflowStartTemplate = Omit<WorkflowStartRequest, 'parent'>

/** The `ctx.deepResearch` service interface. */
export interface DeepResearchService {
  /** Resolved deployment settings. */
  readonly settings: DeepResearchSettings
  /** Reusable workflow template descriptor for `ctx.workflowEngine`. */
  readonly workflowTemplate: DeepResearchWorkflowTemplate

  /**
   * Run the full deep-research pipeline: plan sub-questions, execute breadth-first web and scholar search,
   * read sources, extract claims with verbatim excerpts into `ctx.evidence`, verify against independent sources,
   * mark contradictions, verify citations, and return the structured cited report.
   * @param request - research query, session attribution fields, optional cutoff, and overrides.
   * @returns the structured cited report with evidence claim ids and rubric evaluation.
   * @throws DeepResearchError on invalid input, unavailable backends, timeout, abort, disposal, or strict citation failure.
   */
  run(request: DeepResearchRequest): Promise<DeepResearchReport>

  /**
   * Verify every citation in an existing report through `ctx.verifiers` (`citation` verifier) when mounted,
   * or directly against `ctx.evidence`.
   * @param report - report whose cited sentences should be verified.
   * @param options - recording principal, session, seq, cwd, and optional abort signal.
   * @returns citation verification summary with any rejected findings.
   */
  verifyReportCitations(report: DeepResearchReport, options: CitationVerifyCallOptions): Promise<CitationCheckSummary>

  /**
   * Evaluate a report against the internal cited-report rubric using the configured pass threshold.
   * @param report - report to evaluate.
   * @returns rubric score, per-criterion breakdown, and findings.
   */
  evaluateReport(report: DeepResearchReport): CitedReportRubricResult

  /**
   * Build a `WorkflowStartRequest` template (without `parent`) configured with validated deployment settings.
   * @param args - query, optional cutoff, and optional per-run caps.
   * @returns workflow start payload ready to combine with `parent` and pass to `ctx.workflowEngine.start()`.
   */
  buildWorkflowStartRequest(args: DeepResearchWorkflowArgs): DeepResearchWorkflowStartTemplate
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Deep research workflow service (`@moonweaveai/cantilune-experimental-deep-research`). */
    deepResearch: DeepResearchService
  }
}
