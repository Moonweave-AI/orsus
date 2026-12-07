/**
 * Evidence ledger and verifier integration for `ctx.evolve`: records complete experiment-run
 * reproducibility tuples, per-candidate lineage/measurement claims, and final improvement verdicts
 * in `ctx.evidence`, and provides the `evolve-stability` verifier for `ctx.verifiers`.
 * @module @moonweaveai/cantilune-experimental-evolve/evidence-recorder
 */

import {
  hashContent,
  type ClaimId,
  type ContentHash,
  type EvidenceService,
  type RunId,
} from '@moonweaveai/cantilune-experimental-evidence'
import type { Finding, Verdict, Verifier, VerifierService } from '@moonweaveai/cantilune-experimental-verify'
import { z } from 'zod'
import { EvolveError } from './errors.ts'
import type { CandidateId } from './ids.ts'
import type {
  CandidateRecord,
  EvaluatorSpec,
  EvolveEvidenceContext,
  EvolveStopReason,
  MeasurementReport,
  ReproducibilityMetadata,
} from './types.ts'

/** Verifier kind registered on `ctx.verifiers` when the verifier registry is mounted. */
export const EVOLVE_STABILITY_VERIFIER_KIND = 'evolve-stability'

/** Artifact verified by {@link evolveStabilityVerifier}. */
export interface EvolveStabilityArtifact {
  /** Relative path of the evolved artifact inside the environment. */
  readonly targetPath: string
  /** Candidate identifier. */
  readonly candidateId: string
  /** Parent candidate identifier, or `null` for the seed. */
  readonly parentId: string | null
  /** Whether correctness checks passed. */
  readonly correctnessPassed: boolean
  /** Optional correctness failure message. */
  readonly correctnessFailure?: string | undefined
  /** Whether repeated instruction-count and RSS measurements stayed within tolerance. */
  readonly stable: boolean
  /** Median retired instruction count when measured. */
  readonly medianInstructions?: number | undefined
  /** Median peak RSS in bytes when measured. */
  readonly medianPeakRssBytes?: number | undefined
  /** Stability finding messages when unstable. */
  readonly stabilityFindings: readonly string[]
}

const evolveStabilityArtifactSchema: z.ZodType<EvolveStabilityArtifact> = z.object({
  targetPath: z.string().min(1),
  candidateId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  correctnessPassed: z.boolean(),
  correctnessFailure: z.string().optional(),
  stable: z.boolean(),
  medianInstructions: z.number().positive().optional(),
  medianPeakRssBytes: z.number().positive().optional(),
  stabilityFindings: z.array(z.string().min(1)),
})

/**
 * Deterministic verifier checking candidate correctness, presence of instruction-count and peak-RSS
 * telemetry, and repeated-run measurement stability.
 */
export const evolveStabilityVerifier: Verifier<EvolveStabilityArtifact> = {
  schema: evolveStabilityArtifactSchema,
  run(artifact): Promise<Verdict> {
    const findings: Finding[] = []
    if (!artifact.correctnessPassed) {
      findings.push({
        code: 'EVOLVE_CORRECTNESS_FAILED',
        message: artifact.correctnessFailure ?? 'correctness check failed',
        location: artifact.targetPath,
      })
      return Promise.resolve({
        status: 'contradicted',
        confidence: 1,
        findings,
      })
    }
    if (artifact.medianInstructions === undefined || artifact.medianPeakRssBytes === undefined) {
      findings.push({
        code: 'EVOLVE_METRICS_MISSING',
        message: 'deterministic instruction count and peak RSS metrics are required',
        location: artifact.targetPath,
      })
      return Promise.resolve({
        status: 'unverified',
        confidence: 0,
        findings,
      })
    }
    if (!artifact.stable) {
      for (const message of artifact.stabilityFindings) {
        findings.push({
          code: 'EVOLVE_MEASUREMENT_UNSTABLE',
          message,
          location: artifact.targetPath,
        })
      }
      if (findings.length === 0) {
        findings.push({
          code: 'EVOLVE_MEASUREMENT_UNSTABLE',
          message: 'repeated measurements exceeded configured stability tolerance',
          location: artifact.targetPath,
        })
      }
      return Promise.resolve({
        status: 'unverified',
        confidence: 0.5,
        findings,
      })
    }
    return Promise.resolve({
      status: 'supported',
      confidence: 1,
      findings: [],
    })
  },
}

