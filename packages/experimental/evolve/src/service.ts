/**
 * `ctx.evolve`: evaluator-guided program evolution engine with environment-persisted MAP-Elites
 * population store, deterministic measurement harness, hard budget enforcement, and evidence lineage recording.
 * @module @moonweaveai/cantilune-experimental-evolve/service
 */

import { hashContent, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { VerifierService } from '@moonweaveai/cantilune-experimental-verify'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { EvolveError } from './errors.ts'
import {
  recordCandidateEvidence,
  recordRunVerdictClaim,
  resolveReproducibility,
} from './evidence-recorder.ts'
import { candidateIdOf, evolutionRunIdOf, type CandidateId } from './ids.ts'
import {
  computeCompositeScore,
  measureCandidate,
  validateEvaluatorSpec,
} from './measure.ts'
import { applyCandidatePatch } from './patch.ts'
import { defaultFeatureDescriptor, PopulationStore } from './population.ts'
import { proposalSchema, type FilePort, type ProcessPort, type ProposerPort } from './ports.ts'
import { validateRelativeEnvironmentPath, type EvolveSettings } from './settings.ts'
import type {
  BudgetOverrides,
  CandidateRecord,
  EvaluatorSpec,
  EvolveResult,
  EvolveRunRequest,
  EvolveService,
  EvolveStopReason,
  MeasureOptions,
  MeasurementReport,
  PopulationSnapshot,
} from './types.ts'

/** Same-process dependencies of {@link EvolveServiceImpl}. */
export interface EvolveServiceOptions {
  /** Evidence ledger recording runs, lineage, and improvement verdicts. */
  readonly evidence: EvidenceService
  /** Optional lookup for `ctx.verifiers` when mounted. */
  readonly verifiers?: (() => VerifierService | undefined) | undefined
  /** Validated deployment settings. */
  readonly settings: EvolveSettings
  /** Process runner inside the Session's environment. */
  readonly process: ProcessPort
  /** File store inside the Session's environment. */
  readonly files: FilePort
  /** Default diff proposer port. */
  readonly proposer: ProposerPort
  /** Clock stamping run and candidate timestamps. */
  readonly clock: Clock
}

interface EffectiveBudget {
  readonly maxGenerations: number
  readonly maxEvaluations: number
  readonly maxCostUsd: number
}

function resolveEffectiveBudget(settings: EvolveSettings, overrides?: BudgetOverrides): EffectiveBudget {
  if (overrides === undefined) {
    return {
      maxGenerations: settings.maxGenerations,
      maxEvaluations: settings.maxEvaluations,
      maxCostUsd: settings.maxCostUsd,
    }
  }
  const maxGenerations = overrides.maxGenerations ?? settings.maxGenerations
  const maxEvaluations = overrides.maxEvaluations ?? settings.maxEvaluations
  const maxCostUsd = overrides.maxCostUsd ?? settings.maxCostUsd

  if (!Number.isInteger(maxGenerations) || maxGenerations < 1 || maxGenerations > settings.maxGenerations) {
    throw new EvolveError(`budget.maxGenerations must be an integer in [1, ${settings.maxGenerations}]`, 'EVOLVE_OPTIONS_INVALID')
  }
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 1 || maxEvaluations > settings.maxEvaluations) {
    throw new EvolveError(`budget.maxEvaluations must be an integer in [1, ${settings.maxEvaluations}]`, 'EVOLVE_OPTIONS_INVALID')
  }
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0 || maxCostUsd > settings.maxCostUsd) {
    throw new EvolveError(`budget.maxCostUsd must be within (0, ${settings.maxCostUsd}]`, 'EVOLVE_OPTIONS_INVALID')
  }
  return { maxGenerations, maxEvaluations, maxCostUsd }
}

