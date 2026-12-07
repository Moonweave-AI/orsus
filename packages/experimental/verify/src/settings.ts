/**
 * Resolved deployment settings of the verifier registry. `resolveSettings` is the one place where configuration
 * becomes the values verifiers read, and it rejects incomplete settings when the plugin loads.
 * @module @moonweaveai/cantilune-experimental-verify/settings
 */

import type { Command, ModelRoute } from './ports.ts'

/** Fields of the plugin configuration that {@link resolveSettings} reads. */
export interface SettingsInput {
  readonly maxFileBytes: number
  readonly processTimeoutMs: number
  readonly processGraceMs: number
  readonly maxOutputBytes: number
  readonly maxExcerptChars: number
  readonly maxFindings: number
  readonly maxDataRows: number
  readonly leanCommand: readonly string[]
  readonly z3Command: readonly string[]
  readonly pythonCommand: readonly string[]
  readonly subagentProvider: string
  readonly rubricProvider: string
  readonly rubricModel: string
  readonly crossModelProvider: string
  readonly crossModelModel: string
  readonly overfullBoundPt: number
  readonly headlineEnvironments: readonly string[]
  readonly tableEnvironments: readonly string[]
  readonly exemptLiterals: readonly string[]
  readonly allowUnverifiedMacros: boolean
}

/** Validated settings read by verifiers. */
export interface VerifierSettings {
  /** Largest file read from the environment, in bytes. */
  readonly maxFileBytes: number
  /** Milliseconds before a verification process is terminated. */
  readonly processTimeoutMs: number
  /** Milliseconds a terminated process has to exit. */
  readonly processGraceMs: number
  /** Bytes of each output stream retained from the tail. */
  readonly maxOutputBytes: number
  /** Longest excerpt recorded on a claim source, in UTF-16 code units. */
  readonly maxExcerptChars: number
  /** Most findings a verdict lists; the rest are counted in one summary finding. */
  readonly maxFindings: number
  /** Most rows the `data` verifier reads. */
  readonly maxDataRows: number
  /** Program and arguments that run Lean 4 over standard input. */
  readonly leanCommand: Command
  /** Program and arguments that run Z3 over standard input. */
  readonly z3Command: Command
  /** Program and arguments that run Python, to which the SymPy script is appended. */
  readonly pythonCommand: Command
  /** Registered subagent provider that runs judges in this process. */
  readonly subagentProvider: string
  /** Model route of the `rubric` judge, or `undefined` when none is configured. */
  readonly rubric: ModelRoute | undefined
  /** Model route of the `cross-model` reviewer, or `undefined` when none is configured. */
  readonly crossModel: ModelRoute | undefined
  /** Overfull box size in points above which `latex-compile-log` reports a finding. */
  readonly overfullBoundPt: number
  /** LaTeX environments whose literal numbers are headline claims. */
  readonly headlineEnvironments: readonly string[]
  /** LaTeX environments whose cells are table values. */
  readonly tableEnvironments: readonly string[]
  /** Literals that `latex-claim-consistency` accepts without a macro. */
  readonly exemptLiterals: readonly string[]
  /** Whether a macro whose claim is `unverified` passes `latex-claim-consistency`. */
  readonly allowUnverifiedMacros: boolean
}

function route(field: string, provider: string, model: string): ModelRoute | undefined {
  if (provider === '' && model === '') return undefined
  if (provider === '' || model === '') {
    throw new Error(`verify: ${field}Provider and ${field}Model must be set together`)
  }
  return { provider, model }
}

function command(field: string, argv: readonly string[]): Command {
  const [program, ...args] = argv
  if (program === undefined || program === '') throw new Error(`verify: ${field} must start with a program`)
  return [program, ...args]
}

/**
 * Turn the validated configuration into verifier settings.
 * @param input - validated plugin configuration.
 * @returns settings with model routes and commands resolved.
 * @throws Error when a model route is half set or a command lacks its program, before anything registers.
 */
export function resolveSettings(input: SettingsInput): VerifierSettings {
  return {
    maxFileBytes: input.maxFileBytes,
    processTimeoutMs: input.processTimeoutMs,
    processGraceMs: input.processGraceMs,
    maxOutputBytes: input.maxOutputBytes,
    maxExcerptChars: input.maxExcerptChars,
    maxFindings: input.maxFindings,
    maxDataRows: input.maxDataRows,
    leanCommand: command('leanCommand', input.leanCommand),
    z3Command: command('z3Command', input.z3Command),
    pythonCommand: command('pythonCommand', input.pythonCommand),
    subagentProvider: input.subagentProvider,
    rubric: route('rubric', input.rubricProvider, input.rubricModel),
    crossModel: route('crossModel', input.crossModelProvider, input.crossModelModel),
    overfullBoundPt: input.overfullBoundPt,
    headlineEnvironments: input.headlineEnvironments,
    tableEnvironments: input.tableEnvironments,
    exemptLiterals: input.exemptLiterals,
    allowUnverifiedMacros: input.allowUnverifiedMacros,
  }
}