/** Normalized reproducibility fields attached to every recorded experiment run. */
export interface ResolvedReproducibility {
  /** 40- or 64-character lowercase hex commit digest. */
  readonly commit: string
  /** Environment image digest formatted as `sha256:<64-hex>`. */
  readonly imageDigest: string
  /** SHA-256 lockfile hash. */
  readonly lockfileHash: ContentHash
  /** SHA-256 dataset/oracle hash. */
  readonly datasetHash: ContentHash
  /** Deterministic seed string. */
  readonly seed: string
  /** Sanitized command summary executed for evaluation. */
  readonly command: string
}

const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

/**
 * Resolve optional caller-supplied reproducibility metadata into complete, validated fields
 * accepted by `ctx.evidence.recordRun`.
 * @param seedHash - SHA-256 hash of the seed candidate source.
 * @param evaluator - evaluator specification.
 * @param input - optional caller-provided reproducibility overrides.
 * @returns complete reproducibility fields.
 * @throws EvolveError `EVOLVE_OPTIONS_INVALID` when supplied commit or imageDigest violates format rules.
 */
export function resolveReproducibility(
  seedHash: ContentHash,
  evaluator: EvaluatorSpec,
  input?: ReproducibilityMetadata,
): ResolvedReproducibility {
  const commit = input?.commit ?? seedHash
  if (!COMMIT_PATTERN.test(commit)) {
    throw new EvolveError('reproducibility.commit must be a 40- or 64-character lowercase hex digest', 'EVOLVE_OPTIONS_INVALID')
  }
  const imageDigest = input?.imageDigest ?? `sha256:${hashContent('evolve-environment')}`
  if (!IMAGE_DIGEST_PATTERN.test(imageDigest)) {
    throw new EvolveError('reproducibility.imageDigest must match sha256:<64 lowercase hex>', 'EVOLVE_OPTIONS_INVALID')
  }
  const lockfileHash = input?.lockfileHash ?? hashContent(JSON.stringify(evaluator))
  const datasetHash = input?.datasetHash ?? hashContent(JSON.stringify([
    evaluator.propertyTestCommand ?? null,
    evaluator.differentialOracleCommand ?? null,
  ]))
  const seed = input?.seed?.trim() || '0'
  const command = [
    ...(evaluator.propertyTestCommand ? [evaluator.propertyTestCommand.join(' ')] : []),
    ...(evaluator.differentialOracleCommand ? [evaluator.differentialOracleCommand.join(' ')] : []),
    evaluator.benchmarkCommand.join(' '),
  ].join(' && ')

  return { commit, imageDigest, lockfileHash, datasetHash, seed, command }
}

/** Result of recording one candidate evaluation in the evidence ledger. */
export interface RecordedCandidateEvidence {
  /** Evidence claim id recording the candidate's verdict and lineage. */
  readonly claimId: ClaimId
  /** Complete evidence run id backing the measurement, or `null` when patch failed before running. */
  readonly runId: RunId | null
}

/**
 * Record one candidate evaluation (run tuple, run source, and lineage/measurement claim) in `ctx.evidence`,
 * and optionally emit a verification claim through `ctx.verifiers` when mounted.
 * @param deps - evidence ledger, optional verifier registry, and evidence attribution context.
 * @param input - candidate metadata, measurement report, reproducibility fields, and target path.
 * @returns recorded claim and run ids.
 */
