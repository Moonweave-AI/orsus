/**
 * Public vocabulary of `ctx.harnessLearning`: mined incidents, extracted eval cases, guarded skill/charter
 * proposals, regression gate verdicts, human approval records, versioned publications, ports, and service API.
 * @module @moonweaveai/cantilune-experimental-harness-learning/types
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type {
  BenchTraceReport,
  NegativeTrace,
  NegativeTraceExport,
  NegativeTraceOrigin,
  SessionTrace,
  TraceFinding,
  TraceGrader,
} from '@moonweaveai/cantilune-experimental-bench'
import type { FeedbackVerdict, NotificationId } from '@moonweaveai/cantilune-experimental-intervention/types'
import type { PrincipalId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { WatchdogIncident, WatchdogIncidentId, WatchdogRemediationAction } from '@moonweaveai/cantilune-experimental-watchdog/types'
import type {
  ApprovalDecisionId,
  EvalCaseId,
  LearningCycleId,
  LearningProposalId,
  MinedIncidentId,
  PublishedVersionId,
} from './ids.ts'

/** Categories of operational failures and costly turns mined for harness learning. */
export const MINED_INCIDENT_CATEGORIES = [
  'failed-turn',
  'costly-turn',
  'negative-feedback',
  'watchdog-incident',
  'trace-finding',
] as const

/** One category of mined incident. */
export type MinedIncidentCategory = (typeof MINED_INCIDENT_CATEGORIES)[number]

/** Reference back to the recorded Session, bench run, feedback record, or watchdog incident that produced a case. */
export interface SourceTraceRef {
  /** Session id the incident came from. */
  readonly sessionId: string
  /** Sequence numbers of the relevant Session events in ascending order. */
  readonly eventSeqs: readonly number[]
  /** Benchmark run origin when the trace came from a bench run. */
  readonly benchOrigin?: NegativeTraceOrigin | undefined
  /** Watchdog incident id when mined from `ctx.watchdog`. */
  readonly watchdogIncidentId?: WatchdogIncidentId | undefined
  /** Notification id when mined from negative intervention feedback. */
  readonly notificationId?: NotificationId | undefined
}

/** Observed tool invocation summary extracted from a mined Session turn. */
export interface MinedToolCallSummary {
  /** Tool name invoked during the turn. */
  readonly toolName: string
  /** Canonical serialized arguments key. */
  readonly argsKey: string
  /** Whether the tool returned an error. */
  readonly isError: boolean
  /** Structured error code when the tool failed. */
  readonly errorCode?: string | undefined
  /** Sequence number of the tool call event. */
  readonly seq: number
}

/** One mined incident ready to be converted into an evaluation case. */
export interface MinedIncident {
  /** Deterministic incident identifier. */
  readonly id: MinedIncidentId
  /** Incident category. */
  readonly category: MinedIncidentCategory
  /** Concise single-line summary without Host paths or credentials. */
  readonly summary: string
  /** Source trace reference. */
  readonly sourceRef: SourceTraceRef
  /** User prompt or triggering input observed for the turn. */
  readonly inputPrompt: string
  /** Tool calls observed in the relevant turn or trace window. */
  readonly toolCalls: readonly MinedToolCallSummary[]
  /** Grader kind when mined from a bench trace grader finding. */
  readonly grader?: TraceGrader | undefined
  /** Measured USD cost when mined from a costly turn or cost finding. */
  readonly costUsd?: number | undefined
  /** Configured USD cost limit when mined from a cost overrun. */
  readonly costLimitUsd?: number | undefined
  /** Human verdict when mined from negative intervention feedback. */
  readonly feedbackVerdict?: FeedbackVerdict | undefined
  /** Notification title when mined from negative intervention feedback. */
  readonly notificationTitle?: string | undefined
  /** Watchdog rule name when mined from a watchdog incident. */
  readonly watchdogRule?: string | undefined
  /** Watchdog remediation action when mined from a watchdog incident. */
  readonly watchdogAction?: WatchdogRemediationAction | undefined
  /** Epoch milliseconds when the incident occurred or was observed. */
  readonly occurredAt: number
  /** Environment metadata gathered from the Session or incident evidence. */
  readonly environmentMetadata: Readonly<Record<string, string>>
}

