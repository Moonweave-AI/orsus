/**
 * Ablation grid planner and experiment matrix generator for `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * Expands controlled baseline + ablation factor grids with seed arrays and budget caps, bridging
 * directly into `ctx.researchLoop` (`ExperimentSpec[]` and `spawnAblationFromManuscript`) and
 * `ctx.evidence` (`RunInput` reproducibility tuples).
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/ablation
 */

import {
  RunId,
  isContentHash,
  isValidCommit,
  isValidImageDigest,
  missingRunFields,
  type ContentHash,
  type EvidenceRunRecord,
  type EvidenceService,
  type Run,
  type RunInput,
} from '@moonweaveai/cantilune-experimental-evidence'
import type {
  BranchEnvMode,
  CampaignId,
  CampaignNodeId,
  ExperimentRole,
  ExperimentSpec,
  ResearchLoopService,
  SpawnAblationInput,
  SpawnAblationResult,
} from '@moonweaveai/cantilune-experimental-research-loop'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { AiResearchSpec } from './config.ts'
import { PackAiResearchError } from './errors.ts'

/** Strategy used to expand ablation factors relative to the baseline configuration. */
export type AblationExpansionStrategy = 'one-at-a-time' | 'full-factorial'

/** Primitive factor value accepted in an ablation parameter grid. */
export type AblationFactorValue = string | number | boolean

/** Request to expand an ablation grid into a validated experiment matrix. */
export interface AblationGridRequest {
  /** Human-readable name of the ablation study. */
  readonly name: string
  /** Baseline parameter values held fixed across controlled ablations. */
  readonly baseline: Readonly<Record<string, AblationFactorValue>>
  /** Optional display label for the baseline variant; defaults to `'baseline'`. */
  readonly baselineLabel?: string | undefined
  /** Candidate factor values to ablate; each key must exist in `baseline` or introduce a distinct variant value. */
  readonly factors: Readonly<Record<string, readonly AblationFactorValue[]>>
  /** Expansion strategy: `'one-at-a-time'` (default) varies one factor per ablation; `'full-factorial'` takes the Cartesian product. */
  readonly strategy?: AblationExpansionStrategy | undefined
  /** Optional random seeds overriding `spec.defaultSeeds`. */
  readonly seeds?: readonly number[] | undefined
  /** Command template executed per matrix entry (supports `{param}` and `{seed}` placeholders). */
  readonly commandTemplate: string
  /** Estimated USD cost per single run (one variant x one seed); must be non-negative. */
  readonly estimatedCostPerRunUsd: number
  /** Optional run ceiling overriding `spec.maxAblationRuns` (cannot exceed `spec.maxAblationRuns`). */
  readonly maxRuns?: number | undefined
  /** Optional spend ceiling in USD overriding `spec.maxExperimentCostUsd` (cannot exceed `spec.maxExperimentCostUsd`). */
  readonly maxCostUsd?: number | undefined
  /** Optional branch isolation mode overriding `spec.defaultBranchMode`. */
  readonly branchMode?: BranchEnvMode | undefined
  /** Optional MLflow experiment name recorded in entry metadata. */
  readonly mlflowExperiment?: string | undefined
}

/** One concrete variant + seed run inside a planned ablation matrix. */
export interface AblationMatrixEntry {
  /** Stable deterministic run key (`<slug>-seed-<seed>`). */
  readonly id: string
  /** Human-readable run title. */
  readonly title: string
  /** Role in `research-loop` (`'baseline'` or `'ablation'`). */
  readonly role: Extract<ExperimentRole, 'baseline' | 'ablation'>
  /** Label of the parameter configuration before seed expansion. */
  readonly variantLabel: string
  /** Factor keys modified relative to `baseline` (`[]` for the baseline variant). */
  readonly ablatedFactors: readonly string[]
  /** Resolved parameters for this run, including baseline values and ablated overrides. */
  readonly params: Readonly<Record<string, AblationFactorValue>>
  /** Explicit integer random seed for this run. */
  readonly seed: number
  /** Rendered execution command for this variant and seed. */
  readonly command: string
  /** Normalized campaign branch path slug checked against `excludes` edges. */
  readonly path: string
  /** Branch isolation mode for `research-loop`. */
  readonly branchMode: BranchEnvMode
  /** Estimated spend for this single run in US dollars. */
  readonly estimatedCostUsd: number
}