export async function recordCandidateEvidence(
  deps: {
    readonly evidence: EvidenceService
    readonly verifiers?: VerifierService | undefined
    readonly context: EvolveEvidenceContext
    readonly cwd: string
    readonly signal: AbortSignal
  },
  input: {
    readonly targetPath: string
    readonly candidateId: CandidateId
    readonly runLabel: string
    readonly parentId: CandidateId | null
    readonly generation: number
    readonly nicheKey: string
    readonly patchHash: ContentHash
    readonly status: CandidateRecord['status']
    readonly score: number | null
    readonly measurement: MeasurementReport | null
    readonly reproducibility: ResolvedReproducibility
  },
): Promise<RecordedCandidateEvidence> {
  const lineageLabel = input.parentId === null ? `seed(${input.candidateId})` : `${input.parentId} -> ${input.candidateId}`

  if (input.measurement === null) {
    const claim = await deps.evidence.addClaim({
      text: `[${input.runLabel}] Candidate ${lineageLabel} (gen ${input.generation}) rejected because patch application failed on ${input.targetPath}.`,
      kind: 'fact',
      status: 'contradicted',
      verifier: 'evolve-patch',
      confidence: 1,
      createdBy: deps.context.createdBy,
      session: deps.context.session,
      seq: deps.context.seq,
    })
    return { claimId: claim.id, runId: null }
  }

  const metricsHash = hashContent(JSON.stringify(input.measurement))
  const startedAt = input.measurement.startedAt
  const endedAt = Math.max(startedAt, input.measurement.endedAt)
  const run = await deps.evidence.recordRun({
    commit: input.reproducibility.commit,
    patchHash: input.patchHash,
    imageDigest: input.reproducibility.imageDigest,
    lockfileHash: input.reproducibility.lockfileHash,
    seed: input.reproducibility.seed,
    command: input.reproducibility.command,
    datasetHash: input.reproducibility.datasetHash,
    metricsHash,
    startedAt,
    endedAt,
  })
  const runSource = await deps.evidence.addSource({
    kind: 'experiment-run',
    locator: run.id,
    contentHash: metricsHash,
    excerpt: `candidate=${input.candidateId} status=${input.status} niche=${input.nicheKey}`,
  })

  if (deps.verifiers !== undefined && deps.verifiers.kinds().includes(EVOLVE_STABILITY_VERIFIER_KIND)) {
    const artifact: EvolveStabilityArtifact = {
      targetPath: input.targetPath,
      candidateId: input.candidateId,
      parentId: input.parentId,
      correctnessPassed: input.measurement.correctness.passed,
      ...(input.measurement.correctness.message === undefined ? {} : { correctnessFailure: input.measurement.correctness.message }),
      stable: input.measurement.stable,
      ...(input.measurement.instructions === undefined ? {} : { medianInstructions: input.measurement.instructions.median }),
      ...(input.measurement.peakRssBytes === undefined ? {} : { medianPeakRssBytes: input.measurement.peakRssBytes.median }),
      stabilityFindings: input.measurement.stabilityFindings.map(finding => finding.message),
    }
    await deps.verifiers.verifyDetailed(EVOLVE_STABILITY_VERIFIER_KIND, artifact, {
      claim: `[${input.runLabel}] Measurement verification for ${lineageLabel} on ${input.targetPath}.`,
      claimKind: 'fact',
      createdBy: deps.context.createdBy,
      session: deps.context.session,
      seq: deps.context.seq,
      cwd: deps.cwd,
      signal: deps.signal,
    })
  }

  if (input.status === 'accepted' && input.score !== null && input.measurement.instructions !== undefined && input.measurement.peakRssBytes !== undefined) {
    const claim = await deps.evidence.addClaim({
      text: `[${input.runLabel}] Candidate ${lineageLabel} (gen ${input.generation}, niche ${input.nicheKey}) passed correctness and stability with median instructions=${input.measurement.instructions.median}, peakRssBytes=${input.measurement.peakRssBytes.median}, score=${input.score.toFixed(4)}.`,
      kind: 'result',
      status: 'supported',
      verifier: 'evolve-measure',
      confidence: 1,
      createdBy: deps.context.createdBy,
      session: deps.context.session,
      seq: deps.context.seq,
      sources: [{ sourceId: runSource.id, relation: 'supports' }],
    })
    return { claimId: claim.id, runId: run.id }
  }

  if (input.status === 'rejected-correctness') {
    const reason = input.measurement.correctness.message ?? 'correctness check failed'
    const claim = await deps.evidence.addClaim({
      text: `[${input.runLabel}] Candidate ${lineageLabel} (gen ${input.generation}) rejected by ${input.measurement.correctness.failureStage ?? 'correctness'}: ${reason}`,
      kind: 'fact',
      status: 'contradicted',
      verifier: 'evolve-correctness',
      confidence: 1,
      createdBy: deps.context.createdBy,
      session: deps.context.session,
      seq: deps.context.seq,
      sources: [{ sourceId: runSource.id, relation: 'contradicts' }],
    })
    return { claimId: claim.id, runId: run.id }
  }

  const instabilityReason = input.measurement.stabilityFindings.map(finding => finding.message).join('; ') || 'measurement variance exceeded tolerance'
  const claim = await deps.evidence.addClaim({
    text: `[${input.runLabel}] Candidate ${lineageLabel} (gen ${input.generation}) rejected due to unstable measurements: ${instabilityReason}`,
    kind: 'fact',
    status: 'unverified',
    verifier: 'evolve-measure',
    confidence: 0.5,
    createdBy: deps.context.createdBy,
    session: deps.context.session,
    seq: deps.context.seq,
    sources: [{ sourceId: runSource.id, relation: 'supports' }],
  })
  return { claimId: claim.id, runId: run.id }
}