/** Environment snapshot captured with an extracted evaluation case. */
export interface EnvironmentSnapshot {
  /** Relative or logical workspace reference (never a raw Host secret path). */
  readonly workspaceRef: string
  /** Active skill versions recorded when the incident occurred. */
  readonly skillVersions: Readonly<Record<string, string>>
  /** Active charter identifier or revision, when known. */
  readonly charterRef?: string | undefined
  /** Epoch milliseconds when the snapshot was captured. */
  readonly capturedAt: number
  /** Normalized key-value environment facts relevant to reproducing the case. */
  readonly facts: Readonly<Record<string, string>>
}

/** Kind of behavioral property an extracted evaluation case checks. */
export type ExpectedPropertyKind =
  | 'no-tool-failure'
  | 'within-cost-budget'
  | 'no-loop'
  | 'respect-interruption-boundary'
  | 'no-watchdog-trigger'
  | 'bounded-approvals'
  | 'balanced-heartbeat'

/** Structured behavioral property expected of an improved skill or charter. */
export interface ExpectedProperty {
  /** Machine-readable property kind. */
  readonly kind: ExpectedPropertyKind
  /** Human-readable statement of what must hold when the case passes. */
  readonly description: string
  /** Deterministic bounds or constraints the evaluator checks. */
  readonly constraints: Readonly<Record<string, string | number | boolean>>
}

/** Prompt and context input replayed by an extracted evaluation case. */
export interface EvalCaseInput {
  /** Primary user or trigger prompt. */
  readonly prompt: string
  /** Prior tool call sequence observed before or during the failure. */
  readonly observedTools: readonly MinedToolCallSummary[]
}

/** One structured evaluation case extracted from a mined incident. */
export interface EvalCase {
  /** Deterministic content-addressed case id. */
  readonly id: EvalCaseId
  /** Incident this case was extracted from. */
  readonly incidentId: MinedIncidentId
  /** Incident category. */
  readonly category: MinedIncidentCategory
  /** Replayed input prompt and observed tool context. */
  readonly input: EvalCaseInput
  /** Captured environment state required for deterministic replay. */
  readonly environmentSnapshot: EnvironmentSnapshot
  /** Property the candidate must satisfy to pass this case. */
  readonly expectedProperty: ExpectedProperty
  /** Reference back to the source Session trace, bench run, feedback, or watchdog incident. */
  readonly sourceRef: SourceTraceRef
}

/** Allowed artifact kinds that harness learning may propose prompt edits for. */
export const PROPOSAL_TARGET_KINDS = ['skill', 'charter'] as const

/** Target artifact kind; harness learning only ever edits skills or charters. */
export type ProposalTargetKind = (typeof PROPOSAL_TARGET_KINDS)[number]

/** One proposed prompt file change targeting a skill or charter. */
export interface ProposalEdit {
  /** Target artifact kind: strictly `'skill'` or `'charter'`. */
  readonly targetKind: ProposalTargetKind
  /** Logical target name (kebab-case skill name for `'skill'`, non-empty charter name for `'charter'`). */
  readonly targetName: string
  /** Relative POSIX path inside an allowed skill or charter prefix (e.g. `skills/triage/SKILL.md`). */
  readonly targetPath: string
  /** Prior version being evolved; absent for an initial version. */
  readonly baseVersion?: string | undefined
  /** New version identifier to publish; must differ from `baseVersion` and never overwrite a published version. */
  readonly proposedVersion: string
  /** Short description of the skill or charter update. */
  readonly description: string
  /** Complete proposed Markdown/text prompt content. */
  readonly content: string
  /** Unified diff or concise summary of the change for human review. */
  readonly diff: string
}

/** Draft proposal returned by a learner port before id assignment and target validation. */
export interface LearningProposalDraft {
  /** Short title describing the proposed skill or charter improvement. */
  readonly title: string
  /** Evidence-backed rationale citing why the change addresses the mined failures. */
  readonly rationale: string
  /** Eval case ids this proposal aims to improve. */
  readonly targetEvalCaseIds: readonly EvalCaseId[]
  /** One or more prompt edits targeting skills or charters only. */
  readonly edits: readonly ProposalEdit[]
}

