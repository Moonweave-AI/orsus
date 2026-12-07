/**
 * Experiment report generator, MLflow/DVC reproducibility tuple validator, LaTeX macro emitter,
 * and manuscript verifier integration (`latex-claim-consistency` and `latex-compile-log`) for
 * `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/report
 */

import {
  ClaimId,
  EvidenceActorId,
  RunId,
  isContentHash,
  isValidCommit,
  isValidImageDigest,
  missingRunFields,
  type ClaimRecord,
  type ClaimStatus,
  type EvidenceRunRecord,
  type EvidenceService,
} from '@moonweaveai/cantilune-experimental-evidence'
import {
  Config as VerifyConfig,
  latexClaimsVerifier,
  latexLogVerifier,
  resolveSettings,
  type Finding,
  type LatexClaimsArtifact,
  type LatexLogArtifact,
  type Verdict,
  type VerifierRuntime,
  type VerifierService,
  type VerifyOptions,
} from '@moonweaveai/cantilune-experimental-verify'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { AiResearchSpec } from './config.ts'
import { PackAiResearchError } from './errors.ts'

/** Optional MLflow tracking metadata attached to an experiment run tuple. */
export interface MlflowRunTrace {
  /** MLflow run UUID or identifier. */
  readonly mlflowRunId: string
  /** MLflow experiment name. */
  readonly experimentName: string
  /** MLflow tracking URI used when logging the run. */
  readonly trackingUri: string
}

/** Optional DVC pipeline metadata attached to an experiment run tuple. */
export interface DvcRunTrace {
  /** DVC pipeline stage name (for example `train` or `evaluate`). */
  readonly stage: string
  /** SHA-256 hash of `dvc.lock` governing inputs and outputs. */
  readonly dvcLockHash: string
}

/** Reproducibility tuple audited by {@link validateReproducibilityTuple}. */
export interface ReproducibilityTupleInput {
  /**
   * Evidence run tuple fields (`commit`, `imageDigest`, `lockfileHash`, `seed`, `command`,
   * `datasetHash`, `metricsHash`, `startedAt`, `endedAt`).
   */
  readonly run: Pick<EvidenceRunRecord, 'commit' | 'patchHash' | 'imageDigest' | 'lockfileHash' | 'seed' | 'command' | 'datasetHash' | 'metricsHash' | 'startedAt' | 'endedAt'>
  /** Optional MLflow tracking reference to validate alongside the evidence tuple. */
  readonly mlflow?: MlflowRunTrace | undefined
  /** Optional DVC lockfile reference to validate alongside the evidence tuple. */
  readonly dvc?: DvcRunTrace | undefined
}

/** Structured reproducibility validation finding. */
export interface ReproducibilityIssue {
  /** Machine-readable issue code. */
  readonly code:
    | 'MISSING_RUN_FIELD'
    | 'INVALID_COMMIT'
    | 'INVALID_IMAGE_DIGEST'
    | 'INVALID_CONTENT_HASH'
    | 'INVALID_TIMESTAMPS'
    | 'INVALID_MLFLOW_TRACE'
    | 'INVALID_DVC_TRACE'
  /** Field path where the defect occurred. */
  readonly field: string
  /** Human-readable explanation. */
  readonly message: string
}

/** Result of {@link validateReproducibilityTuple}. */
export interface ReproducibilityValidationResult {
  /** `true` only when every required evidence tuple field and MLflow/DVC trace is valid. */
  readonly valid: boolean
  /** Missing evidence tuple field names reported by `missingRunFields`. */
  readonly missingFields: readonly string[]
  /** All validation issues discovered. */
  readonly issues: readonly ReproducibilityIssue[]
}

/** One measured metric observation linked to an evidence claim and reproducibility tuple. */
export interface ExperimentMetricEntry {
  /** Variant label (for example `baseline` or `dropout=0.2`). */
  readonly variant: string
  /** Role (`baseline`, `ablation`, or `primary`). */
  readonly role: 'baseline' | 'ablation' | 'primary'
  /** Metric name (for example `val_f1` or `test_accuracy`). */
  readonly metric: string
  /** Measured numeric value. */
  readonly value: number
  /** Random seed used for this measurement. */
  readonly seed: number
  /** Evidence run identifier backing this measurement. */
  readonly runId: RunId
  /** Evidence claim identifier backing this measurement. */
  readonly claimId: ClaimId
  /** Claim verification status (`supported`, `unverified`, `contradicted`, `retracted`). */
  readonly claimStatus: ClaimStatus
  /** Reproducibility tuple checked for this run. */
  readonly reproducibility: ReproducibilityTupleInput
  /** Optional explicit LaTeX macro name (without leading backslash); generated deterministically when omitted. */
  readonly macroName?: string | undefined
}

