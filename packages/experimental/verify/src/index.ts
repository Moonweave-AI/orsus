/**
 * Verifier registry (`ctx.verifiers`): registered verifiers check artifacts and record each verdict as an
 * evidence claim with `verifier` set. Built-ins are `executable`, `rubric`, `cross-model`, `formal`, `data`,
 * `latex-claim-consistency`, and `latex-compile-log`. External tools run through the Session's process seam.
 * @module @moonweaveai/cantilune-experimental-verify
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-fs'
import type {} from '@moonweaveai/cantilune-subagent'
import type {} from '@moonweaveai/cantilune-subprocess'
import z from '@moonweaveai/schemastery'
import { crossModelVerifier } from './builtins/cross-model.ts'
import { dataVerifier } from './builtins/data.ts'
import { executableVerifier } from './builtins/executable.ts'
import { formalVerifier } from './builtins/formal.ts'
import { latexClaimsVerifier } from './builtins/latex-claims.ts'
import { latexLogVerifier } from './builtins/latex-log.ts'
import { rubricVerifier } from './builtins/rubric.ts'
import {
  lookupPorts,
  type FilePort,
  type JudgePort,
  type ProcessPort,
} from './ports.ts'
import { VerifierServiceImpl } from './service.ts'
import { resolveSettings, type SettingsInput } from './settings.ts'

export * from './errors.ts'
export * from './types.ts'
export type * from './ports.ts'
export { filePortOver, judgePortOver, lookupPorts, processPortOver } from './ports.ts'
export { resolveSettings, type SettingsInput, type VerifierSettings } from './settings.ts'
export { VerifierServiceImpl, type VerifierServiceOptions } from './service.ts'
export { executableVerifier, type ExecutableArtifact } from './builtins/executable.ts'
export { rubricVerifier, rubricPrompt, type RubricArtifact } from './builtins/rubric.ts'
export { crossModelVerifier, crossModelPrompt, type CrossModelArtifact } from './builtins/cross-model.ts'
export { formalVerifier, SYMPY_SCRIPT, type FormalArtifact } from './builtins/formal.ts'
export { dataVerifier, type DataArtifact } from './builtins/data.ts'
export { latexClaimsVerifier, definedMacros, type LatexClaimsArtifact } from './builtins/latex-claims.ts'
export { latexLogVerifier, unwrapTexLog, type LatexLogArtifact, type TexLogLine } from './builtins/latex-log.ts'

/** Cordis plugin name. */
export const name = 'verify'

/** Services required before `ctx.verifiers` mounts. */
export const inject = ['evidence']