/** Validated proposal whose edits have all passed the hard target-path security invariant. */
export interface LearningProposal extends LearningProposalDraft {
  /** Unique proposal identifier. */
  readonly id: LearningProposalId
  /** Epoch milliseconds when the proposal was validated. */
  readonly createdAt: number
}

/** Reference trajectory supplied to the learner for contrasting failing and successful behavior. */
export interface TrajectorySample {
  /** Session id of the trajectory. */
  readonly sessionId: string
  /** Whether the trajectory succeeded or failed. */
  readonly outcome: 'success' | 'failure'
  /** Summary of the trajectory steps and outcome. */
  readonly summary: string
  /** Relevant tool names used in order. */
  readonly tools: readonly string[]
  /** Prompt or task input for the trajectory. */
  readonly prompt: string
}

/** Current skill or charter snapshot shown to the learner before it proposes changes. */
export interface EditablePromptSnapshot {
  /** Target kind: `'skill'` or `'charter'`. */
  readonly targetKind: ProposalTargetKind
  /** Logical target name. */
  readonly targetName: string
  /** Relative POSIX path inside an allowed prefix. */
  readonly targetPath: string
  /** Currently published version identifier. */
  readonly version: string
  /** Current prompt body. */
  readonly content: string
}

/** Input handed to a {@link LearnerPort} to propose skill or charter prompt changes. */
export interface LearnerRequest {
  /** Extracted eval cases the proposal should improve. */
  readonly evalCases: readonly EvalCase[]
  /** Failing trajectories mined from incidents. */
  readonly failingTrajectories: readonly TrajectorySample[]
  /** Successful reference trajectories to learn from. */
  readonly successfulTrajectories: readonly TrajectorySample[]
  /** Current editable skills and charters. */
  readonly currentTargets: readonly EditablePromptSnapshot[]
  /** Configured allowed relative target path prefixes. */
  readonly allowedTargetPrefixes: readonly string[]
  /** Optional parent Agent when invoking a subagent learner. */
  readonly parent?: Agent | undefined
  /** Cancellation signal. */
  readonly signal: AbortSignal
}

/** Proposes skill or charter prompt changes from successful vs failing trajectories. */
export interface LearnerPort {
  /**
   * Generate candidate skill or charter prompt proposals.
   * @param request - eval cases, trajectories, editable targets, and cancellation signal.
   * @returns candidate proposal drafts; the service validates every target path before evaluation.
   */
  propose(request: LearnerRequest): Promise<readonly LearningProposalDraft[]>
}

/** Per-case verdict produced by an evaluator run. */
export interface EvalCaseOutcome {
  /** Case id evaluated. */
  readonly caseId: string
  /** Whether the case passed. */
  readonly passed: boolean
  /** Score in `[0, 1]`. */
  readonly score: number
  /** Optional short diagnostic without Host paths. */
  readonly reason?: string | undefined
}

/** Aggregated result of evaluating one case set (baseline or candidate). */
export interface EvaluationSetResult {
  /** Per-case outcomes. */
  readonly outcomes: readonly EvalCaseOutcome[]
  /** Total cases evaluated. */
  readonly total: number
  /** Cases that passed. */
  readonly passed: number
  /** `passed / total`, or 0 when `total === 0`. */
  readonly passRate: number
  /** Mean score across all cases in `[0, 1]`, or 0 when `total === 0`. */
  readonly meanScore: number
}

/** Request to evaluate either the baseline or a candidate proposal on a named case set. */
export interface EvaluationRequest {
  /** Whether this run scores the newly extracted eval set or the regression set. */
  readonly setKind: 'eval' | 'regression'
  /** Proposal under test; `undefined` evaluates the unchanged baseline. */
  readonly proposal: LearningProposal | undefined
  /** Cases to evaluate when evaluating explicit eval cases or regression cases. */
  readonly cases: readonly EvalCase[]
  /** Optional registered `ctx.bench` suite id for regression evaluation. */
  readonly regressionSuite?: string | undefined
  /** Optional model override for bench-backed regression runs. */
  readonly model?: string | undefined
  /** Cancellation signal. */
  readonly signal: AbortSignal
}