/** Input to {@link generateExperimentReport}. */
export interface ExperimentReportRequest {
  /** Report title. */
  readonly title: string
  /** Research question or hypothesis tested by this experiment set. */
  readonly hypothesis: string
  /** Primary metric name used to rank variants against the baseline. */
  readonly primaryMetric: string
  /** Whether higher values of `primaryMetric` indicate improvement; defaults to `true`. */
  readonly higherIsBetter?: boolean | undefined
  /** Optional `YYYY-MM-DD` point-in-time cutoff active during the campaign. */
  readonly asOf?: string | undefined
  /** Decimal places formatted into Markdown tables and generated LaTeX macros; defaults to `4`. */
  readonly precision?: number | undefined
  /** Measured variant observations with linked claims and reproducibility tuples. */
  readonly observations: readonly ExperimentMetricEntry[]
}

/** Aggregated per-variant statistics across seeds for one metric. */
export interface VariantMetricSummary {
  /** Variant label. */
  readonly variant: string
  /** Variant role. */
  readonly role: 'baseline' | 'ablation' | 'primary'
  /** Metric name. */
  readonly metric: string
  /** Number of verified runs aggregated. */
  readonly seedCount: number
  /** Arithmetic mean across verified seeds. */
  readonly mean: number
  /** Sample standard deviation across seeds (`0` for a single seed). */
  readonly std: number
  /** Delta relative to the baseline mean (`mean - baselineMean`), or `undefined` if no baseline exists for this metric. */
  readonly deltaFromBaseline: number | undefined
  /** LaTeX macro name (without leading backslash) emitting the formatted mean. */
  readonly macroName: string
  /** Claim ids supporting this aggregated row. */
  readonly claimIds: readonly ClaimId[]
  /** Run ids backing this aggregated row. */
  readonly runIds: readonly RunId[]
}

/** Generated structured experiment report with verified claims, LaTeX macros, and Markdown body. */
export interface ExperimentReport {
  /** Report title. */
  readonly title: string
  /** Tested hypothesis or research question. */
  readonly hypothesis: string
  /** Primary evaluation metric. */
  readonly primaryMetric: string
  /** Optional mandatory point-in-time cutoff disclosure when `asOf` is set. */
  readonly cutoffDisclosure?: string | undefined
  /** Verified `supported` claim ids included in the report. */
  readonly verifiedClaimIds: readonly ClaimId[]
  /** Excluded observations (retracted, contradicted, unverified, or incomplete reproducibility tuples). */
  readonly excludedObservations: readonly {
    readonly variant: string
    readonly seed: number
    readonly claimId: ClaimId
    readonly reason: string
  }[]
  /** Aggregated variant rows derived solely from verified observations with complete run tuples. */
  readonly summaries: readonly VariantMetricSummary[]
  /** Generated LaTeX `\newcommand` macro definitions (one per summary row). */
  readonly latexMacros: string
  /** Map from LaTeX macro name (without backslash) to verified `ClaimId`, ready for `latex-claim-consistency`. */
  readonly macroClaims: Readonly<Record<string, string>>
  /** Rendered Markdown report with summary table, verified claim ids, and cutoff disclosure. */
  readonly markdown: string
}

/** Input to {@link verifyManuscript} and {@link checkManuscriptOffline}. */
export interface ManuscriptVerificationInput {
  /** `latex-claim-consistency` artifact (manuscript files, generated macro files, and macro->claim map). */
  readonly claimsArtifact: LatexClaimsArtifact
  /** `latex-compile-log` artifact (TeX `.log`, optional `.blg`, venue styles, page limits). */
  readonly compileLogArtifact: LatexLogArtifact
  /** Optional minimum pass rate override (defaults to `spec.minManuscriptPassRate`). */
  readonly minPassRate?: number | undefined
}

