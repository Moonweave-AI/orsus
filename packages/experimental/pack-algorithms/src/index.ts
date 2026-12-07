/**
 * Algorithms domain pack (`ctx.algorithmsPack`): differential oracle and property-test harness builders
 * for `ctx.evolve` and `ctx.verifiers`, counter-based instruction-count and peak-RSS evaluator specs,
 * Vega-Lite and SVG complexity plot generators for `ctx.render`, SAT/SMT/MIP solver helpers, bundled
 * Agent Skills, and role/duty templates.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evolve'
import type {} from '@moonweaveai/cantilune-experimental-render'
import type {} from '@moonweaveai/cantilune-experimental-verify'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { buildComplexityPlotSpec, type ComplexityPlotRequest, type ComplexityPlotSpec } from './complexity-plot.ts'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import {
  buildDifferentialHarness,
  buildInstructionCountEvaluator,
  type DifferentialHarnessRequest,
  type DifferentialHarnessSpec,
  type InstructionCountEvaluatorPlan,
  type InstructionCountEvaluatorRequest,
} from './harness.ts'
import { loadBundledAlgorithmsSkills } from './skills.ts'
import {
  parseMipSolverOutput,
  parseSatSolverOutput,
  parseSmtSolverOutput,
  validateSolverModel,
  verifyDimacsModel,
  type DimacsVerificationResult,
  type MipSolverKind,
  type MipSolverResult,
  type SatSolverKind,
  type SatSolverResult,
  type SmtSolverResult,
  type SolverModelFormat,
  type SolverValidationResult,
} from './solvers.ts'
import {
  ALGORITHMS_DUTY_TEMPLATES,
  ALGORITHMS_ROLE_TEMPLATES,
  type AlgorithmDutyTemplate,
  type AlgorithmRoleTemplate,
} from './templates.ts'
import { createAlgorithmsTools } from './tools.ts'
import { createSolverModelVerifier, SOLVER_MODEL_VERIFIER_KIND } from './verifier.ts'

export * from './errors.ts'
export * from './config.ts'
export * from './harness.ts'
export * from './complexity-plot.ts'
export * from './solvers.ts'
export * from './templates.ts'
export * from './skills.ts'
export * from './tools.ts'
export * from './verifier.ts'

/** Service provided at `ctx.algorithmsPack`. */
export interface AlgorithmsPackService {
  /** Validated deployment configuration of the algorithms pack. */
  readonly config: ResolvedConfig

  /**
   * Build a deterministic differential oracle and property-test harness for `ctx.evolve` and `ctx.verifiers`.
   * @param request - language, candidate/oracle paths, seed, cases, and sanitizer mode.
   * @returns runnable harness specification, script, and `executable` verifier artifact.
   */
  buildDifferentialHarness(request: DifferentialHarnessRequest): DifferentialHarnessSpec

  /**
   * Build a counter-based (`perf stat` instruction counts + cgroup/time peak RSS) evaluator plan for `ctx.evolve`.
   * @param request - benchmark command, correctness checks or harness, tolerances, and weights.
   * @returns `evaluator` and `measure` configuration for `ctx.evolve`.
   */
  buildInstructionCountEvaluator(request: InstructionCountEvaluatorRequest): InstructionCountEvaluatorPlan

  /**
   * Build Vega-Lite and SVG complexity scaling plot specifications for `ctx.render`.
   * @param request - chart title, metric, empirical series, and theoretical reference curves.
   * @returns render request, Vega-Lite spec, standalone SVG, and per-series log-log fits.
   */
  buildComplexityPlotSpec(request: ComplexityPlotRequest): ComplexityPlotSpec

  /**
   * Validate a DIMACS CNF, SMT-LIB2, or CPLEX LP/MIP solver model within the configured byte budget.
   * @param format - solver model format.
   * @param text - model source text.
   * @returns structured validation summary with diagnostics.
   */
  validateSolverModel(format: SolverModelFormat, text: string): SolverValidationResult

  /**
   * Parse Kissat or CaDiCaL SAT Competition output.
   * @param text - raw solver output.
   * @param solver - explicit solver name or `'auto'`.
   * @returns parsed status, variable assignment, and optional telemetry.
   */
  parseSatOutput(text: string, solver?: SatSolverKind): SatSolverResult

  /**
   * Independently verify a variable assignment against every clause of a DIMACS CNF formula.
   * @param cnfText - DIMACS CNF source text.
   * @param assignment - map from 1-based variable id to truth value.
   * @returns satisfaction verdict and unsatisfied clause indices.
   */
  verifyDimacsModel(cnfText: string, assignment: Readonly<Record<number, boolean>>): DimacsVerificationResult

  /**
   * Parse Z3 SMT-LIB2 output including status, `(define-fun ...)` bindings, unsat core, and errors.
   * @param text - raw Z3 output.
   * @returns structured SMT result.
   */
  parseSmtOutput(text: string): SmtSolverResult

  /**
   * Parse HiGHS, SCIP, or OR-Tools LP/MIP solver output.
   * @param text - raw solver output.
   * @param solver - explicit solver kind or `'auto'`.
   * @returns structured MIP status, objective value, and primal variable values.
   */
  parseMipOutput(text: string, solver?: MipSolverKind): MipSolverResult