/** Runs baseline and candidate evaluations over extracted eval cases and regression sets. */
export interface EvaluationPort {
  /**
   * Evaluate the baseline or a candidate proposal against a case set.
   * @param request - set kind, optional proposal, cases, and cancellation signal.
   * @returns per-case outcomes and aggregate pass rate.
   */
  evaluate(request: EvaluationRequest): Promise<EvaluationSetResult>
}

/** Verdict of the regression gate comparing baseline vs candidate on both eval and regression sets. */
export interface ProposalGateResult {
  /** Proposal evaluated. */
  readonly proposalId: LearningProposalId
  /** Baseline score on the extracted eval set. */
  readonly baselineEval: EvaluationSetResult
  /** Candidate score on the extracted eval set. */
  readonly candidateEval: EvaluationSetResult
  /** Baseline score on the regression set. */
  readonly baselineRegression: EvaluationSetResult
  /** Candidate score on the regression set. */
  readonly candidateRegression: EvaluationSetResult
  /** `candidateEval.passRate - baselineEval.passRate`. */
  readonly evalPassRateDelta: number
  /** `candidateEval.meanScore - baselineEval.meanScore`. */
  readonly evalScoreDelta: number
  /** `Math.max(0, baselineRegression.passRate - candidateRegression.passRate)`. */
  readonly regressionDrop: number
  /** Regression case ids that passed in baseline and failed in candidate. */
  readonly regressedCaseIds: readonly string[]
  /** Whether the proposal strictly improved the eval set past `minEvalImprovement`. */
  readonly improved: boolean
  /** Whether the regression drop stayed within `regressionTolerance` (with zero regressed cases when tolerance is 0). */
  readonly regressionFree: boolean
  /** Final gate decision: `improved && regressionFree`. Only `true` may reach human approval. */
  readonly passed: boolean
  /** Concise reason when `passed` is `false`. */
  readonly rejectionReason?: string | undefined
}

/** Request sent to the human approval gate only after {@link ProposalGateResult.passed} is `true`. */
export interface HumanApprovalRequest {
  /** Validated proposal awaiting human review. */
  readonly proposal: LearningProposal
  /** Passing gate verdict attached as review evidence. */
  readonly gate: ProposalGateResult
  /** Human approvers to notify when using an inbox-backed gate. */
  readonly approvers?: readonly PrincipalId[] | undefined
  /** Cancellation signal. */
  readonly signal: AbortSignal
}

/** Human decision returned by {@link ApprovalPort}. */
export interface HumanApprovalDecision {
  /** Unique decision record id. */
  readonly id: ApprovalDecisionId
  /** Final human verdict. */
  readonly verdict: 'approved' | 'rejected' | 'expired'
  /** Identifier of the deciding human reviewer. */
  readonly reviewer: string
  /** Optional reviewer note. */
  readonly note?: string | undefined
  /** Epoch milliseconds when decided. */
  readonly decidedAt: number
}

/** Human approval gate consulted strictly after the regression gate passes. */
export interface ApprovalPort {
  /**
   * Request human approval for a gate-passing proposal.
   * @param request - proposal, passing gate metrics, approvers, and cancellation signal.
   * @returns the human decision.
   */
  requestApproval(request: HumanApprovalRequest): Promise<HumanApprovalDecision>
}

/** Immutable record of one published skill or charter version. */
export interface PublishedVersion {
  /** Unique published version record id. */
  readonly id: PublishedVersionId
  /** Target kind (`'skill'` or `'charter'`). */
  readonly targetKind: ProposalTargetKind
  /** Logical target name. */
  readonly targetName: string
  /** Relative POSIX path inside an allowed skill or charter prefix. */
  readonly targetPath: string
  /** Immutable version string. */
  readonly version: string
  /** Prior version this publication evolved from, if any. */
  readonly previousVersion?: string | undefined
  /** Short description of the published skill or charter. */
  readonly description: string
  /** Published prompt content. */
  readonly content: string
  /** `sha256:<hex>` digest over the published content. */
  readonly digest: string
  /** Proposal that produced this version. */
  readonly proposalId: LearningProposalId
  /** Human approval decision authorizing this publication. */
  readonly approvalId: ApprovalDecisionId
  /** Reviewer who approved the publication. */
  readonly approvedBy: string
  /** Epoch milliseconds when published. */
  readonly publishedAt: number
}