/** Outcome of one individual manuscript verifier check. */
export interface ManuscriptCheckOutcome {
  /** Registered verifier kind (`latex-claim-consistency` or `latex-compile-log`). */
  readonly verifier: 'latex-claim-consistency' | 'latex-compile-log'
  /** Verdict status (`supported`, `contradicted`, or `unverified`). */
  readonly status: Verdict['status']
  /** Whether this check passed (`status === 'supported'`). */
  readonly passed: boolean
  /** Findings reported by the verifier. */
  readonly findings: readonly Finding[]
  /** Recorded evidence claim id when run through `ctx.verifiers`. */
  readonly claimId?: ClaimId | undefined
}

/** Combined manuscript verification result and pass-rate gate. */
export interface ManuscriptVerificationReport {
  /** `true` when `passRate >= minPassRate`. */
  readonly passed: boolean
  /** Fraction of manuscript checks passing in `[0, 1]`. */
  readonly passRate: number
  /** Required minimum pass rate threshold. */
  readonly minPassRate: number
  /** Total findings across both verifiers. */
  readonly totalFindings: number
  /** Individual check results (`latex-claim-consistency` and `latex-compile-log`). */
  readonly checks: readonly ManuscriptCheckOutcome[]
}

const NON_LETTER_PATTERN = /[^a-zA-Z]+/gu

/**
 * Validate an experiment run's evidence reproducibility tuple plus optional MLflow and DVC traces.
 * @param input - run tuple fields and optional MLflow/DVC metadata.
 * @returns structured validity flag, missing field list, and detailed issues.
 */
export function validateReproducibilityTuple(input: ReproducibilityTupleInput): ReproducibilityValidationResult {
  const issues: ReproducibilityIssue[] = []
  const missingFields = missingRunFields({ id: RunId('pending'), ...input.run })

  for (const field of missingFields) {
    issues.push({
      code: 'MISSING_RUN_FIELD',
      field: `run.${field}`,
      message: `Required reproducibility tuple field "${field}" is missing.`,
    })
  }

  if (input.run.commit !== undefined && !isValidCommit(input.run.commit)) {
    issues.push({
      code: 'INVALID_COMMIT',
      field: 'run.commit',
      message: `Commit "${input.run.commit}" must be 40 or 64 lowercase hexadecimal characters.`,
    })
  }

  if (input.run.imageDigest !== undefined && !isValidImageDigest(input.run.imageDigest)) {
    issues.push({
      code: 'INVALID_IMAGE_DIGEST',
      field: 'run.imageDigest',
      message: `Image digest "${input.run.imageDigest}" must match "sha256:<64 lowercase hex>".`,
    })
  }

  const hashFields: ReadonlyArray<readonly [string, string | undefined]> = [
    ['run.lockfileHash', input.run.lockfileHash],
    ['run.datasetHash', input.run.datasetHash],
    ['run.metricsHash', input.run.metricsHash],
    ['run.patchHash', input.run.patchHash],
  ]
  for (const [field, value] of hashFields) {
    if (value !== undefined && !isContentHash(value)) {
      issues.push({
        code: 'INVALID_CONTENT_HASH',
        field,
        message: `${field} must be a 64-character lowercase SHA-256 hex digest.`,
      })
    }
  }

  if (
    input.run.startedAt !== undefined
    && input.run.endedAt !== undefined
    && (!Number.isInteger(input.run.startedAt) || !Number.isInteger(input.run.endedAt) || input.run.endedAt < input.run.startedAt)
  ) {
    issues.push({
      code: 'INVALID_TIMESTAMPS',
      field: 'run.endedAt',
      message: 'Run timestamps must be integer epoch milliseconds with endedAt >= startedAt.',
    })
  }

  if (input.mlflow !== undefined) {
    if (input.mlflow.mlflowRunId.trim() === '') {
      issues.push({
        code: 'INVALID_MLFLOW_TRACE',
        field: 'mlflow.mlflowRunId',
        message: 'MLflow trace requires a non-empty mlflowRunId.',
      })
    }
    if (input.mlflow.experimentName.trim() === '') {
      issues.push({
        code: 'INVALID_MLFLOW_TRACE',
        field: 'mlflow.experimentName',
        message: 'MLflow trace requires a non-empty experimentName.',
      })
    }
    if (input.mlflow.trackingUri.trim() === '') {
      issues.push({
        code: 'INVALID_MLFLOW_TRACE',
        field: 'mlflow.trackingUri',
        message: 'MLflow trace requires a non-empty trackingUri.',
      })
    }
  }

  if (input.dvc !== undefined) {
    if (input.dvc.stage.trim() === '') {
      issues.push({
        code: 'INVALID_DVC_TRACE',
        field: 'dvc.stage',
        message: 'DVC trace requires a non-empty stage name.',
      })
    }
    if (!isContentHash(input.dvc.dvcLockHash)) {
      issues.push({
        code: 'INVALID_DVC_TRACE',
        field: 'dvc.dvcLockHash',
        message: 'DVC dvcLockHash must be a 64-character lowercase SHA-256 hex digest.',
      })
    }
  }

  return {
    valid: issues.length === 0,
    missingFields,
    issues,
  }
}