/** Deployment configuration of `@moonweaveai/cantilune-experimental-verify`. */
export interface Config {
  /** Largest file read from the environment, in bytes. */
  maxFileBytes: number
  /** Milliseconds before a verification process is terminated. */
  processTimeoutMs: number
  /** Milliseconds a terminated process has to exit. */
  processGraceMs: number
  /** Bytes of each process output stream retained from the tail. */
  maxOutputBytes: number
  /** Longest excerpt recorded on a claim source, in UTF-16 code units. */
  maxExcerptChars: number
  /** Most findings one verdict lists. */
  maxFindings: number
  /** Most rows the `data` verifier reads. */
  maxDataRows: number
  /** Program and arguments that run Lean 4 over standard input; the working directory holds the Lake project with Mathlib. */
  leanCommand: string[]
  /** Program and arguments that run Z3 over standard input. */
  z3Command: string[]
  /** Program and arguments that run Python with SymPy installed. */
  pythonCommand: string[]
  /** Registered subagent provider that runs judges in this process. */
  subagentProvider: string
  /** Model provider route of the `rubric` judge; empty with an empty `rubricModel` disables it. */
  rubricProvider: string
  /** Model id of the `rubric` judge. */
  rubricModel: string
  /** Model provider route of the `cross-model` reviewer; empty with an empty `crossModelModel` disables it. */
  crossModelProvider: string
  /** Model id of the `cross-model` reviewer. */
  crossModelModel: string
  /** Overfull box size in points above which `latex-compile-log` reports a finding. */
  overfullBoundPt: number
  /** LaTeX environments whose literal numbers are headline claims. */
  headlineEnvironments: string[]
  /** LaTeX environments whose cells are table values. */
  tableEnvironments: string[]
  /** Literals that `latex-claim-consistency` accepts without a macro. */
  exemptLiterals: string[]
  /** Whether a generated macro whose claim is unverified passes `latex-claim-consistency`. */
  allowUnverifiedMacros: boolean
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const command = (...argv: string[]): z<string[]> => z.array(z.string().min(1)).min(1).default(argv)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxFileBytes: z.number().step(1).min(1).default(8_388_608),
  processTimeoutMs: z.number().step(1).min(1).default(600_000),
  processGraceMs: z.number().step(1).min(1).default(5000),
  maxOutputBytes: z.number().step(1).min(1).default(262_144),
  maxExcerptChars: z.number().step(1).min(1).default(1000),
  maxFindings: z.number().step(1).min(2).default(50),
  maxDataRows: z.number().step(1).min(1).default(100_000),
  leanCommand: command('lake', 'env', 'lean', '--stdin'),
  z3Command: command('z3', '-in'),
  pythonCommand: command('python3'),
  subagentProvider: z.string().min(1).default('spawn'),
  rubricProvider: z.string().default(''),
  rubricModel: z.string().default(''),
  crossModelProvider: z.string().default(''),
  crossModelModel: z.string().default(''),
  overfullBoundPt: z.number().min(0).default(5),
  headlineEnvironments: z.array(z.string().min(1)).default(['abstract']),
  tableEnvironments: z.array(z.string().min(1)).default(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable']),
  exemptLiterals: z.array(z.string().min(1)).default([]),
  allowUnverifiedMacros: z.boolean().default(false),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxFileBytes', 'processTimeoutMs', 'processGraceMs', 'maxOutputBytes', 'maxExcerptChars', 'maxFindings', 'maxDataRows',
  'leanCommand', 'z3Command', 'pythonCommand', 'subagentProvider', 'rubricProvider', 'rubricModel', 'crossModelProvider',
  'crossModelModel', 'overfullBoundPt', 'headlineEnvironments', 'tableEnvironments', 'exemptLiterals', 'allowUnverifiedMacros',
]

/** Same-process dependencies accepted by {@link createVerifyPlugin}; each absent port is built over the matching Cordis service. */
export interface VerifyPluginOptions {
  /** Process runner; defaults to `ctx.subprocess`. */
  readonly process?: ProcessPort | undefined
  /** File reader; defaults to `ctx.fs`. */
  readonly files?: FilePort | undefined
  /** Model judge; defaults to `ctx.subagents`. */
  readonly judge?: JudgePort | undefined
}

/** Cordis plugin object providing `ctx.verifiers`. */
export interface VerifyPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.verifiers` and register the built-in verifiers.
   * @param ctx - Host Cordis context with `evidence`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration holds an unknown key or a half-set model route, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the verify plugin over explicit same-process ports; the module itself is the plugin over the Cordis services.
 * @param options - process runner, file reader, and judge.
 * @returns Cordis plugin object.
 */
export function createVerifyPlugin(options: VerifyPluginOptions): VerifyPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

const claimedVerifyRoots = new WeakSet<object>()

/**
 * Mount `ctx.verifiers` and register the built-in verifiers over the Session's `subprocess`, `fs`, and `subagents`.
 * @param ctx - Host Cordis context with `evidence`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration holds an unknown key or a half-set model route, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {}, true)
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: VerifyPluginOptions, dedupeRoot = false): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`verify: unknown config key "${unknownKey}"`)
  const settings = resolveSettings(config satisfies SettingsInput)
  if (dedupeRoot) {
    if (claimedVerifyRoots.has(ctx.root)) return
    claimedVerifyRoots.add(ctx.root)
    ctx.effect(() => () => { claimedVerifyRoots.delete(ctx.root) }, 'verify.root-claim')
  }
  const defaults = lookupPorts({ subprocess: () => ctx.get('subprocess'), fs: () => ctx.get('fs'), subagents: () => ctx.get('subagents') }, settings)
  const service = new VerifierServiceImpl({
    evidence: ctx.evidence,
    settings,
    process: options.process ?? defaults.process,
    files: options.files ?? defaults.files,
    judge: options.judge ?? defaults.judge,
  })
  // Cordis runs yielded disposers in reverse: withdraw `ctx.verifiers`, then abort running verifications and wait for them.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield ctx.provide('verifiers', service)
  }, 'verify.service')
  ctx.effect(function* () {
    yield service.register('executable', executableVerifier)
    yield service.register('rubric', rubricVerifier)
    yield service.register('cross-model', crossModelVerifier)
    yield service.register('formal', formalVerifier)
    yield service.register('data', dataVerifier)
    yield service.register('latex-claim-consistency', latexClaimsVerifier)
    yield service.register('latex-compile-log', latexLogVerifier)
  }, 'verify.builtins')
}
