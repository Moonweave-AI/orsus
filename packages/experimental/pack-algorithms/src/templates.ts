/**
 * Validated role and duty templates shipped by the algorithms domain pack.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/templates
 */

import { AlgorithmsPackError } from './errors.ts'
import type { AlgorithmsSkillName } from './skills.ts'

/** Built-in algorithms pack role template identifiers. */
export const ALGORITHM_ROLE_IDS = [
  'algorithm-engineer',
  'performance-optimizer',
  'combinatorial-modeler',
] as const

/** One of {@link ALGORITHM_ROLE_IDS}. */
export type AlgorithmRoleId = (typeof ALGORITHM_ROLE_IDS)[number]

/** Built-in algorithms pack duty template identifiers. */
export const ALGORITHM_DUTY_IDS = [
  'correctness-audit',
  'hotpath-evolution',
  'solver-verification',
] as const

/** One of {@link ALGORITHM_DUTY_IDS}. */
export type AlgorithmDutyId = (typeof ALGORITHM_DUTY_IDS)[number]

/** Role template describing an algorithmic specialist agent. */
export interface AlgorithmRoleTemplate {
  /** Stable lowercase kebab-case identifier. */
  readonly id: string
  /** Human-readable role title. */
  readonly title: string
  /** Concise statement of the role's scope. */
  readonly summary: string
  /** Concrete responsibilities carried by this role. */
  readonly responsibilities: readonly string[]
  /** Bundled skills mounted by default for this role. */
  readonly skills: readonly AlgorithmsSkillName[]
  /** Default duty template identifiers owned by this role. */
  readonly duties: readonly string[]
  /** Required tools or atoms expected in the role's preset. */
  readonly requiredAtoms: readonly string[]
  /** Operational invariants the role must uphold. */
  readonly invariants: readonly string[]
}

/** Duty template describing a repeatable verification, optimization, or solver-checking workflow. */
export interface AlgorithmDutyTemplate {
  /** Stable lowercase kebab-case identifier. */
  readonly id: string
  /** Human-readable duty title. */
  readonly title: string
  /** Concise description of the duty's deliverable. */
  readonly summary: string
  /** Role template identifier that owns this duty by default. */
  readonly defaultRole: string
  /** Trigger kind describing when the duty runs. */
  readonly trigger: 'on-change' | 'scheduled' | 'on-demand'
  /** Bundled skills applied during the duty. */
  readonly skills: readonly AlgorithmsSkillName[]
  /** Concrete step-by-step procedure. */
  readonly procedure: string
  /** Verifiable acceptance criteria required before reporting completion. */
  readonly acceptanceCriteria: readonly string[]
}

const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function failTemplate(kind: 'role' | 'duty', id: string, reason: string): never {
  throw new AlgorithmsPackError(`pack-algorithms ${kind} template "${id}": ${reason}`, 'ALGORITHMS_TEMPLATE_INVALID')
}

/**
 * Validate an {@link AlgorithmRoleTemplate} and return it unchanged.
 * @param template - role template to validate.
 * @returns the validated role template.
 * @throws AlgorithmsPackError `ALGORITHMS_TEMPLATE_INVALID` when required fields are empty or malformed.
 */
export function validateAlgorithmRoleTemplate(template: AlgorithmRoleTemplate): AlgorithmRoleTemplate {
  if (!KEBAB_CASE.test(template.id)) failTemplate('role', template.id, 'id must be lowercase kebab-case')
  if (template.title.trim().length === 0) failTemplate('role', template.id, 'title must not be empty')
  if (template.summary.trim().length === 0) failTemplate('role', template.id, 'summary must not be empty')
  if (template.responsibilities.length === 0) failTemplate('role', template.id, 'must list at least one responsibility')
  if (template.skills.length === 0) failTemplate('role', template.id, 'must reference at least one skill')
  if (template.duties.length === 0) failTemplate('role', template.id, 'must reference at least one duty')
  if (template.requiredAtoms.length === 0) failTemplate('role', template.id, 'must list at least one required atom')
  if (template.invariants.length === 0) failTemplate('role', template.id, 'must declare at least one invariant')
  return template
}

/**
 * Validate an {@link AlgorithmDutyTemplate} and return it unchanged.
 * @param template - duty template to validate.
 * @returns the validated duty template.
 * @throws AlgorithmsPackError `ALGORITHMS_TEMPLATE_INVALID` when required fields are empty or malformed.
 */