function toCamelLetters(raw: string): string {
  const parts = raw
    .split(NON_LETTER_PATTERN)
    .filter(Boolean)
    .map(part => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`)
  return parts.join('')
}

function buildMacroName(variant: string, metric: string, explicit?: string): string {
  if (explicit !== undefined && /^[a-zA-Z]+$/u.test(explicit)) return explicit
  const v = toCamelLetters(variant) || 'Variant'
  const m = toCamelLetters(metric) || 'Metric'
  return `metric${v}${m}`
}

function computeStats(values: readonly number[]): { readonly mean: number; readonly std: number } {
  const mean = values.reduce((acc, value) => acc + value, 0) / values.length
  if (values.length < 2) return { mean, std: 0 }
  const variance = values.reduce((acc, value) => acc + ((value - mean) ** 2), 0) / (values.length - 1)
  return { mean, std: Math.sqrt(variance) }
}

/**
 * Generate an auditable experiment report from measured observations, rejecting retracted,
 * contradicted, unverified, or incomplete-tuple runs from summary rows and emitting LaTeX macros
 * paired with verified `ClaimId` mappings for `latex-claim-consistency`.
 * @param request - report metadata, primary metric, optional `asOf` cutoff, and observations.
 * @returns structured report, LaTeX macro definitions, macro-to-claim map, and Markdown text.
 * @throws PackAiResearchError `REPORT_VALIDATION_FAILED` when no valid verified observations remain.
 */
export function generateExperimentReport(request: ExperimentReportRequest): ExperimentReport {
  const title = request.title.trim()
  const hypothesis = request.hypothesis.trim()
  const primaryMetric = request.primaryMetric.trim()
  if (title === '' || hypothesis === '' || primaryMetric === '') {
    throw new PackAiResearchError('Experiment report requires non-empty title, hypothesis, and primaryMetric.', 'REPORT_VALIDATION_FAILED')
  }

  const precision = request.precision ?? 4
  if (!Number.isInteger(precision) || precision < 0 || precision > 8) {
    throw new PackAiResearchError('Experiment report precision must be an integer in [0, 8].', 'REPORT_VALIDATION_FAILED')
  }

  const verifiedObservations: ExperimentMetricEntry[] = []
  const excludedObservations: Array<{
    readonly variant: string
    readonly seed: number
    readonly claimId: ClaimId
    readonly reason: string
  }> = []

  for (const obs of request.observations) {
    if (!Number.isFinite(obs.value)) {
      excludedObservations.push({
        variant: obs.variant,
        seed: obs.seed,
        claimId: obs.claimId,
        reason: `non-finite metric value for "${obs.metric}"`,
      })
      continue
    }
    if (obs.claimStatus !== 'supported') {
      excludedObservations.push({
        variant: obs.variant,
        seed: obs.seed,
        claimId: obs.claimId,
        reason: `claim status is "${obs.claimStatus}" (only "supported" claims may back reported numbers)`,
      })
      continue
    }
    const tupleCheck = validateReproducibilityTuple(obs.reproducibility)
    if (!tupleCheck.valid) {
      excludedObservations.push({
        variant: obs.variant,
        seed: obs.seed,
        claimId: obs.claimId,
        reason: `incomplete or invalid reproducibility tuple: ${tupleCheck.issues.map(issue => issue.field).join(', ')}`,
      })
      continue
    }
    verifiedObservations.push(obs)
  }

  if (verifiedObservations.length === 0) {
    throw new PackAiResearchError(
      'Experiment report cannot be generated: zero observations passed claim verification and reproducibility tuple checks.',
      'REPORT_VALIDATION_FAILED',
    )
  }

  // Group verified observations by (variant, role, metric).
  const grouped = new Map<string, ExperimentMetricEntry[]>()
  for (const obs of verifiedObservations) {
    const key = `${obs.variant}\0${obs.role}\0${obs.metric}`
    const bucket = grouped.get(key)
    if (bucket === undefined) grouped.set(key, [obs])
    else bucket.push(obs)
  }

  // Compute baseline mean per metric.
  const baselineMeans = new Map<string, number>()
  for (const bucket of grouped.values()) {
    const first = bucket[0]
    if (first !== undefined && first.role === 'baseline') {
      baselineMeans.set(first.metric, computeStats(bucket.map(item => item.value)).mean)
    }
  }

  const summaries: VariantMetricSummary[] = []
  const usedMacros = new Set<string>()
  const macroLines: string[] = ['% Generated from verified evidence claims — do not edit literal values by hand.']
  const macroClaims: Record<string, string> = {}

  for (const bucket of grouped.values()) {
    const first = bucket[0]
    if (first === undefined) continue
    const { mean, std } = computeStats(bucket.map(item => item.value))
    const baseMean = baselineMeans.get(first.metric)
    const deltaFromBaseline = baseMean === undefined ? undefined : mean - baseMean

    let macroName = buildMacroName(first.variant, first.metric, first.macroName)
    let suffix = 2
    while (usedMacros.has(macroName)) {
      macroName = `${buildMacroName(first.variant, first.metric)}${String.fromCharCode(64 + suffix)}`
      suffix += 1
    }
    usedMacros.add(macroName)

    const claimIds = [...new Set(bucket.map(item => item.claimId))]
    const runIds = [...new Set(bucket.map(item => item.runId))]
    const formattedMean = mean.toFixed(precision)
    macroLines.push(`\\newcommand{\\${macroName}}{${formattedMean}}`)
    macroClaims[macroName] = claimIds[0] ?? ''

    summaries.push({
      variant: first.variant,
      role: first.role,
      metric: first.metric,
      seedCount: bucket.length,
      mean,
      std,
      deltaFromBaseline,
      macroName,
      claimIds,
      runIds,
    })
  }

  const higherIsBetter = request.higherIsBetter ?? true
  summaries.sort((left, right) => {
    if (left.metric !== right.metric) return left.metric.localeCompare(right.metric)
    if (left.role === 'baseline' && right.role !== 'baseline') return -1
    if (left.role !== 'baseline' && right.role === 'baseline') return 1
    return higherIsBetter ? right.mean - left.mean : left.mean - right.mean
  })

  const verifiedClaimIds = [...new Set(verifiedObservations.map(obs => obs.claimId))]
  const cutoffDisclosure = request.asOf !== undefined && request.asOf.trim() !== ''
    ? `Point-in-time cutoff active: ${request.asOf.trim()}. Literature and dataset retrieval were restricted to sources on or before this date; model pretraining weights may still retain later knowledge.`
    : undefined

  const mdLines: string[] = [
    `# ${title}`,
    '',
    `**Hypothesis:** ${hypothesis}`,
    '',
    `**Primary metric:** \`${primaryMetric}\` (${higherIsBetter ? 'higher is better' : 'lower is better'})`,
  ]
  if (cutoffDisclosure !== undefined) {
    mdLines.push('', `> ${cutoffDisclosure}`)
  }
  mdLines.push(
    '',
    '## Verified Results',
    '',
    '| Variant | Role | Metric | Seeds | Mean | Std | Delta vs Baseline | LaTeX Macro | Claims |',
    '|---|---|---|---:|---:|---:|---:|---|---|',
  )
  for (const row of summaries) {
    const delta = row.deltaFromBaseline === undefined
      ? '—'
      : `${row.deltaFromBaseline >= 0 ? '+' : ''}${row.deltaFromBaseline.toFixed(precision)}`
    mdLines.push(
      `| ${row.variant} | ${row.role} | \`${row.metric}\` | ${String(row.seedCount)} | ${row.mean.toFixed(precision)} | ${row.std.toFixed(precision)} | ${delta} | \`\\${row.macroName}\` | ${row.claimIds.map(id => `\`${id}\``).join(', ')} |`,
    )
  }

  if (excludedObservations.length > 0) {
    mdLines.push('', '## Excluded Runs (Unverified, Retracted, or Incomplete Tuples)', '')
    for (const item of excludedObservations) {
      mdLines.push(`- \`${item.variant}\` (seed ${String(item.seed)}, claim \`${item.claimId}\`): ${item.reason}`)
    }
  }

  return {
    title,
    hypothesis,
    primaryMetric,
    cutoffDisclosure,
    verifiedClaimIds,
    excludedObservations,
    summaries,
    latexMacros: `${macroLines.join('\n')}\n`,
    macroClaims,
    markdown: `${mdLines.join('\n')}\n`,
  }
}

