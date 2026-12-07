/**
 * Resolved deployment settings of the benchmark runner. `resolveSettings` is the one place where configuration
 * becomes the values the service reads, and it rejects unusable settings when the plugin loads.
 * @module @moonweaveai/cantilune-experimental-bench/settings
 */

import { isAbsolute } from 'node:path'
import type { EgressPosture } from '@moonweaveai/cantilune-experimental-environment'

/* jscpd:ignore-start -- the input mirrors the settings field by field; the settings add the converted units. */
/** Fields of the plugin configuration that {@link resolveSettings} reads. */
export interface SettingsInput {
  readonly costCapUsd: number
  readonly capWindowHours: number
  readonly regressionTolerance: number
  readonly taskTimeoutSeconds: number
  readonly providers: readonly string[] | undefined
  readonly network: EgressPosture
  readonly workspacePath: string
  readonly suites: readonly string[]
  readonly datasets: Readonly<Record<string, string>>
  readonly runner: 'bound-session' | 'external'
  readonly agentPreset: string | undefined
  readonly artifactDirectory: string | undefined
  readonly artifactMaxBytes: number
  readonly execOutputMaxBytes: number
  readonly execGraceSeconds: number
}

/** Validated settings the service reads. */
export interface BenchSettings {
  /** Amount in USD that the owner ledger allows bench runs to spend inside one cap window. */
  readonly costCapUsd: number
  /** Cap window in milliseconds; results finished inside it count against the cap. */
  readonly capWindowMs: number
  /** Largest accepted drop of the pass rate against the baseline, absolute. */
  readonly regressionTolerance: number
  /** Milliseconds one task may last, from provisioning to the grade. */
  readonly taskTimeoutMs: number
  /** Preference-ordered isolated provider kinds, or `undefined` for the providers of `ctx.environments`. */
  readonly providers: readonly string[] | undefined
  /** Network posture of task environments. */
  readonly network: EgressPosture
  /** Absolute POSIX path of the task workspace volume. */
  readonly workspacePath: string
  /** Module specifiers of suites loaded when the plugin starts. */
  readonly suites: readonly string[]
  /** Absolute Host directory of a locally provided dataset copy, by suite id. */
  readonly datasets: Readonly<Record<string, string>>
  /** `bound-session` builds the production runner; `external` leaves registration to a provider. */
  readonly runner: 'bound-session' | 'external'
  /** Agent preset the production runner mounts, or `undefined` for the registry default. */
  readonly agentPreset: string | undefined
  /** Absolute Host directory that keeps Session logs and declared files, or `undefined` with `external`. */
  readonly artifactDirectory: string | undefined
  /** Largest declared file kept, in bytes. */
  readonly artifactMaxBytes: number
  /** Largest number of bytes kept per output stream of one process. */
  readonly execOutputMaxBytes: number
  /** Milliseconds a terminated process has to exit before the helper stops waiting. */
  readonly execGraceMs: number
}

/* jscpd:ignore-end */

const MS_PER_HOUR = 3_600_000

/**
 * Turn the validated configuration into service settings.
 * @param input - validated plugin configuration.
 * @returns settings with the cap window and task timeout in milliseconds.
 * @throws Error when `providers` is empty, repeats a kind, or names `host`; when `workspacePath` is not an absolute
 *   POSIX path; when `suites` repeats a specifier; or when a `datasets` key is not a kebab-case suite id or its value is
 *   not an absolute path.
 */
export function resolveSettings(input: SettingsInput): BenchSettings {
  const { providers, workspacePath, suites } = input
  if (providers !== undefined) {
    if (providers.length === 0) throw new Error('bench: providers must name at least one provider or be omitted.')
    const repeated = providers.find((kind, index) => providers.indexOf(kind) !== index)
    if (repeated !== undefined) throw new Error(`bench: providers repeats provider "${repeated}".`)
    if (providers.includes('host')) throw new Error('bench: providers must not name "host"; a task runs in an isolated environment.')
  }
  if (!workspacePath.startsWith('/') || workspacePath.includes('\\')) {
    throw new Error('bench: workspacePath must be an absolute POSIX path.')
  }
  const repeatedSuite = suites.find((specifier, index) => suites.indexOf(specifier) !== index)
  if (repeatedSuite !== undefined) throw new Error(`bench: suites repeats "${repeatedSuite}".`)
  for (const [suite, directory] of Object.entries(input.datasets)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(suite)) throw new Error(`bench: datasets key "${suite}" is not a kebab-case suite id.`)
    if (!isAbsolute(directory) || directory.includes('\0')) throw new Error(`bench: datasets entry "${suite}" must be an absolute path.`)
  }
  return {
    costCapUsd: input.costCapUsd,
    capWindowMs: input.capWindowHours * MS_PER_HOUR,
    regressionTolerance: input.regressionTolerance,
    taskTimeoutMs: input.taskTimeoutSeconds * 1_000,
    providers,
    network: input.network,
    workspacePath,
    suites,
    datasets: input.datasets,
    runner: input.runner,
    agentPreset: input.agentPreset,
    artifactDirectory: input.artifactDirectory,
    artifactMaxBytes: input.artifactMaxBytes,
    execOutputMaxBytes: input.execOutputMaxBytes,
    execGraceMs: input.execGraceSeconds * 1_000,
  }
}