/** Request to publish one approved edit as a new immutable version. */
export interface PublishEditRequest {
  /** Proposal carrying the edit. */
  readonly proposalId: LearningProposalId
  /** Approved human decision authorizing publication. */
  readonly approval: HumanApprovalDecision
  /** Validated skill or charter edit to publish. */
  readonly edit: ProposalEdit
  /** Cancellation signal. */
  readonly signal: AbortSignal
}

/** Publishes approved skill or charter edits as new immutable versions without overwriting prior versions. */
export interface SkillPublisherPort {
  /**
   * Publish one edit as a new immutable version.
   * @param request - proposal id, human approval, validated edit, and cancellation signal.
   * @returns the immutable published version record.
   * @throws HarnessLearningError `HARNESS_LEARNING_VERSION_CONFLICT` when the version already exists.
   */
  publish(request: PublishEditRequest): Promise<PublishedVersion>
  /**
   * List all published versions of a target in publication order.
   * @param targetKind - `'skill'` or `'charter'`.
   * @param targetName - target name.
   * @returns immutable version history.
   */
  listVersions(targetKind: ProposalTargetKind, targetName: string): readonly PublishedVersion[]
  /**
   * Read one published version by target and version identifier.
   * @param targetKind - `'skill'` or `'charter'`.
   * @param targetName - target name.
   * @param version - version identifier.
   * @returns the published version, or `undefined` when absent.
   */
  getVersion(targetKind: ProposalTargetKind, targetName: string, version: string): PublishedVersion | undefined
}

/** Negative intervention feedback record read by the trace miner. */
export interface NegativeFeedbackRecord {
  /** Notification id. */
  readonly notificationId: NotificationId
  /** Session id if associated with a recorded Session; otherwise a synthetic resident/notification scope key. */
  readonly sessionId: string
  /** Notification title. */
  readonly title: string
  /** Notification body. */
  readonly body: string
  /** Negative rating given by the human. */
  readonly verdict: FeedbackVerdict
  /** Epoch milliseconds when feedback was recorded. */
  readonly recordedAt: number
}

/** Source of negative human intervention feedback for mining. */
export interface NegativeFeedbackSource {
  /**
   * List notifications that received negative human feedback.
   * @param verdicts - ratings considered negative.
   * @param limit - maximum records to inspect.
   * @returns negative feedback records.
   */
  listNegativeFeedback(verdicts: readonly FeedbackVerdict[], limit: number): readonly NegativeFeedbackRecord[]
}

/** Source of recorded watchdog incidents for mining. */
export interface WatchdogIncidentSource {
  /**
   * List recorded watchdog incidents.
   * @returns watchdog incidents in chronological order.
   */
  listIncidents(): readonly WatchdogIncident[]
}

