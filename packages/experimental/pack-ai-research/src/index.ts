/**
 * AI research domain pack (Flagship Pack #1): mounts `ctx.aiResearchPack` via `ctx.effect()`,
 * providing controlled baseline-plus-ablation grid planning bridged to `ctx.researchLoop` and
 * `ctx.evidence`, MLflow/DVC reproducibility tuple validation, evidence-backed experiment reports
 * and LaTeX macro generation, manuscript verification (`latex-claim-consistency` and
 * `latex-compile-log`), a human-approved `publish` safety classifier for releases and pull requests
 * or pushes on others' repositories on `ctx.autonomy`, four bundled AI research Agent Skills on
 * `ctx.skills`, and resident role/duty templates.
 * @module @moonweaveai/orsus-experimental-pack-ai-research
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type { ClaimStatus, EvidenceService, Run } from '@moonweaveai/orsus-experimental-evidence'
import type { ResearchLoopService, SpawnAblationResult } from '@moonweaveai/orsus-experimental-research-loop'
import type { VerifierService, VerifyOptions } from '@moonweaveai/orsus-experimental-verify'
import type {} from '@moonweaveai/orsus-skill'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import {
  buildEvidenceRunInput,
  dispatchAblationGrid,
  planAblationGrid,
  recordAblationEvidenceRun,
  toSpawnAblationInput,
  type AblationGridRequest,
  type AblationMatrixEntry,
  type AblationMatrixPlan,
  type AblationRunMetadata,
  type DispatchAblationInput,
} from './ablation.ts'
import { Config, resolveAiResearchConfig, type AiResearchSpec, type ConfigInput } from './config.ts'
import { PackAiResearchError } from './errors.ts'
import {
  checkManuscriptOffline,
  generateExperimentReport,
  validateReproducibilityTuple,
  verifyManuscript,
  type ExperimentReport,
  type ExperimentReportRequest,
  type ManuscriptVerificationInput,
  type ManuscriptVerificationReport,
  type ReproducibilityTupleInput,
  type ReproducibilityValidationResult,
} from './report.ts'
import {
  classifyAiResearchCall,
  evaluateAiResearchCallSafety,
  type AiResearchSafetyDecision,
} from './safety.ts'
import { loadAiResearchSkills } from './skills.ts'
import { createAiResearchTools } from './tools.ts'
import {
  AI_RESEARCH_DUTY_TEMPLATES,
  AI_RESEARCH_ROLE_TEMPLATES,
  type AiResearchDutyTemplate,
  type AiResearchRoleTemplate,
} from './templates.ts'

export * from './ablation.ts'
export * from './config.ts'
export * from './errors.ts'
export * from './report.ts'
export * from './safety.ts'
export * from './skills.ts'
export * from './templates.ts'
export * from './tools.ts'

/** High-level AI research pack service mounted on `ctx.aiResearchPack`. */
export interface AiResearchPackService {
  /** Validated deployment specification. */
  readonly spec: AiResearchSpec
  /** Resident role templates shipped by the AI research pack. */
  readonly roleTemplates: readonly AiResearchRoleTemplate[]
  /** Standing duty templates shipped by the AI research pack. */
  readonly dutyTemplates: readonly AiResearchDutyTemplate[]
  /**
   * Expand and budget-check a baseline-plus-ablation factor grid into deterministic runs and `ExperimentSpec[]`.
   * @param request - study name, baseline config, ablation factors, seeds, command template, and cost estimate.
   * @returns validated ablation matrix plan.
   */
  planAblationGrid(request: AblationGridRequest): AblationMatrixPlan
  /**
   * Dispatch a validated ablation grid to `ctx.researchLoop.spawnAblationFromManuscript()`.
   * @param input - target campaign, suspended manuscript section, reason, and planned matrix.
   * @param researchLoop - optional explicit service override; defaults to mounted `ctx.researchLoop`.
   * @returns spawned experiment nodes, edges, and suspended section record.
   */
  dispatchAblationGrid(
    input: DispatchAblationInput,
    researchLoop?: Pick<ResearchLoopService, 'spawnAblationFromManuscript'>,
  ): Promise<SpawnAblationResult>
  /**
   * Record one completed matrix run in `ctx.evidence` with a validated reproducibility tuple.
   * @param entry - planned matrix entry that ran.
   * @param metadata - git commit, image digest, lockfile/dataset/metrics hashes, and timestamps.
   * @param evidence - optional explicit service override; defaults to mounted `ctx.evidence`.
   * @returns stored complete `Run` record.
   */
  recordAblationRun(
    entry: AblationMatrixEntry,
    metadata: AblationRunMetadata,
    evidence?: Pick<EvidenceService, 'recordRun'>,
  ): Promise<Run>
  /**
   * Validate an evidence run tuple plus optional MLflow and DVC traces.
   * @param input - run tuple fields and optional MLflow/DVC metadata.
   * @returns structured reproducibility validation result.
   */
  validateReproducibilityTuple(input: ReproducibilityTupleInput): ReproducibilityValidationResult
  /**
   * Generate an evidence-backed experiment report, LaTeX macro definitions, and macro-to-claim map.
   * @param request - report title, hypothesis, primary metric, optional `asOf`, and measured observations.
   * @returns structured experiment report.
   */
  generateExperimentReport(request: ExperimentReportRequest): ExperimentReport
  /**
   * Verify a manuscript through `ctx.verifiers` (`latex-claim-consistency` and `latex-compile-log`).
   * @param input - claims artifact, compile-log artifact, and optional pass-rate floor.
   * @param options - verification attribution (actor, session, seq, cwd, signal).
   * @param verifiers - optional explicit service override; defaults to mounted `ctx.verifiers`.
   * @returns combined manuscript verification report and pass rate.
   */
  verifyManuscript(
    input: ManuscriptVerificationInput,
    options: Omit<VerifyOptions, 'claim'>,
    verifiers?: Pick<VerifierService, 'verifyDetailed'>,
  ): Promise<ManuscriptVerificationReport>
  /**
   * Run deterministic offline manuscript verification against an explicit claim status map.
   * @param input - inline claims and compile-log artifacts.
   * @param claimStatuses - map of `ClaimId` to `ClaimStatus`.
   * @returns combined manuscript verification report and pass rate.
   */
  checkManuscriptOffline(
    input: ManuscriptVerificationInput,
    claimStatuses: Readonly<Record<string, ClaimStatus>>,
  ): Promise<ManuscriptVerificationReport>
  /**
   * Evaluate whether a tool call requires human-approved `publish` (external release or foreign-repo PR/push).
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @param tool - optional tool definition carrying `mcpServer`.
   * @returns structured safety verdict.
   */
  classifyCall(toolName: string, input: unknown, tool?: Readonly<ToolDefinition>): AiResearchSafetyDecision
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** AI research pack service providing ablation planning, report/manuscript verification, safety classification, and templates. */
    aiResearchPack: AiResearchPackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'ai-research'

/** Cordis plugin name. */
export const name = 'pack-ai-research'

/** Required Cordis services; optional integrations (`autonomy`, `skills`, `researchLoop`, `evidence`, `verifiers`) attach dynamically. */
export const inject: string[] = []

/** Same-process overrides accepted by {@link createAiResearchPackPlugin}. */
export interface AiResearchPackPluginOptions {
  /** Override directory URL for loading bundled `skills/<name>/SKILL.md` files. */
  readonly skillsRoot?: URL | undefined
}

/** Cordis plugin object returned by {@link createAiResearchPackPlugin}. */
export interface AiResearchPackPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Validate configuration and mount `ctx.aiResearchPack`, the `publish` safety classifier on
   * `ctx.autonomy`, and the four bundled Agent Skills on `ctx.skills`.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: ConfigInput): void
}

