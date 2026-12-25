/**
 * `ctx.harnessLearning` implementation: orchestrates trace mining, eval case extraction, guarded skill/charter
 * proposal generation, regression gating, human approval gating, immutable versioned publication, and clean
 * disposal.
 * @module @moonweaveai/orsus-experimental-harness-learning/service
 */

import type { TraceGradeSources, TraceSessionSource } from '@moonweaveai/orsus-experimental-bench'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { HarnessLearningError } from './errors.ts'
import { extractEvalCasesFromIncidents } from './extractor.ts'
import { evaluateProposalGate } from './gate.ts'
import { assertProposalEditAllowed, validateProposalDraft } from './guard.ts'
import { LearningCycleId, LearningProposalId } from './ids.ts'
import { mineIncidents, type MinerRuntime } from './miner.ts'
import type { HarnessLearningSettings } from './settings.ts'
import type {
  ApprovalPort,
  EvalCase,
  EvaluateProposalOptions,
  EvaluationPort,
  ExtractEvalCasesOptions,
  HarnessLearningService,
  HumanApprovalDecision,
  LearnerPort,
  LearningCycleRequest,
  LearningCycleResult,
  LearningProposal,
  MineRequest,
  MinedIncident,
  NegativeFeedbackSource,
  ProposalGateResult,
  ProposalOutcome,
  ProposalTargetKind,
  ProposeRequest,
  PublishedVersion,
  ReviewAndPublishOptions,
  SkillPublisherPort,
  TrajectorySample,
  WatchdogIncidentSource,
} from './types.ts'

/** Same-process dependencies of {@link HarnessLearningServiceImpl}. */
export interface HarnessLearningServiceOptions {
  /** Resolved plugin settings. */
  readonly settings: HarnessLearningSettings
  /** Optional lazy trace reader over `ctx.sessionQuery`. */
  readonly traceSource?: (() => TraceSessionSource | undefined) | undefined
  /** Optional trace grader sources (media spend, notification feedback, approval classifier). */
  readonly gradeSources?: (() => TraceGradeSources) | undefined
  /** Optional negative feedback source over `ctx.intervention`. */
  readonly feedbackSource?: (() => NegativeFeedbackSource | undefined) | undefined
  /** Optional watchdog incident source over `ctx.watchdog`. */
  readonly watchdogSource?: (() => WatchdogIncidentSource | undefined) | undefined
  /** Learner port proposing skill or charter edits. */
  readonly learner: LearnerPort
  /** Evaluation port scoring both the extracted eval set and regression set. */
  readonly evaluator: EvaluationPort
  /** Human approval gate consulted strictly after the regression gate passes. */
  readonly approval: ApprovalPort
  /** Versioned publisher persisting approved skill/charter edits without overwriting prior versions. */
  readonly publisher: SkillPublisherPort
  /** Optional notification callback invoked whenever a new version is published. */
  readonly onPublished?: ((version: PublishedVersion) => void) | undefined
  /** Clock stamping proposals and cycles; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Optional cleanup callback invoked during {@link HarnessLearningServiceImpl.dispose}. */
  readonly onDispose?: (() => void) | undefined
}

function trajectoriesFromIncidents(incidents: readonly MinedIncident[]): readonly TrajectorySample[] {
  return incidents.map(incident => ({
    sessionId: incident.sourceRef.sessionId,
    outcome: 'failure' as const,
    summary: incident.summary,
    tools: incident.toolCalls.map(call => call.toolName),
    prompt: incident.inputPrompt,
  }))
}

/** Implementation behind `ctx.harnessLearning`. */
export class HarnessLearningServiceImpl implements HarnessLearningService {
  private readonly disposal = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()
  private readonly clock: Clock

  /**
   * @param options - settings, ports, publisher, and lifecycle callbacks.
   */
  constructor(private readonly options: HarnessLearningServiceOptions) {
    this.clock = options.clock ?? systemClock
  }

  mine(request: MineRequest): Promise<readonly MinedIncident[]> {
    return this.track(request.signal, signal => mineIncidents(request, this.minerRuntime(signal)))
  }

  extractEvalCases(incidents: readonly MinedIncident[], options: ExtractEvalCasesOptions = {}): readonly EvalCase[] {
    this.assertOpen()
    return extractEvalCasesFromIncidents(incidents, options, this.options.settings.maxEvalCases)
  }