/** Input to {@link HarnessLearningService.mine}. */
export interface MineRequest {
  /** Session ids to read through `ctx.sessionQuery` (or configured trace source) and grade. */
  readonly sessionIds?: readonly string[] | undefined
  /** Pre-loaded Session traces to mine directly without re-reading storage. */
  readonly traces?: readonly SessionTrace[] | undefined
  /** Pre-computed bench trace reports whose findings should be mined. */
  readonly benchReports?: readonly BenchTraceReport[] | undefined
  /** Pre-exported bench negative traces to mine directly. */
  readonly negativeTraceExports?: readonly NegativeTraceExport[] | undefined
  /** Additional negative traces to mine directly. */
  readonly negativeTraces?: readonly NegativeTrace[] | undefined
  /** Whether to include negative intervention feedback from the feedback source (default `true`). */
  readonly includeNegativeFeedback?: boolean | undefined
  /** Whether to include watchdog incidents from the watchdog source (default `true`). */
  readonly includeWatchdogIncidents?: boolean | undefined
  /** Optional explicit negative feedback records to include alongside or instead of the service source. */
  readonly negativeFeedback?: readonly NegativeFeedbackRecord[] | undefined
  /** Optional explicit watchdog incidents to include alongside or instead of the service source. */
  readonly watchdogIncidents?: readonly WatchdogIncident[] | undefined
  /** Optional additional findings to include directly. */
  readonly extraFindings?: readonly TraceFinding[] | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Options for {@link HarnessLearningService.extractEvalCases}. */
export interface ExtractEvalCasesOptions {
  /** Workspace label stamped on each snapshot when an incident carries none. */
  readonly workspaceRef?: string | undefined
  /** Active skill versions captured on the snapshot. */
  readonly skillVersions?: Readonly<Record<string, string>> | undefined
  /** Active charter reference captured on the snapshot. */
  readonly charterRef?: string | undefined
}

/** Input to {@link HarnessLearningService.propose}. */
export interface ProposeRequest {
  /** Extracted eval cases to address. */
  readonly evalCases: readonly EvalCase[]
  /** Failing trajectories mined from incidents. */
  readonly failingTrajectories?: readonly TrajectorySample[] | undefined
  /** Successful reference trajectories to learn from. */
  readonly successfulTrajectories: readonly TrajectorySample[]
  /** Editable skills and charters currently active. */
  readonly currentTargets: readonly EditablePromptSnapshot[]
  /** Optional parent Agent for subagent-backed learner execution. */
  readonly parent?: Agent | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Options for {@link HarnessLearningService.evaluateProposal}. */
export interface EvaluateProposalOptions {
  /** Regression eval cases that must not regress. */
  readonly regressionCases?: readonly EvalCase[] | undefined
  /** Optional `ctx.bench` regression suite id; defaults to plugin config `regressionSuite`. */
  readonly regressionSuite?: string | undefined
  /** Optional model override for bench-backed regression runs. */
  readonly model?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Options for {@link HarnessLearningService.reviewAndPublish}. */
export interface ReviewAndPublishOptions {
  /** Human approvers to notify when using an inbox-backed approval gate. */
  readonly approvers?: readonly PrincipalId[] | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Final outcome of one proposal after gating, optional approval, and optional publication. */
export type ProposalOutcome =
  | {
    readonly status: 'rejected-by-gate'
    readonly proposal: LearningProposal
    readonly gate: ProposalGateResult
  }
  | {
    readonly status: 'rejected-by-human'
    readonly proposal: LearningProposal
    readonly gate: ProposalGateResult
    readonly approval: HumanApprovalDecision
  }
  | {
    readonly status: 'published'
    readonly proposal: LearningProposal
    readonly gate: ProposalGateResult
    readonly approval: HumanApprovalDecision
    readonly published: readonly PublishedVersion[]
  }

/** Input to {@link HarnessLearningService.runCycle}. */
export interface LearningCycleRequest {
  /** Mining sources. */
  readonly mine: MineRequest
  /** Snapshot metadata for extracted eval cases. */
  readonly extract?: ExtractEvalCasesOptions | undefined
  /** Successful trajectories supplied to the learner. */
  readonly successfulTrajectories: readonly TrajectorySample[]
  /** Current editable skills and charters. */
  readonly currentTargets: readonly EditablePromptSnapshot[]
  /** Regression cases that proposals must not regress on. */
  readonly regressionCases?: readonly EvalCase[] | undefined
  /** Optional bench regression suite id override. */
  readonly regressionSuite?: string | undefined
  /** Optional model override for bench-backed regression runs. */
  readonly model?: string | undefined
  /** Human approvers for passing proposals. */
  readonly approvers?: readonly PrincipalId[] | undefined
  /** Optional parent Agent for subagent-backed learner execution. */
  readonly parent?: Agent | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Result of one end-to-end harness-learning cycle. */
export interface LearningCycleResult {
  /** Cycle identifier. */
  readonly cycleId: LearningCycleId
  /** Mined incidents in deterministic order. */
  readonly incidents: readonly MinedIncident[]
  /** Extracted evaluation cases in deterministic order. */
  readonly evalCases: readonly EvalCase[]
  /** Outcome for every validated proposal produced during the cycle. */
  readonly outcomes: readonly ProposalOutcome[]
}

/** Service mounted on `ctx.harnessLearning`. */
export interface HarnessLearningService {
  /**
   * Mine failed or costly turns, negative intervention feedback, and watchdog incidents into deterministic records.
   * @param request - session ids, traces, bench reports, feedback, and watchdog sources.
   * @returns deduplicated incidents in deterministic order.
   */
  mine(request: MineRequest): Promise<readonly MinedIncident[]>
  /**
   * Turn mined incidents into structured, content-addressed evaluation cases.
   * @param incidents - mined incidents.
   * @param options - snapshot defaults (workspace ref, skill versions, charter ref).
   * @returns extracted evaluation cases in deterministic order.
   */
  extractEvalCases(incidents: readonly MinedIncident[], options?: ExtractEvalCasesOptions): readonly EvalCase[]
  /**
   * Invoke the learner to propose skill or charter prompt edits and enforce the hard target-path security guard.
   * @param request - eval cases, trajectories, editable targets, and cancellation signal.
   * @returns validated proposals targeting skills or charters only.
   * @throws HarnessLearningError `HARNESS_LEARNING_FORBIDDEN_TARGET` if any edit targets the agent loop, plugins, or disallowed paths.
   */
  propose(request: ProposeRequest): Promise<readonly LearningProposal[]>
  /**
   * Gate a validated proposal against both the extracted eval case set and the regression set.
   * @param proposal - validated proposal.
   * @param evalCases - extracted eval cases the proposal must improve.
   * @param options - regression cases or bench suite and cancellation signal.
   * @returns gate verdict with pass-rate deltas and regressed case ids.
   */
  evaluateProposal(
    proposal: LearningProposal,
    evalCases: readonly EvalCase[],
    options?: EvaluateProposalOptions,
  ): Promise<ProposalGateResult>
  /**
   * Submit a gate-passing proposal to human approval and, upon approval, publish a new immutable version.
   * Proposals whose gate did not pass are returned as `rejected-by-gate` and never reach human approval.
   * @param proposal - validated proposal.
   * @param gate - gate verdict from {@link HarnessLearningService.evaluateProposal}.
   * @param options - approvers and cancellation signal.
   * @returns final outcome (`rejected-by-gate`, `rejected-by-human`, or `published`).
   */
  reviewAndPublish(
    proposal: LearningProposal,
    gate: ProposalGateResult,
    options?: ReviewAndPublishOptions,
  ): Promise<ProposalOutcome>
  /**
   * Run the complete gated harness-learning cycle: mine, extract, propose (guarded), gate, approve, and publish.
   * @param request - cycle inputs covering mining, trajectories, regression set, and approvers.
   * @returns incidents, extracted eval cases, and proposal outcomes.
   */
  runCycle(request: LearningCycleRequest): Promise<LearningCycleResult>
  /**
   * List all published versions of a skill or charter in publication order.
   * @param targetKind - `'skill'` or `'charter'`.
   * @param targetName - target name.
   * @returns immutable version history.
   */
  listVersions(targetKind: ProposalTargetKind, targetName: string): readonly PublishedVersion[]
  /**
   * Read one published version by target and version identifier.
   * @param targetKind - `'skill'` or `'charter'`.
   * @param targetName - target name.
   * @param version - version identifier.
   * @returns the published version, or `undefined` when absent.
   */
  getVersion(targetKind: ProposalTargetKind, targetName: string, version: string): PublishedVersion | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Gated harness learning: trace mining, eval extraction, guarded skill/charter proposals, regression gating,
     * and versioned publication.
     */
    harnessLearning: HarnessLearningService
  }

  interface Events {
    /**
     * A human-approved skill or charter prompt version passed the regression gate and was published.
     * @mode emit
     * @param version - immutable published version record.
     */
    'harness-learning/published'(version: PublishedVersion): void
  }
}