function mergeCompileLogArtifact(artifact: LatexLogArtifact, spec: AiResearchSpec): LatexLogArtifact {
  const requiredStyleFiles = artifact.requiredStyleFiles.length > 0
    ? artifact.requiredStyleFiles
    : [...spec.requiredVenueStyleFiles]
  return {
    ...artifact,
    overfullBoundPt: artifact.overfullBoundPt ?? (spec.overfullBoundPt > 0 ? spec.overfullBoundPt : undefined),
    maxPages: artifact.maxPages ?? spec.maxManuscriptPages,
    requiredStyleFiles,
  }
}

function assembleManuscriptReport(
  checks: readonly ManuscriptCheckOutcome[],
  minPassRate: number,
): ManuscriptVerificationReport {
  const passedCount = checks.filter(check => check.passed).length
  const passRate = checks.length === 0 ? 0 : passedCount / checks.length
  const totalFindings = checks.reduce((sum, check) => sum + check.findings.length, 0)
  return {
    passed: passRate >= minPassRate,
    passRate,
    minPassRate,
    totalFindings,
    checks,
  }
}

/**
 * Run both manuscript verifiers (`latex-claim-consistency` and `latex-compile-log`) through a
 * mounted `ctx.verifiers` registry and compute the aggregate pass rate.
 * @param verifiers - mounted `ctx.verifiers` service.
 * @param input - manuscript claims artifact, compile-log artifact, and optional pass-rate threshold.
 * @param spec - resolved AI research pack specification.
 * @param options - verification attribution (actor, session, seq, cwd, signal).
 * @returns combined manuscript verification report with per-verifier findings and pass rate.
 */