function validateRunRequest(request: EvolveRunRequest): string {
  if (request.objective.trim().length === 0) {
    throw new EvolveError('request.objective must be non-empty', 'EVOLVE_OPTIONS_INVALID')
  }
  if (request.cwd.trim().length === 0) {
    throw new EvolveError('request.cwd must name a working directory inside the environment', 'EVOLVE_OPTIONS_INVALID')
  }
  let targetPath: string
  try {
    targetPath = validateRelativeEnvironmentPath('targetPath', request.targetPath)
  } catch (cause) {
    throw new EvolveError(cause instanceof Error ? cause.message : 'invalid targetPath', 'EVOLVE_OPTIONS_INVALID', { cause })
  }
  if (!Number.isInteger(request.evidence.seq) || request.evidence.seq < 0) {
    throw new EvolveError('request.evidence.seq must be a non-negative integer', 'EVOLVE_OPTIONS_INVALID')
  }
  validateEvaluatorSpec(request.evaluator)
  return targetPath
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new EvolveError('evolution was aborted', 'EVOLVE_ABORTED')
}

/** Evolution engine service implementation behind `ctx.evolve`. */
export class EvolveServiceImpl implements EvolveService {
  private readonly disposal = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()

  /**
   * @param options - ledger, optional verifier lookup, settings, environment ports, and clock.
   */
  constructor(private readonly options: EvolveServiceOptions) {}

  run(request: EvolveRunRequest): Promise<EvolveResult> {
    return this.track(() => this.executeRun(request))
  }

  measure(evaluator: EvaluatorSpec, options: MeasureOptions): Promise<MeasurementReport> {
    return this.track(() => {
      if (options.cwd.trim().length === 0) {
        return Promise.reject(new EvolveError('options.cwd must name a working directory inside the environment', 'EVOLVE_OPTIONS_INVALID'))
      }
      const signal = this.combineSignal(options.signal)
      return measureCandidate(evaluator, options.cwd, signal, {
        measure: this.options.settings.measure,
        processTimeoutMs: this.options.settings.processTimeoutMs,
        process: this.options.process,
        files: this.options.files,
        clock: this.options.clock,
      })
    })
  }

  loadPopulation(cwd: string, signal?: AbortSignal): Promise<PopulationSnapshot | undefined> {
    return this.track(async () => {
      if (cwd.trim().length === 0) {
        throw new EvolveError('cwd must name a working directory inside the environment', 'EVOLVE_OPTIONS_INVALID')
      }
      const combined = this.combineSignal(signal)
      const raw = await this.options.files.readTextOptional(this.options.settings.populationPath, cwd, combined)
      if (raw === undefined) return undefined
      const store = await PopulationStore.load(
        this.options.files,
        this.options.settings.populationPath,
        cwd,
        combined,
        this.populationOptions(),
      )
      return store.toSnapshot()
    })
  }

  /**
   * Abort all in-flight evolution runs and measurements, wait for them to settle, and refuse later calls.
   * @returns resolution once no operation is running.
   */
  async dispose(): Promise<void> {
    this.disposal.abort()
    await Promise.allSettled([...this.inFlight])
  }