/**
 * Build an AI research pack Cordis plugin over explicit same-process overrides for testing.
 * @param options - optional `skillsRoot` override.
 * @returns Cordis plugin object.
 */
export function createAiResearchPackPlugin(options: AiResearchPackPluginOptions): AiResearchPackPlugin {
  return {
    name,
    inject,
    Config,
    apply(ctx, config) {
      mountAiResearchPack(ctx, resolveAiResearchConfig(config), options)
    },
  }
}

/**
 * Validate configuration and mount `ctx.aiResearchPack` via `ctx.effect()`, register the external
 * `publish` and foreign-repository PR/push classifier on `ctx.autonomy` when mounted, and register
 * the four bundled AI research Agent Skills on `ctx.skills` when mounted.
 * @param ctx - Host Cordis context.
 * @param config - plugin configuration from `cordis.yml` or programmatic callers.
 * @throws PackAiResearchError `PACK_AI_RESEARCH_CONFIG` before any service or effect registers.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  mountAiResearchPack(ctx, resolveAiResearchConfig(config), {})
}

function mountAiResearchPack(ctx: Context, spec: AiResearchSpec, options: AiResearchPackPluginOptions): void {
  const bundledSkills = loadAiResearchSkills(options.skillsRoot)
  const safetyOptions = {
    ownedRepositories: spec.ownedRepositories,
    publishHosts: spec.publishHosts,
    shellTools: spec.shellTools,
    commandArguments: spec.commandArguments,
  }

  const service: AiResearchPackService = {
    spec,
    roleTemplates: AI_RESEARCH_ROLE_TEMPLATES,
    dutyTemplates: AI_RESEARCH_DUTY_TEMPLATES,
    planAblationGrid: request => planAblationGrid(request, spec),
    dispatchAblationGrid: (input, researchLoop) => {
      const target = researchLoop ?? ctx.get('researchLoop')
      if (target === undefined) {
        return Promise.reject(new PackAiResearchError('ctx.researchLoop is not mounted; mount @moonweaveai/orsus-experimental-research-loop to dispatch ablations.', 'ABLATION_PLAN_INVALID'))
      }
      return dispatchAblationGrid(target, input)
    },
    recordAblationRun: (entry, metadata, evidence) => {
      const target = evidence ?? ctx.get('evidence')
      if (target === undefined) {
        return Promise.reject(new PackAiResearchError('ctx.evidence is not mounted; mount @moonweaveai/orsus-experimental-evidence to record runs.', 'ABLATION_PLAN_INVALID'))
      }
      return recordAblationEvidenceRun(target, entry, metadata)
    },
    validateReproducibilityTuple: input => validateReproducibilityTuple(input),
    generateExperimentReport: request => generateExperimentReport(request),
    verifyManuscript: (input, verifyOptions, verifiers) => {
      const target = verifiers ?? ctx.get('verifiers')
      if (target === undefined) {
        return Promise.reject(new PackAiResearchError('ctx.verifiers is not mounted; mount @moonweaveai/orsus-experimental-verify to record manuscript verification claims.', 'MANUSCRIPT_VERIFICATION_FAILED'))
      }
      return verifyManuscript(target, input, spec, verifyOptions)
    },
    checkManuscriptOffline: (input, claimStatuses) => checkManuscriptOffline(input, claimStatuses, spec),
    classifyCall: (toolName, input, tool) => evaluateAiResearchCallSafety({ toolName, input, tool }, safetyOptions),
  }

  ctx.effect(function* () {
    yield ctx.provide('aiResearchPack', service)
  }, 'pack-ai-research.service')

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(
      () => scope.autonomy.registerClassifier(call => classifyAiResearchCall(call, safetyOptions)),
      'pack-ai-research.autonomy',
    )
  })

  ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-ai-research.skills')
  })

  ctx.inject(['tools'], (scope) => {
    const tools = createAiResearchTools(service)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/orsus-experimental-pack-ai-research', effect: 'read' })
      }
    }, 'pack-ai-research.tools')
  })

  // Keep direct helper imports referenced for tree-shaking clarity.
  void buildEvidenceRunInput
  void toSpawnAblationInput
}