  propose(request: ProposeRequest): Promise<readonly LearningProposal[]> {
    return this.track(request.signal, async (signal) => {
      if (request.evalCases.length === 0) {
        throw new HarnessLearningError('harness-learning: propose requires at least one eval case', 'HARNESS_LEARNING_INVALID_INPUT')
      }
      const drafts = await this.options.learner.propose({
        evalCases: request.evalCases,
        failingTrajectories: request.failingTrajectories ?? [],
        successfulTrajectories: request.successfulTrajectories,
        currentTargets: request.currentTargets,
        allowedTargetPrefixes: this.options.settings.allowedTargetPrefixes,
        parent: request.parent,
        signal,
      })
      if (signal.aborted) {
        throw new HarnessLearningError('harness-learning proposal generation was aborted', 'HARNESS_LEARNING_ABORTED')
      }
      const createdAt = this.clock.now().getTime()
      return drafts.map((raw): LearningProposal => {
        const validated = validateProposalDraft(raw, this.options.settings.allowedTargetPrefixes)
        return {
          ...validated,
          id: LearningProposalId(`prop-${randomUUID()}`),
          createdAt,
        }
      })
    })
  }

  evaluateProposal(
    proposal: LearningProposal,
    evalCases: readonly EvalCase[],
    options: EvaluateProposalOptions = {},
  ): Promise<ProposalGateResult> {
    return this.track(options.signal, async (signal) => {
      // Defense in depth: re-enforce the hard target invariant before spending any evaluation budget.
      for (const edit of proposal.edits) {
        assertProposalEditAllowed(edit, this.options.settings.allowedTargetPrefixes)
      }
      return await evaluateProposalGate(
        proposal,
        evalCases,
        options,
        this.options.evaluator,
        this.options.settings,
        signal,
      )
    })
  }

  reviewAndPublish(
    proposal: LearningProposal,
    gate: ProposalGateResult,
    options: ReviewAndPublishOptions = {},
  ): Promise<ProposalOutcome> {
    return this.track(options.signal, async (signal) => {
      if (gate.proposalId !== proposal.id) {
        throw new HarnessLearningError(
          `harness-learning: gate result for "${gate.proposalId}" does not match proposal "${proposal.id}"`,
          'HARNESS_LEARNING_INVALID_INPUT',
        )
      }
      // Defense in depth: verify every edit target before approval or publication.
      for (const edit of proposal.edits) {
        assertProposalEditAllowed(edit, this.options.settings.allowedTargetPrefixes)
      }
      // Hard gate invariant: regressing or non-improving proposals never reach human approval.
      if (!gate.passed) {
        return { status: 'rejected-by-gate', proposal, gate }
      }
      const approval = await this.options.approval.requestApproval({
        proposal,
        gate,
        approvers: options.approvers,
        signal,
      })
      if (signal.aborted) {
        throw new HarnessLearningError('harness-learning approval was aborted', 'HARNESS_LEARNING_ABORTED')
      }
      if (approval.verdict !== 'approved') {
        return { status: 'rejected-by-human', proposal, gate, approval }
      }
      const published = await this.publishEdits(proposal, approval, signal)
      return { status: 'published', proposal, gate, approval, published }
    })
  }