  private track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disposal.signal.aborted) {
      return Promise.reject(new EvolveError('the evolve service is closed', 'EVOLVE_CLOSED'))
    }
    const promise = operation()
    this.inFlight.add(promise)
    const forget = (): void => {
      this.inFlight.delete(promise)
    }
    promise.then(forget, forget)
    return promise
  }

  private combineSignal(caller?: AbortSignal): AbortSignal {
    return caller === undefined ? this.disposal.signal : AbortSignal.any([caller, this.disposal.signal])
  }

  private populationOptions() {
    return {
      islandCount: this.options.settings.islandCount,
      elitesPerNiche: this.options.settings.elitesPerNiche,
      maxPopulationSize: this.options.settings.maxPopulationSize,
      migrationInterval: this.options.settings.migrationInterval,
    }
  }

  private async executeRun(request: EvolveRunRequest): Promise<EvolveResult> {
    const targetPath = validateRunRequest(request)
    const budget = resolveEffectiveBudget(this.options.settings, request.budget)
    const signal = this.combineSignal(request.signal)
    checkAborted(signal)

    const { settings, files, process, evidence, clock } = this.options
    const verifiers = this.options.verifiers?.()
    const proposer = request.proposer ?? this.options.proposer
    const featureExtractor = request.featureExtractor ?? defaultFeatureDescriptor

    // Materialize or load seed content inside the environment.
    let seedSource: string
    if (request.seedContent !== undefined) {
      seedSource = request.seedContent
      await files.writeText(targetPath, seedSource, request.cwd, signal)
    } else {
      const existing = await files.readTextOptional(targetPath, request.cwd, signal)
      if (existing === undefined) {
        throw new EvolveError(`seed target "${targetPath}" does not exist in the environment`, 'EVOLVE_STORE_IO')
      }
      seedSource = existing
    }

    const seedHash = hashContent(seedSource)
    const reproducibility = resolveReproducibility(seedHash, request.evaluator, request.reproducibility)
    const runId = evolutionRunIdOf(targetPath, seedHash, clock.now().getTime())
    const population = await PopulationStore.load(files, settings.populationPath, request.cwd, signal, this.populationOptions())

    const sourceByCandidate = new Map<CandidateId, string>()
    const recentFeedback: string[] = []
    let evaluationsUsed = 0
    let costUsd = 0
    let generationsCompleted = 0
    let evaluationSeq = 0

    // Evaluate generation 0 (seed candidate).
    checkAborted(signal)
    const seedMeasurement = await measureCandidate(request.evaluator, request.cwd, signal, {
      measure: settings.measure,
      processTimeoutMs: settings.processTimeoutMs,
      process,
      files,
      clock,
    })
    evaluationsUsed += 1
    const seedId = candidateIdOf(runId, null, seedHash, 0, evaluationSeq++)
    const seedPatchHash = hashContent('')
    const seedStatus: CandidateRecord['status'] = !seedMeasurement.correctness.passed
      ? 'rejected-correctness'
      : !seedMeasurement.stable
        ? 'rejected-unstable'
        : 'accepted'
    const seedFeatures = seedStatus === 'accepted'
      ? featureExtractor({
        source: seedSource,
        patch: '',
        measurement: seedMeasurement,
        seedMeasurement,
      })
      : { bins: ['seed-invalid'] as const, vector: [0] }
    const seedNicheKey = population.nicheKeyFor(0, seedFeatures)
    const seedEvidence = await recordCandidateEvidence(
      { evidence, verifiers, context: request.evidence, cwd: request.cwd, signal },
      {
        targetPath,
        candidateId: seedId,
        runLabel: runId,
        parentId: null,
        generation: 0,
        nicheKey: seedNicheKey,
        patchHash: seedPatchHash,
        status: seedStatus,
        score: seedStatus === 'accepted' ? 1.0 : null,
        measurement: seedMeasurement,
        reproducibility,
      },
    )

    const seedRecord: CandidateRecord = {
      id: seedId,
      runId,
      parentId: null,
      generation: 0,
      island: 0,
      nicheKey: seedNicheKey,
      features: seedFeatures.vector,
      patch: '',
      patchHash: seedPatchHash,
      sourceHash: seedHash,
      rationale: 'seed baseline',
      status: seedStatus,
      score: seedStatus === 'accepted' ? 1.0 : null,
      measurement: seedMeasurement,
      evidenceClaimId: seedEvidence.claimId,
      evidenceRunId: seedEvidence.runId,
      costUsd: 0,
      createdAt: clock.now().getTime(),
    }
    sourceByCandidate.set(seedRecord.id, seedSource)
    population.addCandidate(seedRecord)
    await population.save(files, settings.populationPath, request.cwd, signal)

    if (seedStatus !== 'accepted') {
      const stopReason: EvolveStopReason = seedStatus === 'rejected-correctness' ? 'seed-incorrect' : 'seed-unstable'
      return {
        runId,
        seed: seedRecord,
        best: seedRecord,
        improved: false,
        lineage: [seedRecord],
        elites: [],
        verdictClaimId: seedRecord.evidenceClaimId,
        stopReason,
        usage: { generationsCompleted: 0, evaluationsUsed, costUsd },
        populationPath: settings.populationPath,
      }
    }

    let stopReason: EvolveStopReason = 'budget-generations'
    let restoredBest = false

    const restoreWorkspaceBest = async (): Promise<void> => {
      if (restoredBest) return
      restoredBest = true
      const bestNow = population.best(runId) ?? seedRecord
      const bestSource = sourceByCandidate.get(bestNow.id) ?? seedSource
      // Restore uses an uncancelled signal when cleaning up from an abort so the workspace never retains a broken candidate.
      const cleanupSignal = new AbortController().signal
      try {
        await files.writeText(targetPath, bestSource, request.cwd, cleanupSignal)
        await population.save(files, settings.populationPath, request.cwd, cleanupSignal)
      } catch (error: unknown) {
        // Best-effort cleanup when the environment itself is already unavailable or disposed.
        void error
      }
    }

    try {
      for (let generation = 1; generation <= budget.maxGenerations; generation++) {
        checkAborted(signal)
        if (evaluationsUsed >= budget.maxEvaluations) {
          stopReason = 'budget-evaluations'
          break
        }
        if (costUsd >= budget.maxCostUsd) {
          stopReason = 'budget-cost'
          break
        }

        const parents = population.selectParents(runId, generation, settings.proposalsPerGeneration)
        let budgetExhausted = false

        for (const { parent, targetIsland } of parents) {
          checkAborted(signal)
          if (evaluationsUsed >= budget.maxEvaluations) {
            stopReason = 'budget-evaluations'
            budgetExhausted = true
            break
          }
          if (costUsd >= budget.maxCostUsd) {
            stopReason = 'budget-cost'
            budgetExhausted = true
            break
          }

          const seedMedianInstructions = seedMeasurement.instructions?.median ?? 0
          const seedMedianRss = seedMeasurement.peakRssBytes?.median ?? 0
          const parentSource = sourceByCandidate.get(parent.id) ?? seedSource
          const rawProposal = await proposer.propose({
            objective: request.objective,
            targetPath,
            generation,
            island: targetIsland,
            parentId: parent.id,
            parentSource,
            parentScore: parent.score ?? 1.0,
            parentInstructions: parent.measurement?.instructions?.median ?? seedMedianInstructions,
            parentPeakRssBytes: parent.measurement?.peakRssBytes?.median ?? seedMedianRss,
            elites: population.eliteSummaries(runId),
            recentFeedback: recentFeedback.slice(-6),
            remainingEvaluations: budget.maxEvaluations - evaluationsUsed,
            remainingCostUsd: Math.max(0, budget.maxCostUsd - costUsd),
            route: settings.proposer,
            parentAgent: request.parentAgent,
            signal,
          })

          const parsedProposal = proposalSchema.safeParse(rawProposal)
          if (!parsedProposal.success) {
            throw new EvolveError('proposer returned an invalid proposal payload', 'EVOLVE_PROPOSER_INVALID')
          }
          const proposal = parsedProposal.data
          const proposalCost = proposal.costUsd ?? 0
          costUsd += proposalCost
          if (costUsd > budget.maxCostUsd) {
            stopReason = 'budget-cost'
            budgetExhausted = true
            break
          }

          const patchKind = proposal.patchKind ?? 'unified-diff'
          const patchHash = hashContent(proposal.patch)
          evaluationsUsed += 1

          let candidateSource: string
          try {
            candidateSource = applyCandidatePatch(parentSource, proposal.patch, patchKind, settings.maxDiffBytes)
          } catch (error) {
            const failMsg = error instanceof Error ? error.message : 'patch application failed'
            const failedId = candidateIdOf(runId, parent.id, patchHash, generation, evaluationSeq++)
            const failedNiche = population.nicheKeyFor(targetIsland, { bins: ['patch-failed'], vector: [0] })
            const failedEvidence = await recordCandidateEvidence(
              { evidence, verifiers, context: request.evidence, cwd: request.cwd, signal },
              {
                targetPath,
                candidateId: failedId,
                runLabel: runId,
                parentId: parent.id,
                generation,
                nicheKey: failedNiche,
                patchHash,
                status: 'rejected-patch',
                score: null,
                measurement: null,
                reproducibility,
              },
            )
            population.addCandidate({
              id: failedId,
              runId,
              parentId: parent.id,
              generation,
              island: targetIsland,
              nicheKey: failedNiche,
              features: [0],
              patch: proposal.patch,
              patchHash,
              sourceHash: parent.sourceHash,
              rationale: proposal.rationale,
              status: 'rejected-patch',
              score: null,
              measurement: null,
              evidenceClaimId: failedEvidence.claimId,
              evidenceRunId: failedEvidence.runId,
              costUsd: proposalCost,
              createdAt: clock.now().getTime(),
            })
            recentFeedback.push(`gen ${generation} patch failed: ${failMsg}`)
            await population.save(files, settings.populationPath, request.cwd, signal)
            continue
          }

          const sourceHash = hashContent(candidateSource)
          const candidateId = candidateIdOf(runId, parent.id, sourceHash, generation, evaluationSeq++)
          await files.writeText(targetPath, candidateSource, request.cwd, signal)

          const measurement = await measureCandidate(request.evaluator, request.cwd, signal, {
            measure: settings.measure,
            processTimeoutMs: settings.processTimeoutMs,
            process,
            files,
            clock,
          })

          let status: CandidateRecord['status']
          let score: number | null = null
          let descriptor = { bins: ['rejected'] as readonly [string, ...string[]], vector: [0] as readonly number[] }

          if (!measurement.correctness.passed) {
            status = 'rejected-correctness'
            recentFeedback.push(
              `gen ${generation} rejected (${measurement.correctness.failureStage ?? 'correctness'}): ${measurement.correctness.message ?? 'failed'}`,
            )
          } else if (!measurement.stable) {
            status = 'rejected-unstable'
            recentFeedback.push(
              `gen ${generation} rejected (unstable): ${measurement.stabilityFindings.map(item => item.message).join('; ')}`,
            )
          } else {
            status = 'accepted'
            score = computeCompositeScore(measurement, seedMeasurement, settings.measure)
            descriptor = featureExtractor({
              source: candidateSource,
              patch: proposal.patch,
              strategyTag: proposal.strategyTag,
              measurement,
              seedMeasurement,
            })
          }

          const nicheKey = population.nicheKeyFor(targetIsland, descriptor)
          const candEvidence = await recordCandidateEvidence(
            { evidence, verifiers, context: request.evidence, cwd: request.cwd, signal },
            {
              targetPath,
              candidateId,
              runLabel: runId,
              parentId: parent.id,
              generation,
              nicheKey,
              patchHash,
              status,
              score,
              measurement,
              reproducibility,
            },
          )

          const record: CandidateRecord = {
            id: candidateId,
            runId,
            parentId: parent.id,
            generation,
            island: targetIsland,
            nicheKey,
            features: descriptor.vector,
            patch: proposal.patch,
            patchHash,
            sourceHash,
            rationale: proposal.rationale,
            status,
            score,
            measurement,
            evidenceClaimId: candEvidence.claimId,
            evidenceRunId: candEvidence.runId,
            costUsd: proposalCost,
            createdAt: clock.now().getTime(),
          }
          if (status === 'accepted') {
            sourceByCandidate.set(record.id, candidateSource)
          }
          population.addCandidate(record)
          await population.save(files, settings.populationPath, request.cwd, signal)
        }

        if (budgetExhausted) break
        generationsCompleted = generation
      }
    } catch (error) {
      await restoreWorkspaceBest()
      throw error
    }

    const best = population.best(runId) ?? seedRecord
    const bestSource = sourceByCandidate.get(best.id) ?? seedSource
    await files.writeText(targetPath, bestSource, request.cwd, signal)
    await population.save(files, settings.populationPath, request.cwd, signal)
    restoredBest = true

    const improved = best.id !== seedRecord.id && best.score !== null && seedRecord.score !== null && best.score > seedRecord.score
    const lineage = population.lineageOf(best.id)
    const verdictClaimId = await recordRunVerdictClaim(evidence, request.evidence, {
      runLabel: runId,
      objective: request.objective,
      targetPath,
      seed: seedRecord,
      best,
      improved,
      lineage,
      stopReason,
    })

    return {
      runId,
      seed: seedRecord,
      best,
      improved,
      lineage,
      elites: population.elites(runId),
      verdictClaimId,
      stopReason,
      usage: {
        generationsCompleted,
        evaluationsUsed,
        costUsd,
      },
      populationPath: settings.populationPath,
    }
  }
}