  /**
   * List all built-in role templates of the algorithms pack.
   * @returns role templates in definition order.
   */
  roles(): readonly AlgorithmRoleTemplate[]

  /**
   * Look up one role template by id.
   * @param id - role template id (for example `algorithm-engineer`).
   * @returns matching role template, or `undefined`.
   */
  role(id: string): AlgorithmRoleTemplate | undefined

  /**
   * List built-in duty templates, optionally filtered by default role id.
   * @param roleId - optional role template id filter.
   * @returns matching duty templates.
   */
  duties(roleId?: string): readonly AlgorithmDutyTemplate[]

  /**
   * Look up one duty template by id.
   * @param id - duty template id (for example `hotpath-evolution`).
   * @returns matching duty template, or `undefined`.
   */
  duty(id: string): AlgorithmDutyTemplate | undefined

  /**
   * Return the loaded bundled Agent Skills registrations shipped by this pack.
   * @returns bundled skills in declaration order.
   */
  skills(): readonly SkillRegistration[]
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Algorithms pack helpers: differential harnesses, instruction-count evaluators, complexity plots, solver tools, and templates. */
    algorithmsPack: AlgorithmsPackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'algorithms'

/** Cordis plugin name. */
export const name = 'pack-algorithms'

/** Required services before `ctx.algorithmsPack` mounts; `skills` and `verifiers` attach optionally when mounted. */
export const inject: readonly string[] = []

/** Default implementation of {@link AlgorithmsPackService}. */
export class AlgorithmsPackServiceImpl implements AlgorithmsPackService {
  private readonly bundledSkills: readonly SkillRegistration[]

  /**
   * @param config - validated plugin settings.
   * @param bundledSkills - loaded bundled Agent Skills registrations.
   */
  constructor(
    readonly config: ResolvedConfig,
    bundledSkills: readonly SkillRegistration[],
  ) {
    this.bundledSkills = bundledSkills
  }

  buildDifferentialHarness(request: DifferentialHarnessRequest): DifferentialHarnessSpec {
    return buildDifferentialHarness(request, this.config)
  }

  buildInstructionCountEvaluator(request: InstructionCountEvaluatorRequest): InstructionCountEvaluatorPlan {
    return buildInstructionCountEvaluator(request, this.config)
  }

  buildComplexityPlotSpec(request: ComplexityPlotRequest): ComplexityPlotSpec {
    return buildComplexityPlotSpec({
      width: this.config.defaultPlotWidth,
      height: this.config.defaultPlotHeight,
      ...request,
    })
  }

  validateSolverModel(format: SolverModelFormat, text: string): SolverValidationResult {
    return validateSolverModel(format, text, this.config.maxSolverInputBytes)
  }

  parseSatOutput(text: string, solver: SatSolverKind = 'auto'): SatSolverResult {
    return parseSatSolverOutput(text, solver)
  }

  verifyDimacsModel(cnfText: string, assignment: Readonly<Record<number, boolean>>): DimacsVerificationResult {
    return verifyDimacsModel(cnfText, assignment)
  }

  parseSmtOutput(text: string): SmtSolverResult {
    return parseSmtSolverOutput(text)
  }

  parseMipOutput(text: string, solver: MipSolverKind = 'auto'): MipSolverResult {
    return parseMipSolverOutput(text, solver)
  }

  roles(): readonly AlgorithmRoleTemplate[] {
    return [...ALGORITHMS_ROLE_TEMPLATES]
  }

  role(id: string): AlgorithmRoleTemplate | undefined {
    return ALGORITHMS_ROLE_TEMPLATES.find(template => template.id === id)
  }

  duties(roleId?: string): readonly AlgorithmDutyTemplate[] {
    return roleId === undefined
      ? [...ALGORITHMS_DUTY_TEMPLATES]
      : ALGORITHMS_DUTY_TEMPLATES.filter(template => template.defaultRole === roleId)
  }

  duty(id: string): AlgorithmDutyTemplate | undefined {
    return ALGORITHMS_DUTY_TEMPLATES.find(template => template.id === id)
  }

  skills(): readonly SkillRegistration[] {
    return [...this.bundledSkills]
  }
}

/**
 * Mount `ctx.algorithmsPack` and register bundled skills and the `solver-model` verifier when `ctx.skills`
 * or `ctx.verifiers` are mounted.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws AlgorithmsPackError when configuration or bundled skills are invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const bundledSkills = loadBundledAlgorithmsSkills(import.meta.url)
  const service = new AlgorithmsPackServiceImpl(resolved, bundledSkills)

  ctx.effect(function* () {
    yield ctx.provide('algorithmsPack', service)
  }, 'pack-algorithms.service')

  ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-algorithms.skills')
  })

  ctx.inject(['verifiers'], (scope) => {
    if (!scope.verifiers.kinds().includes(SOLVER_MODEL_VERIFIER_KIND)) {
      scope.effect(function* () {
        yield scope.verifiers.register(
          SOLVER_MODEL_VERIFIER_KIND,
          createSolverModelVerifier(resolved.maxSolverInputBytes),
        )
      }, 'pack-algorithms.verifier')
    }
  })

  ctx.inject(['tools'], (scope) => {
    const tools = createAlgorithmsTools(service)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-experimental-pack-algorithms', effect: 'read' })
      }
    }, 'pack-algorithms.tools')
  })
}