/**
 * Record the final evolution lineage and improvement verdict claim in `ctx.evidence`.
 * @param evidence - evidence ledger.
 * @param context - attribution context.
 * @param input - run id, objective, seed, best candidate, lineage, and stop reason.
 * @returns recorded verdict claim id, or `null` if the seed itself had no valid run.
 */
export async function recordRunVerdictClaim(
  evidence: EvidenceService,
  context: EvolveEvidenceContext,
  input: {
    readonly runLabel: string
    readonly objective: string
    readonly targetPath: string
    readonly seed: CandidateRecord
    readonly best: CandidateRecord
    readonly improved: boolean
    readonly lineage: readonly CandidateRecord[]
    readonly stopReason: EvolveStopReason
  },
): Promise<ClaimId | null> {
  const bestRunId = input.best.evidenceRunId
  if (bestRunId === null || input.best.measurement === null) return null

  const bestMetricsHash = hashContent(JSON.stringify(input.best.measurement))
  const bestSource = await evidence.addSource({
    kind: 'experiment-run',
    locator: bestRunId,
    contentHash: bestMetricsHash,
    excerpt: `best=${input.best.id} score=${input.best.score?.toFixed(4) ?? 'null'}`,
  })

  const sources: { readonly sourceId: typeof bestSource.id; readonly relation: 'supports' }[] = [
    { sourceId: bestSource.id, relation: 'supports' },
  ]
  if (input.seed.id !== input.best.id && input.seed.evidenceRunId !== null && input.seed.measurement !== null) {
    const seedMetricsHash = hashContent(JSON.stringify(input.seed.measurement))
    const seedSource = await evidence.addSource({
      kind: 'experiment-run',
      locator: input.seed.evidenceRunId,
      contentHash: seedMetricsHash,
      excerpt: `seed=${input.seed.id} score=${input.seed.score?.toFixed(4) ?? 'null'}`,
    })
    sources.push({ sourceId: seedSource.id, relation: 'supports' })
  }

  const lineageChain = input.lineage.map(node => node.id).join(' -> ')
  const seedIns = input.seed.measurement?.instructions?.median
  const bestIns = input.best.measurement.instructions?.median
  const seedRss = input.seed.measurement?.peakRssBytes?.median
  const bestRss = input.best.measurement.peakRssBytes?.median

  const hasImprovementMetrics =
    input.improved &&
    seedIns !== undefined &&
    bestIns !== undefined &&
    seedRss !== undefined &&
    bestRss !== undefined &&
    input.best.score !== null

  const text = hasImprovementMetrics
    ? `[${input.runLabel}] Evolution improved ${input.targetPath} for "${input.objective}": lineage ${lineageChain}; median instructions ${seedIns} -> ${bestIns}; median peak RSS ${seedRss} -> ${bestRss} bytes; score 1.0000 -> ${input.best.score.toFixed(4)} (stop=${input.stopReason}).`
    : `[${input.runLabel}] Evolution retained seed ${input.seed.id} on ${input.targetPath} for "${input.objective}" with no verified improvement (stop=${input.stopReason}).`

  const claim = await evidence.addClaim({
    text,
    kind: 'result',
    status: 'supported',
    verifier: 'evolve-measure',
    confidence: 1,
    createdBy: context.createdBy,
    session: context.session,
    seq: context.seq,
    sources,
  })
  return claim.id
}