/** Validated, budget-checked ablation experiment matrix ready for `research-loop` and `evidence`. */
export interface AblationMatrixPlan {
  /** Study name. */
  readonly name: string
  /** Strategy used to generate variants. */
  readonly strategy: AblationExpansionStrategy
  /** Seeds applied across every variant. */
  readonly seeds: readonly number[]
  /** Number of baseline runs (`seeds.length`). */
  readonly baselineRunCount: number
  /** Number of ablation runs (`(variants - 1) * seeds.length`). */
  readonly ablationRunCount: number
  /** Total runs (`entries.length`). */
  readonly totalRuns: number
  /** Total estimated cost across all runs in US dollars. */
  readonly estimatedTotalCostUsd: number
  /** Applied run cap. */
  readonly maxRuns: number
  /** Applied budget cap in US dollars. */
  readonly maxCostUsd: number
  /** Concrete matrix entries, starting with baseline seeds followed by ablation variants. */
  readonly entries: readonly AblationMatrixEntry[]
  /** Ready-to-dispatch `ExperimentSpec[]` for `ctx.researchLoop`. */
  readonly experimentSpecs: readonly ExperimentSpec[]
}

/** Reproducibility inputs combined with an {@link AblationMatrixEntry} to produce an `evidence` `RunInput`. */
export interface AblationRunMetadata {
  /** 40- or 64-character lowercase hex Git commit hash. */
  readonly commit: string
  /** Optional SHA-256 hash of uncommitted patch on top of `commit`. */
  readonly patchHash?: ContentHash | undefined
  /** Digest-pinned container image reference (`sha256:<64 hex>`). */
  readonly imageDigest: string
  /** SHA-256 hash of the resolved `pixi.lock` / lockfile. */
  readonly lockfileHash: ContentHash
  /** SHA-256 hash of the dataset split artifact. */
  readonly datasetHash: ContentHash
  /** SHA-256 hash of the emitted metrics artifact. */
  readonly metricsHash: ContentHash
  /** Epoch milliseconds when the run started. */
  readonly startedAt: number
  /** Epoch milliseconds when the run ended. */
  readonly endedAt: number
}

/** Input to {@link dispatchAblationGrid} bridging a planned matrix into `ctx.researchLoop`. */
export interface DispatchAblationInput {
  /** Owning campaign identifier. */
  readonly campaignId: CampaignId
  /** Target `manuscript-section` node suspended until the ablation grid lands. */
  readonly sectionNodeId: CampaignNodeId
  /** Reason the manuscript section requires the planned baseline and ablations. */
  readonly reason: string
  /** Validated ablation matrix produced by {@link planAblationGrid}. */
  readonly plan: AblationMatrixPlan
}

interface VariantCombination {
  readonly role: Extract<ExperimentRole, 'baseline' | 'ablation'>
  readonly label: string
  readonly ablatedFactors: readonly string[]
  readonly params: Readonly<Record<string, AblationFactorValue>>
}

const PLACEHOLDER_PATTERN = /\{([a-zA-Z0-9_.-]+)\}/gu

function slugify(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return cleaned === '' ? 'variant' : cleaned
}

function renderCommandTemplate(
  template: string,
  params: Readonly<Record<string, AblationFactorValue>>,
  seed: number,
): string {
  const trimmed = template.trim()
  if (trimmed === '') {
    throw new PackAiResearchError('Ablation commandTemplate must be non-empty.', 'ABLATION_PLAN_INVALID')
  }
  const unresolved: string[] = []
  const rendered = trimmed.replace(PLACEHOLDER_PATTERN, (_match, rawKey: string) => {
    if (rawKey === 'seed') return String(seed)
    const value = params[rawKey]
    if (value === undefined) {
      unresolved.push(rawKey)
      return `{${rawKey}}`
    }
    return String(value)
  })
  if (unresolved.length > 0) {
    throw new PackAiResearchError(
      `Ablation commandTemplate references unknown placeholder(s): ${unresolved.join(', ')}.`,
      'ABLATION_PLAN_INVALID',
    )
  }
  return rendered
}