  runCycle(request: LearningCycleRequest): Promise<LearningCycleResult> {
    return this.track(request.signal, async (signal) => {
      const cycleId = LearningCycleId(`cycle-${randomUUID()}`)
      const incidents = await mineIncidents(request.mine, this.minerRuntime(signal))
      const evalCases = extractEvalCasesFromIncidents(incidents, request.extract ?? {}, this.options.settings.maxEvalCases)
      if (evalCases.length === 0) {
        return { cycleId, incidents, evalCases, outcomes: [] }
      }
      const drafts = await this.options.learner.propose({
        evalCases,
        failingTrajectories: trajectoriesFromIncidents(incidents),
        successfulTrajectories: request.successfulTrajectories,
        currentTargets: request.currentTargets,
        allowedTargetPrefixes: this.options.settings.allowedTargetPrefixes,
        parent: request.parent,
        signal,
      })
      if (signal.aborted) {
        throw new HarnessLearningError('harness-learning cycle was aborted', 'HARNESS_LEARNING_ABORTED')
      }
      const createdAt = this.clock.now().getTime()
      const proposals = drafts.map((raw): LearningProposal => {
        const validated = validateProposalDraft(raw, this.options.settings.allowedTargetPrefixes)
        return { ...validated, id: LearningProposalId(`prop-${randomUUID()}`), createdAt }
      })

      const outcomes: ProposalOutcome[] = []
      for (const proposal of proposals) {
        const gate = await evaluateProposalGate(
          proposal,
          evalCases,
          {
            regressionCases: request.regressionCases,
            regressionSuite: request.regressionSuite,
            model: request.model,
            signal,
          },
          this.options.evaluator,
          this.options.settings,
          signal,
        )
        if (!gate.passed) {
          outcomes.push({ status: 'rejected-by-gate', proposal, gate })
          continue
        }
        const approval = await this.options.approval.requestApproval({
          proposal,
          gate,
          approvers: request.approvers,
          signal,
        })
        if (approval.verdict !== 'approved') {
          outcomes.push({ status: 'rejected-by-human', proposal, gate, approval })
          continue
        }
        const published = await this.publishEdits(proposal, approval, signal)
        outcomes.push({ status: 'published', proposal, gate, approval, published })
      }
      return { cycleId, incidents, evalCases, outcomes }
    })
  }

  listVersions(targetKind: ProposalTargetKind, targetName: string): readonly PublishedVersion[] {
    this.assertOpen()
    return this.options.publisher.listVersions(targetKind, targetName)
  }

  getVersion(targetKind: ProposalTargetKind, targetName: string, version: string): PublishedVersion | undefined {
    this.assertOpen()
    return this.options.publisher.getVersion(targetKind, targetName, version)
  }

  /**
   * Abort in-flight learning work, wait for settlement, release owned resources, and refuse subsequent calls.
   * @returns resolution once all in-flight operations have settled.
   */
  async dispose(): Promise<void> {
    this.disposal.abort()
    await Promise.allSettled([...this.inFlight])
    this.options.onDispose?.()
  }

  /**
   * Bind the miner to the current trace, grade, feedback, and watchdog sources and the mining settings.
   * @param signal - cancellation signal of the calling operation.
   * @returns the miner runtime; each source getter runs once per call.
   */
  private minerRuntime(signal: AbortSignal): MinerRuntime {
    return {
      traceSource: this.options.traceSource?.(),
      gradeSources: this.options.gradeSources?.(),
      feedbackSource: this.options.feedbackSource?.(),
      watchdogSource: this.options.watchdogSource?.(),
      traceThresholds: this.options.settings.traceThresholds,
      maxMinedIncidents: this.options.settings.maxMinedIncidents,
      feedbackLookupLimit: this.options.settings.feedbackLookupLimit,
      signal,
    }
  }

  /**
   * Publish every edit of an approved proposal in order, notifying `onPublished` after each version.
   * @param proposal - the approved proposal.
   * @param approval - the human approval of the proposal.
   * @param signal - cancellation signal of the calling operation.
   * @returns the published versions in edit order; a failed publish rejects and leaves earlier versions published.
   */
  private async publishEdits(
    proposal: LearningProposal,
    approval: HumanApprovalDecision,
    signal: AbortSignal,
  ): Promise<PublishedVersion[]> {
    const published: PublishedVersion[] = []
    for (const edit of proposal.edits) {
      const version = await this.options.publisher.publish({
        proposalId: proposal.id,
        approval,
        edit,
        signal,
      })
      published.push(version)
      this.options.onPublished?.(version)
    }
    return published
  }

  private assertOpen(): void {
    if (this.disposal.signal.aborted) {
      throw new HarnessLearningError('the harness-learning service is closed', 'HARNESS_LEARNING_CLOSED')
    }
  }

  private track<T>(callerSignal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.disposal.signal.aborted) {
      return Promise.reject(new HarnessLearningError('the harness-learning service is closed', 'HARNESS_LEARNING_CLOSED'))
    }
    const signal = callerSignal === undefined ? this.disposal.signal : AbortSignal.any([callerSignal, this.disposal.signal])
    const promise = run(signal)
    this.inFlight.add(promise)
    const forget = (): void => {
      this.inFlight.delete(promise)
    }
    promise.then(forget, forget)
    return promise
  }
}