export async function verifyManuscript(
  verifiers: Pick<VerifierService, 'verifyDetailed'>,
  input: ManuscriptVerificationInput,
  spec: AiResearchSpec,
  options: Omit<VerifyOptions, 'claim'>,
): Promise<ManuscriptVerificationReport> {
  const minPassRate = input.minPassRate ?? spec.minManuscriptPassRate
  const claimsResult = await verifiers.verifyDetailed('latex-claim-consistency', input.claimsArtifact, {
    ...options,
    claim: 'Manuscript tables and headline claims use verified evidence-backed macros with zero unlinked literals.',
  })
  const compileResult = await verifiers.verifyDetailed('latex-compile-log', mergeCompileLogArtifact(input.compileLogArtifact, spec), {
    ...options,
    claim: 'Manuscript TeX and BibTeX transcripts compile cleanly within venue style, overfull, and page limits.',
  })

  const checks: ManuscriptCheckOutcome[] = [
    {
      verifier: 'latex-claim-consistency',
      status: claimsResult.status,
      passed: claimsResult.status === 'supported',
      findings: claimsResult.findings,
      claimId: claimsResult.claimId,
    },
    {
      verifier: 'latex-compile-log',
      status: compileResult.status,
      passed: compileResult.status === 'supported',
      findings: compileResult.findings,
      claimId: compileResult.claimId,
    },
  ]

  return assembleManuscriptReport(checks, minPassRate)
}

/** Minimal read-only `EvidenceService` view used for deterministic offline manuscript verification. */
class OfflineClaimLookupEvidence implements EvidenceService {
  private readonly claims: ReadonlyMap<string, ClaimRecord>

  constructor(claimStatuses: Readonly<Record<string, ClaimStatus>>) {
    const map = new Map<string, ClaimRecord>()
    const actor = { kind: 'system' as const, id: EvidenceActorId('pack-ai-research') }
    const session = SessionId('offline-manuscript-check')
    for (const [id, status] of Object.entries(claimStatuses)) {
      const branded = ClaimId(id)
      map.set(branded, {
        id: branded,
        text: `fixture claim ${id}`,
        kind: 'result',
        status,
        verifier: status === 'supported' ? 'executable' : undefined,
        confidence: status === 'supported' ? 1 : 0,
        createdBy: actor,
        session,
        seq: 0,
        createdAt: 0,
      })
    }
    this.claims = map
  }