function paramsSignature(params: Readonly<Record<string, AblationFactorValue>>): string {
  const keys = Object.keys(params).sort()
  return JSON.stringify(keys.map(key => [key, params[key]]))
}

function expandVariants(
  baseline: Readonly<Record<string, AblationFactorValue>>,
  baselineLabel: string,
  factors: Readonly<Record<string, readonly AblationFactorValue[]>>,
  strategy: AblationExpansionStrategy,
): readonly VariantCombination[] {
  const factorEntries = Object.entries(factors)
  if (factorEntries.length === 0) {
    throw new PackAiResearchError('Ablation grid requires at least one ablation factor.', 'ABLATION_PLAN_INVALID')
  }

  for (const [factorName, values] of factorEntries) {
    if (factorName.trim() === '') {
      throw new PackAiResearchError('Ablation factor names must be non-empty.', 'ABLATION_PLAN_INVALID')
    }
    if (values.length === 0) {
      throw new PackAiResearchError(`Ablation factor "${factorName}" must declare at least one candidate value.`, 'ABLATION_PLAN_INVALID')
    }
  }

  const seen = new Set<string>()
  const baselineSig = paramsSignature(baseline)
  seen.add(baselineSig)

  const variants: VariantCombination[] = [
    {
      role: 'baseline',
      label: baselineLabel,
      ablatedFactors: [],
      params: { ...baseline },
    },
  ]

  if (strategy === 'one-at-a-time') {
    for (const [factorName, values] of factorEntries) {
      for (const value of values) {
        const nextParams: Record<string, AblationFactorValue> = { ...baseline, [factorName]: value }
        const sig = paramsSignature(nextParams)
        if (seen.has(sig)) continue
        seen.add(sig)
        variants.push({
          role: 'ablation',
          label: `${factorName}=${String(value)}`,
          ablatedFactors: [factorName],
          params: nextParams,
        })
      }
    }
  } else {
    // Full factorial across all declared factors (including baseline values if present in factor lists).
    let combinations: Array<{ readonly params: Record<string, AblationFactorValue>; readonly changed: string[] }> = [
      { params: { ...baseline }, changed: [] },
    ]
    for (const [factorName, values] of factorEntries) {
      const nextLevel: Array<{ readonly params: Record<string, AblationFactorValue>; readonly changed: string[] }> = []
      const baselineValue = baseline[factorName]
      const distinctValues: AblationFactorValue[] = []
      if (baselineValue !== undefined) distinctValues.push(baselineValue)
      for (const value of values) {
        if (!distinctValues.includes(value)) distinctValues.push(value)
      }
      for (const combo of combinations) {
        for (const value of distinctValues) {
          const changed = baselineValue === value ? combo.changed : [...combo.changed, factorName]
          nextLevel.push({
            params: { ...combo.params, [factorName]: value },
            changed,
          })
        }
      }
      combinations = nextLevel
    }

    for (const combo of combinations) {
      const sig = paramsSignature(combo.params)
      if (seen.has(sig)) continue
      seen.add(sig)
      const label = combo.changed.map(key => `${key}=${String(combo.params[key])}`).join('+')
      variants.push({
        role: 'ablation',
        label: label === '' ? 'ablation' : label,
        ablatedFactors: combo.changed,
        params: combo.params,
      })
    }
  }

  if (variants.length < 2) {
    throw new PackAiResearchError(
      'Ablation grid produced no distinct ablation variants beyond the baseline; provide at least one factor value different from baseline.',
      'ABLATION_PLAN_INVALID',
    )
  }

  return variants
}