export function validateAlgorithmDutyTemplate(template: AlgorithmDutyTemplate): AlgorithmDutyTemplate {
  if (!KEBAB_CASE.test(template.id)) failTemplate('duty', template.id, 'id must be lowercase kebab-case')
  if (template.title.trim().length === 0) failTemplate('duty', template.id, 'title must not be empty')
  if (template.summary.trim().length === 0) failTemplate('duty', template.id, 'summary must not be empty')
  if (!KEBAB_CASE.test(template.defaultRole)) failTemplate('duty', template.id, 'defaultRole must be lowercase kebab-case')
  if (template.skills.length === 0) failTemplate('duty', template.id, 'must reference at least one skill')
  if (template.procedure.trim().length === 0) failTemplate('duty', template.id, 'procedure must not be empty')
  if (template.acceptanceCriteria.length === 0) failTemplate('duty', template.id, 'must declare at least one acceptance criterion')
  return template
}

/** Algorithm Engineer role template: specification-driven design, invariant proofs, sanitizers, and differential oracles. */
export const ALGORITHM_ENGINEER_ROLE: AlgorithmRoleTemplate = validateAlgorithmRoleTemplate({
  id: 'algorithm-engineer',
  title: 'Algorithm Engineer',
  summary: 'Implements exact and approximate algorithms from formal specifications, proves invariants and complexity bounds, and verifies implementations against brute-force differential oracles and sanitizers.',
  responsibilities: [
    'Derive loop invariants, edge-case behavior, overflow limits, and asymptotic complexity bounds before coding.',
    'Write a small brute-force reference oracle and run seeded differential and property tests via ctx.verifiers.',
    'Compile C++23 with ASan/UBSan/TSan or run Rust debug/clippy checks and Valgrind before claiming correctness.',
  ],
  skills: ['implement-and-prove-algorithm'],
  duties: ['correctness-audit'],
  requiredAtoms: ['@moonweaveai/cantilune-experimental-verify', '@moonweaveai/cantilune-experimental-pack-algorithms'],
  invariants: [
    'Every implementation ships with an executable differential oracle or property test recorded in ctx.evidence.',
    'Shrunk counterexamples are preserved in the edge-case corpus.',
  ],
})

/** Performance Optimizer role template: counter-measured hot-path optimization via perf stat, cgroup RSS, and ctx.evolve. */
export const PERFORMANCE_OPTIMIZER_ROLE: AlgorithmRoleTemplate = validateAlgorithmRoleTemplate({
  id: 'performance-optimizer',
  title: 'Performance Optimizer',
  summary: 'Profiles hot paths with hardware instruction counters, Cachegrind, and FlameGraph, drives bounded evolution through ctx.evolve, and plots empirical scaling against theoretical curves via ctx.render.',
  responsibilities: [
    'Lock down correctness with a differential oracle before measuring or modifying hot paths.',
    'Measure retired instructions (perf stat) and peak RSS (cgroup memory.peak or /usr/bin/time) across repeated runs.',
    'Run ctx.evolve under strict generation, evaluation, and cost caps and visualize seed-vs-evolved scaling with ctx.render.',
  ],
  skills: ['optimize-hot-path-counters', 'implement-and-prove-algorithm'],
  duties: ['hotpath-evolution'],
  requiredAtoms: [
    '@moonweaveai/cantilune-experimental-evolve',
    '@moonweaveai/cantilune-experimental-verify',
    '@moonweaveai/cantilune-experimental-render',
    '@moonweaveai/cantilune-experimental-pack-algorithms',
  ],
  invariants: [
    'Ranking always requires positive instructionWeight and peak RSS measurement; wall-clock time alone is refused.',
    'No speedup claim is accepted without differential oracle agreement and repeated-run stability checks.',
  ],
})

/** Combinatorial Modeler role template: LP/MIP, SAT, and SMT formulation with independent solution checking. */
export const COMBINATORIAL_MODELER_ROLE: AlgorithmRoleTemplate = validateAlgorithmRoleTemplate({
  id: 'combinatorial-modeler',
  title: 'Combinatorial Modeler',
  summary: 'Models discrete optimization, scheduling, routing, and verification problems as LP/MIP (HiGHS, SCIP, OR-Tools), SAT (Kissat, CaDiCaL), or SMT (Z3) and checks returned solutions independently.',
  responsibilities: [
    'Choose the right solver paradigm and write tight formulations validated before solver invocation.',
    'Validate encodings against brute-force enumeration on small instances.',
    'Parse solver outputs and independently verify clause satisfaction, feasibility, integrality, and objective values.',
  ],
  skills: ['model-mip-sat-smt'],
  duties: ['solver-verification'],
  requiredAtoms: ['@moonweaveai/cantilune-experimental-verify', '@moonweaveai/cantilune-experimental-pack-algorithms'],
  invariants: [
    'Every solver model passes syntax validation prior to solver execution.',
    'Every claimed feasible or optimal assignment is independently verified against the original problem constraints.',
  ],
})