  getClaim(id: ClaimId): ClaimRecord | undefined {
    return this.claims.get(id)
  }

  private unsupported(): never {
    throw new PackAiResearchError('Offline manuscript verifier only supports getClaim().', 'MANUSCRIPT_VERIFICATION_FAILED')
  }

  addSource(): never { return this.unsupported() }
  recordRun(): never { return this.unsupported() }
  updateRun(): never { return this.unsupported() }
  addClaim(): never { return this.unsupported() }
  linkSource(): never { return this.unsupported() }
  setStatus(): never { return this.unsupported() }
  getSource(): undefined { return undefined }
  getRun(): undefined { return undefined }
  listClaims(): readonly ClaimRecord[] { return [...this.claims.values()] }
  linksOf(): readonly [] { return [] }
  statusHistory(): readonly [] { return [] }
  exportProvJsonLd(): never { return this.unsupported() }
  exportRoCrate(): never { return this.unsupported() }
  exportBibTeX(): never { return this.unsupported() }
  exportCslJson(): never { return this.unsupported() }
}

/**
 * Run `latex-claim-consistency` and `latex-compile-log` deterministically offline against inline
 * manuscript text, generated macros, a claim status map, and TeX/BibTeX transcripts. Used both by
 * `ctx.aiResearchPack.checkManuscriptOffline()` and the keyless benchmark suite grader.
 * @param input - manuscript claims artifact, compile-log artifact, and optional pass-rate threshold.
 * @param claimStatuses - map of `ClaimId` to `ClaimStatus` representing the evidence ledger state.
 * @param spec - resolved AI research pack specification.
 * @returns combined manuscript verification report with pass rate and findings.
 */
export async function checkManuscriptOffline(
  input: ManuscriptVerificationInput,
  claimStatuses: Readonly<Record<string, ClaimStatus>>,
  spec: AiResearchSpec,
): Promise<ManuscriptVerificationReport> {
  const minPassRate = input.minPassRate ?? spec.minManuscriptPassRate
  const verifierSettings = resolveSettings(VerifyConfig({
    overfullBoundPt: spec.overfullBoundPt,
    allowUnverifiedMacros: spec.allowUnverifiedMacros,
  }))
  const controller = new AbortController()
  const runtime: VerifierRuntime = {
    settings: verifierSettings,
    options: {
      claim: 'Offline manuscript verification',
      createdBy: { kind: 'system', id: EvidenceActorId('pack-ai-research') },
      session: SessionId('offline-manuscript-check'),
      seq: 0,
      cwd: '.',
      signal: controller.signal,
    },
    signal: controller.signal,
    process: {
      run: () => Promise.reject(
        new PackAiResearchError('Offline manuscript verification does not spawn subprocesses.', 'MANUSCRIPT_VERIFICATION_FAILED'),
      ),
    },
    files: {
      readText: () => Promise.reject(
        new PackAiResearchError('Offline manuscript verification requires inline text inputs.', 'MANUSCRIPT_VERIFICATION_FAILED'),
      ),
    },
    judge: {
      judge: () => Promise.reject(
        new PackAiResearchError('Offline manuscript verification does not invoke model judges.', 'MANUSCRIPT_VERIFICATION_FAILED'),
      ),
    },
    evidence: new OfflineClaimLookupEvidence(claimStatuses),
  }

  const parsedClaims = latexClaimsVerifier.schema.parse(input.claimsArtifact)
  const parsedLog = latexLogVerifier.schema.parse(mergeCompileLogArtifact(input.compileLogArtifact, spec))
  const claimsVerdict = await latexClaimsVerifier.run(parsedClaims, runtime)
  const logVerdict = await latexLogVerifier.run(parsedLog, runtime)

  const checks: ManuscriptCheckOutcome[] = [
    {
      verifier: 'latex-claim-consistency',
      status: claimsVerdict.status,
      passed: claimsVerdict.status === 'supported',
      findings: claimsVerdict.findings,
    },
    {
      verifier: 'latex-compile-log',
      status: logVerdict.status,
      passed: logVerdict.status === 'supported',
      findings: logVerdict.findings,
    },
  ]

  return assembleManuscriptReport(checks, minPassRate)
}