function toJsonParams(
  entry: {
    readonly variantLabel: string
    readonly ablatedFactors: readonly string[]
    readonly params: Readonly<Record<string, AblationFactorValue>>
    readonly seed: number
    readonly mlflowExperiment?: string | undefined
  },
): Readonly<Record<string, JsonValue>> {
  const out: Record<string, JsonValue> = {
    variant: entry.variantLabel,
    seed: entry.seed,
    ablatedFactors: [...entry.ablatedFactors],
  }
  if (entry.mlflowExperiment !== undefined && entry.mlflowExperiment.trim() !== '') {
    out['mlflowExperiment'] = entry.mlflowExperiment.trim()
  }
  for (const [key, value] of Object.entries(entry.params)) {
    out[`param.${key}`] = value
  }
  return out
}

/**
 * Expand and validate an ablation experiment grid against deployment run and cost caps, producing
 * deterministic matrix entries and ready-to-dispatch `ExperimentSpec[]` records for `ctx.researchLoop`.
 * @param request - study name, baseline config, ablation factors, seeds, command template, and cost estimate.
 * @param spec - resolved deployment specification providing default seeds, branch mode, and hard caps.
 * @returns validated ablation matrix plan with both `baseline` and `ablation` specs.
 * @throws PackAiResearchError `ABLATION_PLAN_INVALID` or `ABLATION_BUDGET_EXCEEDED` on invalid input or cap overflow.
 */
export function planAblationGrid(request: AblationGridRequest, spec: AiResearchSpec): AblationMatrixPlan {
  const name = request.name.trim()
  if (name === '') {
    throw new PackAiResearchError('Ablation grid name must be non-empty.', 'ABLATION_PLAN_INVALID')
  }
  if (Object.keys(request.baseline).length === 0) {
    throw new PackAiResearchError('Ablation grid requires a non-empty baseline parameter map.', 'ABLATION_PLAN_INVALID')
  }
  if (!Number.isFinite(request.estimatedCostPerRunUsd) || request.estimatedCostPerRunUsd < 0) {
    throw new PackAiResearchError('estimatedCostPerRunUsd must be a non-negative finite number.', 'ABLATION_PLAN_INVALID')
  }

  const rawSeeds = request.seeds ?? spec.defaultSeeds
  const seeds: number[] = []
  for (const seed of rawSeeds) {
    if (!Number.isInteger(seed) || seed < 0) {
      throw new PackAiResearchError(`Invalid ablation seed "${String(seed)}": must be a non-negative integer.`, 'ABLATION_PLAN_INVALID')
    }
    if (!seeds.includes(seed)) seeds.push(seed)
  }
  if (seeds.length === 0) {
    throw new PackAiResearchError('Ablation grid requires at least one random seed.', 'ABLATION_PLAN_INVALID')
  }

  const maxRuns = request.maxRuns ?? spec.maxAblationRuns
  if (!Number.isInteger(maxRuns) || maxRuns < 2 || maxRuns > spec.maxAblationRuns) {
    throw new PackAiResearchError(
      `Requested maxRuns (${String(maxRuns)}) must be an integer in [2, ${String(spec.maxAblationRuns)}].`,
      'ABLATION_PLAN_INVALID',
    )
  }

  const maxCostUsd = request.maxCostUsd ?? spec.maxExperimentCostUsd
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0 || maxCostUsd > spec.maxExperimentCostUsd) {
    throw new PackAiResearchError(
      `Requested maxCostUsd (${String(maxCostUsd)}) must be in (0, ${String(spec.maxExperimentCostUsd)}].`,
      'ABLATION_PLAN_INVALID',
    )
  }

  const strategy = request.strategy ?? 'one-at-a-time'
  const baselineLabel = request.baselineLabel?.trim() || 'baseline'
  const branchMode = request.branchMode ?? spec.defaultBranchMode
  const variants = expandVariants(request.baseline, baselineLabel, request.factors, strategy)
  const totalRuns = variants.length * seeds.length

  if (totalRuns > maxRuns) {
    throw new PackAiResearchError(
      `Ablation grid "${name}" expands to ${String(totalRuns)} runs (${String(variants.length)} variants x ${String(seeds.length)} seeds), exceeding maxRuns=${String(maxRuns)}.`,
      'ABLATION_BUDGET_EXCEEDED',
    )
  }

  const estimatedTotalCostUsd = Number((totalRuns * request.estimatedCostPerRunUsd).toFixed(6))
  if (estimatedTotalCostUsd > maxCostUsd) {
    throw new PackAiResearchError(
      `Ablation grid "${name}" estimated cost $${estimatedTotalCostUsd.toFixed(2)} exceeds maxCostUsd=$${maxCostUsd.toFixed(2)}.`,
      'ABLATION_BUDGET_EXCEEDED',
    )
  }

  const studySlug = slugify(name)
  const entries: AblationMatrixEntry[] = []
  const experimentSpecs: ExperimentSpec[] = []

  for (const variant of variants) {
    const variantSlug = slugify(variant.label)
    for (const seed of seeds) {
      const command = renderCommandTemplate(request.commandTemplate, variant.params, seed)
      const id = `${studySlug}-${variantSlug}-seed-${String(seed)}`
      const title = `${name}: ${variant.label} (seed ${String(seed)})`
      const path = `${studySlug}/${variant.role}/${variantSlug}/seed-${String(seed)}`
      const entry: AblationMatrixEntry = {
        id,
        title,
        role: variant.role,
        variantLabel: variant.label,
        ablatedFactors: variant.ablatedFactors,
        params: variant.params,
        seed,
        command,
        path,
        branchMode,
        estimatedCostUsd: request.estimatedCostPerRunUsd,
      }
      entries.push(entry)
      experimentSpecs.push({
        title,
        summary: variant.role === 'baseline'
          ? `Baseline control run for ${name} (seed ${String(seed)})`
          : `Ablation (${variant.ablatedFactors.join(', ')}) for ${name}: ${variant.label} (seed ${String(seed)})`,
        role: variant.role,
        path,
        command,
        branchMode,
        params: toJsonParams({
          variantLabel: variant.label,
          ablatedFactors: variant.ablatedFactors,
          params: variant.params,
          seed,
          mlflowExperiment: request.mlflowExperiment,
        }),
      })
    }
  }

  const baselineRunCount = seeds.length
  const ablationRunCount = totalRuns - baselineRunCount

  return {
    name,
    strategy,
    seeds,
    baselineRunCount,
    ablationRunCount,
    totalRuns,
    estimatedTotalCostUsd,
    maxRuns,
    maxCostUsd,
    entries,
    experimentSpecs,
  }
}