/** Built-in role templates of the algorithms pack. */
export const ALGORITHMS_ROLE_TEMPLATES: readonly AlgorithmRoleTemplate[] = [
  ALGORITHM_ENGINEER_ROLE,
  PERFORMANCE_OPTIMIZER_ROLE,
  COMBINATORIAL_MODELER_ROLE,
]

/** Correctness audit duty template: differential oracle and sanitizer verification sweep. */
export const CORRECTNESS_AUDIT_DUTY: AlgorithmDutyTemplate = validateAlgorithmDutyTemplate({
  id: 'correctness-audit',
  title: 'Correctness Audit',
  summary: 'Runs brute-force differential oracles, property tests, and sanitizer builds against candidate algorithm implementations.',
  defaultRole: 'algorithm-engineer',
  trigger: 'on-change',
  skills: ['implement-and-prove-algorithm'],
  procedure: 'Generate a deterministic differential harness comparing candidate against brute-force oracle on edge cases and seeded random inputs, compile with ASan/UBSan (or TSan when concurrent), and record the executable verdict in ctx.evidence.',
  acceptanceCriteria: [
    'Zero counterexamples across all configured edge cases and seeded random cases.',
    'Zero sanitizer errors or Valgrind memory diagnostics.',
    'Verification verdict recorded through ctx.verifiers.',
  ],
})

/** Hot-path evolution duty template: counter-measured ctx.evolve optimization and complexity plot generation. */
export const HOTPATH_EVOLUTION_DUTY: AlgorithmDutyTemplate = validateAlgorithmDutyTemplate({
  id: 'hotpath-evolution',
  title: 'Hot-Path Evolution',
  summary: 'Runs bounded ctx.evolve optimization scored by perf stat instruction counts and peak RSS, then renders empirical complexity plots.',
  defaultRole: 'performance-optimizer',
  trigger: 'on-demand',
  skills: ['optimize-hot-path-counters'],
  procedure: 'Construct an instruction-count evaluator via buildInstructionCountEvaluator, execute ctx.evolve.run within budget caps, verify stability and differential oracle equivalence, and emit seed-vs-evolved complexity plots via buildComplexityPlotSpec and ctx.render.',
  acceptanceCriteria: [
    'Best candidate strictly improves composite instruction/RSS score over the seed.',
    'Repeated-run instruction and RSS spreads remain within configured stability tolerances.',
    'Empirical scaling plot overlays measured points with theoretical O(n), O(n log n), and O(n^2) curves.',
  ],
})

/** Solver verification duty template: syntax validation and independent solution checking for MIP/SAT/SMT runs. */
export const SOLVER_VERIFICATION_DUTY: AlgorithmDutyTemplate = validateAlgorithmDutyTemplate({
  id: 'solver-verification',
  title: 'Solver Verification',
  summary: 'Validates DIMACS CNF, SMT-LIB2, and LP/MIP formulations and independently verifies solver models or primal solutions.',
  defaultRole: 'combinatorial-modeler',
  trigger: 'on-change',
  skills: ['model-mip-sat-smt'],
  procedure: 'Validate model text with validateSolverModel, execute the target solver (Kissat, CaDiCaL, Z3, HiGHS, SCIP, or OR-Tools), parse solver output, and independently verify all constraints and objective values.',
  acceptanceCriteria: [
    'Model passes syntax validation with zero errors.',
    'Returned SAT assignment satisfies 100% of CNF clauses or MIP/SMT solution satisfies all constraints within tolerance.',
  ],
})

/** Built-in duty templates of the algorithms pack. */
export const ALGORITHMS_DUTY_TEMPLATES: readonly AlgorithmDutyTemplate[] = [
  CORRECTNESS_AUDIT_DUTY,
  HOTPATH_EVOLUTION_DUTY,
  SOLVER_VERIFICATION_DUTY,
]