/**
 * Convert a validated {@link AblationMatrixPlan} into a {@link SpawnAblationInput} payload for
 * `ctx.researchLoop.spawnAblationFromManuscript()`.
 * @param input - target campaign, suspended manuscript section, reason, and planned matrix.
 * @returns structured `SpawnAblationInput` ready for `ctx.researchLoop`.
 */
export function toSpawnAblationInput(input: DispatchAblationInput): SpawnAblationInput {
  if (input.plan.baselineRunCount < 1 || input.plan.ablationRunCount < 1) {
    throw new PackAiResearchError(
      'Ablation plan must contain at least one baseline and one ablation run before dispatching.',
      'ABLATION_PLAN_INVALID',
    )
  }
  return {
    campaignId: input.campaignId,
    sectionNodeId: input.sectionNodeId,
    reason: input.reason,
    experiments: input.plan.experimentSpecs,
  }
}

/**
 * Dispatch a validated ablation matrix directly into `ctx.researchLoop.spawnAblationFromManuscript()`.
 * @param researchLoop - mounted `ctx.researchLoop` service.
 * @param input - target campaign, manuscript section, reason, and planned matrix.
 * @returns spawned experiment nodes, edges, and suspended section record.
 */
export function dispatchAblationGrid(
  researchLoop: Pick<ResearchLoopService, 'spawnAblationFromManuscript'>,
  input: DispatchAblationInput,
): Promise<SpawnAblationResult> {
  return researchLoop.spawnAblationFromManuscript(toSpawnAblationInput(input))
}

/**
 * Construct a complete `evidence` {@link RunInput} reproducibility tuple from one matrix entry and
 * its measured reproducibility hashes. Fails loudly if any tuple field is malformed or incomplete.
 * @param entry - planned matrix entry carrying the deterministic `seed` and `command`.
 * @param metadata - git commit, image digest, lockfile hash, dataset hash, metrics hash, and timestamps.
 * @returns validated complete {@link RunInput} ready for `ctx.evidence.recordRun()`.
 * @throws PackAiResearchError `ABLATION_PLAN_INVALID` when any reproducibility field is invalid or missing.
 */
export function buildEvidenceRunInput(
  entry: AblationMatrixEntry,
  metadata: AblationRunMetadata,
): RunInput {
  if (!isValidCommit(metadata.commit)) {
    throw new PackAiResearchError(`Invalid git commit "${metadata.commit}": expected 40- or 64-char lowercase hex.`, 'ABLATION_PLAN_INVALID')
  }
  if (!isValidImageDigest(metadata.imageDigest)) {
    throw new PackAiResearchError(`Invalid imageDigest "${metadata.imageDigest}": expected "sha256:<64 hex>".`, 'ABLATION_PLAN_INVALID')
  }
  if (!isContentHash(metadata.lockfileHash)) {
    throw new PackAiResearchError('lockfileHash must be a 64-char lowercase SHA-256 hex digest.', 'ABLATION_PLAN_INVALID')
  }
  if (!isContentHash(metadata.datasetHash)) {
    throw new PackAiResearchError('datasetHash must be a 64-char lowercase SHA-256 hex digest.', 'ABLATION_PLAN_INVALID')
  }
  if (!isContentHash(metadata.metricsHash)) {
    throw new PackAiResearchError('metricsHash must be a 64-char lowercase SHA-256 hex digest.', 'ABLATION_PLAN_INVALID')
  }
  if (metadata.patchHash !== undefined && !isContentHash(metadata.patchHash)) {
    throw new PackAiResearchError('patchHash must be a 64-char lowercase SHA-256 hex digest when provided.', 'ABLATION_PLAN_INVALID')
  }
  if (!Number.isInteger(metadata.startedAt) || !Number.isInteger(metadata.endedAt) || metadata.endedAt < metadata.startedAt) {
    throw new PackAiResearchError('Run timestamps must be integer epoch milliseconds with endedAt >= startedAt.', 'ABLATION_PLAN_INVALID')
  }

  const runInput: RunInput = {
    commit: metadata.commit,
    patchHash: metadata.patchHash,
    imageDigest: metadata.imageDigest,
    lockfileHash: metadata.lockfileHash,
    seed: String(entry.seed),
    command: entry.command,
    datasetHash: metadata.datasetHash,
    metricsHash: metadata.metricsHash,
    startedAt: metadata.startedAt,
    endedAt: metadata.endedAt,
  }

  const missing = missingRunFields({ id: RunId('pending'), ...runInput })
  if (missing.length > 0) {
    throw new PackAiResearchError(
      `Ablation run tuple is missing required fields: ${missing.join(', ')}.`,
      'ABLATION_PLAN_INVALID',
    )
  }

  return runInput
}

/**
 * Record a completed ablation matrix entry in `ctx.evidence` and assert the returned record holds a
 * complete {@link Run} reproducibility tuple.
 * @param evidence - mounted `ctx.evidence` service.
 * @param entry - matrix entry that executed.
 * @param metadata - reproducibility hashes and timestamps captured during execution.
 * @returns stored complete {@link Run} record.
 */
export async function recordAblationEvidenceRun(
  evidence: Pick<EvidenceService, 'recordRun'>,
  entry: AblationMatrixEntry,
  metadata: AblationRunMetadata,
): Promise<Run> {
  const input = buildEvidenceRunInput(entry, metadata)
  const stored: EvidenceRunRecord = await evidence.recordRun(input)
  const missing = missingRunFields(stored)
  if (missing.length > 0) {
    throw new PackAiResearchError(
      `Evidence service returned an incomplete run tuple (${stored.id}): missing ${missing.join(', ')}.`,
      'ABLATION_PLAN_INVALID',
    )
  }
  return stored as Run
}
