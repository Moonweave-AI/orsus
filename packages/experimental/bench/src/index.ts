/**
 * Benchmark runner (`ctx.bench`): suites declare a task loader, environment image, setup script, agent preset,
 * grader, and cost estimate; each task runs in a fresh ephemeral environment through an Agent bound to it. Results
 * are stored per run, task, model, and pack version with cost and duration, exported as JSON, gated against a stored
 * baseline, and refused when the estimate exceeds the remaining cost cap.
 * @module @moonweaveai/orsus-experimental-bench
 */

import { stat } from 'node:fs/promises'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-session-query'
import type {} from '@moonweaveai/orsus-experimental-heartbeat'
import type {} from '@moonweaveai/orsus-experimental-intervention'
import type {} from '@moonweaveai/orsus-experimental-media'
import type {} from '@moonweaveai/orsus-user-approval'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import type { EgressPosture } from '@moonweaveai/orsus-experimental-environment'
import { ArtifactStore, prepareArtifactDirectory } from './artifacts.ts'
import { createBoundSessionRunner } from './bound-session.ts'
import { BenchError } from './errors.ts'
import { createEnvironmentExecPort, type EnvironmentExecPort } from './exec.ts'
import type { BenchRunId } from './ids.ts'
import { openBenchResultDomain, openBenchRunDomain } from './schema.ts'
import { BenchServiceImpl } from './service.ts'
import { resolveSettings, type SettingsInput } from './settings.ts'
import { isSuiteFactory, SuiteOptions, type SuiteOptionsInput } from './suite-options.ts'
import { resolveTraceSettings, TraceConfig, type TraceConfigInput } from './traces/config.ts'
import { interventionFeedback, sessionQueryReader } from './traces/sources.ts'
import type { ApprovalClassifier } from './traces/types.ts'
import type { BenchService, BenchSuite, ExecPort, TaskRunner } from './types.ts'

export * from './errors.ts'
export * from './ids.ts'
export { checkRequirements, isSuiteFactory, SuiteOptions, type BenchSuiteFactory, type SuiteFactoryInput, type SuiteOptionsInput, type SuiteRequirement } from './suite-options.ts'
export * from './schema.ts'
export { createEnvironmentExecPort, EnvironmentExecPort, MAX_EXEC_STDIN_BYTES, type EnvironmentExecOptions } from './exec.ts'
export { createBoundSessionRunner, type BoundSessionRunnerOptions } from './bound-session.ts'
export { ArtifactStore } from './artifacts.ts'
export { headlessRunner, type HeadlessRunnerOptions, type SessionHandle } from './headless.ts'
export {
  createBenchLauncherPlugin,
  DEFAULT_D1_BENCHMARK_CAP_USD,
  resolveCampaignSpec,
  runBenchCampaign,
  type BenchCampaignMode,
  type BenchCampaignRequest,
  type BenchCampaignResult,
  type BenchCampaignSpec,
  type BenchLauncherOptions,
  type BenchLauncherPlugin,
  type BenchSuiteCampaignOutcome,
} from './launcher.ts'
export {
  assertDatasetLicenseConfirmed,
  convertDatasetRelease,
  convertDatasetReleaseFile,
  DATASET_CONVERTER_SUITES,
  getDatasetConverter,
  listDatasetConverters,
  sha256Hex,
  type ConvertDatasetBytesRequest,
  type ConvertDatasetFileRequest,
  type DatasetConversionResult,
  type DatasetConverterDescriptor,
  type DatasetFileConversionResult,
  type DatasetLicensePolicy,
  type DatasetLicenseRecord,
  type DatasetSuiteId,
} from './datasets/converters.ts'
export { checkThresholds, evaluatePack, exactAnswerGrade, isWithinTolerance, loadBundledPackSuite, loadPackSuite, nonBlankStrings, packEvalManifestSchema, packSuiteFromManifest, packTaskAnswer, parseAnswerJsonObject, type PackAnswerInput, type PackEvalManifest, type PackEvaluation, type PackSuite, type PackThresholds, type PackVerdict } from './pack.ts'
export { packTemplateChecks, type PackTemplateChecks } from './pack-templates.ts'
export { proactiveDecisionInputFields } from './suites/scenarios.ts'
export { resolveSettings, type BenchSettings, type SettingsInput } from './settings.ts'
export { BenchServiceImpl, type BenchEnvironments, type BenchServiceOptions } from './service.ts'
export * from './traces/index.ts'
export type * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Benchmark runner: suites, cost-capped runs, stored results, baselines, and the regression gate. */
    bench: BenchService
  }
}

/** Cordis plugin name. */
export const name = 'bench'

/** Services required before `ctx.bench` mounts. */
export const inject = ['storageDomain', 'environments']

/** Deployment configuration of `@moonweaveai/orsus-experimental-bench`. */
export interface Config {
  /** USD the owner ledger allows bench runs to spend inside one cap window; no default, the owner sets it. */
  costCapUsd: number
  /** Hours a finished task's cost counts against the cap. */
  capWindowHours: number
  /** Largest accepted drop of the pass rate against the baseline, absolute, between 0 and 1. */
  regressionTolerance: number
  /** Seconds one task may last, from provisioning to the grade. */
  taskTimeoutSeconds: number
  /** Preference-ordered isolated provider kinds; absent uses the providers of `ctx.environments`. `host` is refused. */
  providers: string[] | undefined
  /** Network posture of task environments; `disabled` gives them no network. */
  network: EgressPosture
  /** Absolute POSIX path where the task workspace volume is mounted. */
  workspacePath: string
  /** Module specifiers whose default export is a suite; each loads when the plugin starts. */
  suites: string[]
  /** Absolute Host directory of a locally provided dataset copy, by id of a suite in `suites`; the suite's loader reads it. */
  datasets: Record<string, string>
  /** Options by suite id for dataset-backed suites: pin, subset size, image, GPU, hosted services; each id must name a loaded
   * factory suite. */
  suiteOptions: Record<string, SuiteOptions>
  /** `bound-session` runs each task's Agent on the Host bound to the task environment; `external` expects a registered runner. */
  runner: 'bound-session' | 'external'
  /** Agent preset of the Host's `agentPresets` registry that task Agents mount; absent uses its default. */
  agentPreset: string | undefined
  /** Absolute Host directory that keeps Session logs and declared files; required with `bound-session`. */
  artifactDirectory: string | undefined
  /** Largest declared file kept, in bytes. */
  artifactMaxBytes: number
  /** Largest number of bytes kept per output stream of one process in an environment. */
  execOutputMaxBytes: number
  /** Seconds a terminated process has to exit before the helper stops waiting. */
  execGraceSeconds: number
  /** Thresholds of the trace graders that `ctx.bench.traceReport` applies. */
  traces: TraceConfig
}

/** Config as written in `cordis.yml`; only `costCapUsd` is required, the other fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Omit<Config, 'costCapUsd' | 'traces' | 'suiteOptions'>> & Pick<Config, 'costCapUsd'> & {
  traces?: TraceConfigInput
  suiteOptions?: Record<string, SuiteOptionsInput>
}

/** Largest `taskTimeoutSeconds` whose millisecond delay stays within the timer maximum. */
export const MAX_TASK_TIMEOUT_SECONDS = Math.floor(2_147_483_647 / 1_000)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  costCapUsd: z.number().min(0).required(),
  capWindowHours: z.number().min(1 / 60).max(24 * 366).default(24),
  regressionTolerance: z.number().min(0).max(1).default(0.03),
  taskTimeoutSeconds: z.number().step(1).min(1).max(MAX_TASK_TIMEOUT_SECONDS).default(3600),
  providers: z.union([z.array(z.string().min(1)), z.const(undefined)]),
  network: z.union([z.const('disabled'), z.const('strict'), z.const('balanced')]).default('disabled'),
  workspacePath: z.string().min(1).default('/workspace'),
  suites: z.array(z.string().min(1)).default([]),
  datasets: z.dict(z.string().min(1)).default({}),
  suiteOptions: z.dict(SuiteOptions).default({}),
  runner: z.union([z.const('bound-session'), z.const('external')]).default('bound-session'),
  agentPreset: z.union([z.string().min(1), z.const(undefined)]),
  artifactDirectory: z.union([z.string().min(1), z.const(undefined)]),
  artifactMaxBytes: z.number().step(1).min(1).max(1_073_741_824).default(8_388_608),
  execOutputMaxBytes: z.number().step(1).min(1).max(67_108_864).default(1_048_576),
  execGraceSeconds: z.number().step(1).min(1).max(MAX_TASK_TIMEOUT_SECONDS).default(5),
  traces: TraceConfig.default({}),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'costCapUsd', 'capWindowHours', 'regressionTolerance', 'taskTimeoutSeconds', 'providers', 'network', 'workspacePath', 'suites', 'datasets', 'suiteOptions',
  'runner', 'agentPreset', 'artifactDirectory', 'artifactMaxBytes', 'execOutputMaxBytes', 'execGraceSeconds', 'traces',
]

/**
 * Declare a suite in a subpath module: `export default defineSuite({ ... })`.
 * @param suite - the suite.
 * @returns the same suite, typed.
 */
export function defineSuite(suite: BenchSuite): BenchSuite {
  return suite
}

/** Same-process dependencies accepted by {@link createBenchPlugin}. */
export interface BenchPluginOptions {
  /** Task runner registered at load; absent builds the production runner when `runner` is `bound-session`. */
  readonly runner?: TaskRunner | undefined
  /** Process runner behind `TaskContext.exec`; absent uses the production port over the environment helper. */
  readonly exec?: ExecPort | undefined
  /** Clock stamping records and the cap window; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Run id minter; defaults to a random UUID. */
  readonly newRunId?: (() => BenchRunId) | undefined
  /** Module loader for `suites`; defaults to dynamic `import()`. */
  readonly importModule?: ((specifier: string) => Promise<unknown>) | undefined
  /** Names the action class of an approval for the approvals grader; absent groups approvals by tool name. */
  readonly classifyApproval?: ApprovalClassifier | undefined
}

/** Cordis plugin object providing `ctx.bench`. */
export interface BenchPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `bench_run` and `bench_result` domains, load the configured suites, and mount `ctx.bench`.
   * @param ctx - Host Cordis context with `storageDomain` and `environments`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.bench` is provided.
   * @throws Error when the configuration holds an unknown key or unusable settings, or a suite module fails to load
   *   or is invalid, before `ctx.bench` mounts.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the bench plugin over explicit same-process dependencies; the module itself is the plugin over the
 * production defaults.
 * @param options - runner, exec port, clock, run id minter, and module loader.
 * @returns Cordis plugin object.
 */
export function createBenchPlugin(options: BenchPluginOptions): BenchPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Open the domains, load the configured suites, and mount `ctx.bench` with no runner; a provider registers one
 * through `ctx.bench.registerRunner`.
 * @param ctx - Host Cordis context with `storageDomain` and `environments`.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.bench` is provided.
 * @throws Error when the configuration holds an unknown key or unusable settings, or a suite module fails to load
 *   or is invalid, before `ctx.bench` mounts.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

async function loadSuite(
  specifier: string,
  importModule: (specifier: string) => Promise<unknown>,
  config: Pick<Config, 'datasets' | 'suiteOptions'>,
  built: Set<string>,
): Promise<BenchSuite> {
  let loaded: unknown
  try {
    loaded = await importModule(specifier)
  } catch (error: unknown) {
    throw new BenchError(`Suite module ${specifier} could not be loaded.`, 'BENCH_SUITE_INVALID', { cause: error })
  }
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'object' || loaded.default === null) {
    throw new BenchError(`Suite module ${specifier} must export a suite as its default export.`, 'BENCH_SUITE_INVALID')
  }
  if (isSuiteFactory(loaded.default)) {
    const { id } = loaded.default
    built.add(id)
    return loaded.default.create({ options: config.suiteOptions[id] ?? SuiteOptions({}), dataset: config.datasets[id] })
  }
  return loaded.default as BenchSuite
}

/** Fail at load when `suiteOptions` names a suite that is not loaded or takes no options. */
function checkSuiteOptions(options: Readonly<Record<string, unknown>>, suites: readonly BenchSuite[], built: ReadonlySet<string>): void {
  for (const id of Object.keys(options)) {
    if (!suites.some(suite => suite.id === id)) throw new Error(`bench: suiteOptions names suite "${id}", which no module in suites provides.`)
    if (!built.has(id)) throw new Error(`bench: suite "${id}" takes no suiteOptions; its module does not export a suite factory.`)
  }
}

/** Fail at load when a dataset entry names no configured suite or no directory; the message omits the path. */
async function checkDatasets(datasets: Readonly<Record<string, string>>, suites: readonly BenchSuite[]): Promise<void> {
  for (const [suite, directory] of Object.entries(datasets)) {
    if (!suites.some(loaded => loaded.id === suite)) {
      throw new Error(`bench: datasets names suite "${suite}", which no module in suites provides.`)
    }
    const found = await stat(directory).then(entry => entry.isDirectory(), () => false)
    if (!found) throw new Error(`bench: the dataset directory of suite "${suite}" does not exist or is not a directory.`)
  }
}

async function start(ctx: Context, config: Config, options: BenchPluginOptions): Promise<void> {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`bench: unknown config key "${unknownKey}"`)
  const settings = resolveSettings(config satisfies SettingsInput)
  const traces = resolveTraceSettings(config.traces)
  const owned: {
    service?: BenchServiceImpl | undefined
    exec?: EnvironmentExecPort | undefined
    domains: { close(): Promise<void> }[]
  } = { domains: [] }
  // One disposer orders the teardown: running runs finish before the domains they write close.
  ctx.effect(function* () {
    yield async () => {
      await owned.service?.dispose()
      await owned.exec?.dispose()
      for (const domain of owned.domains.reverse()) await domain.close()
    }
  }, 'bench.lifecycle')
  const exec: ExecPort = options.exec ?? (owned.exec = createEnvironmentExecPort(ctx, {
    outputMaxBytes: settings.execOutputMaxBytes,
    graceMs: settings.execGraceMs,
    workspacePath: settings.workspacePath,
  }))
  let runner = options.runner
  if (runner === undefined && settings.runner === 'bound-session') {
    const { artifactDirectory: directory } = settings
    if (directory === undefined) throw new Error('bench: runner "bound-session" needs artifactDirectory; set it or use runner "external".')
    await prepareArtifactDirectory(directory)
    runner = createBoundSessionRunner(ctx, {
      artifacts: new ArtifactStore(directory),
      agentPreset: settings.agentPreset,
      stepTimeoutMs: settings.taskTimeoutMs,
      artifactMaxBytes: settings.artifactMaxBytes,
    })
  }
  const runs = await openBenchRunDomain(ctx.storageDomain)
  owned.domains.push(runs)
  const results = await openBenchResultDomain(ctx.storageDomain)
  owned.domains.push(results)
  const service = new BenchServiceImpl({
    runs,
    results,
    environments: ctx.environments,
    settings,
    clock: options.clock ?? systemClock,
    exec,
    newRunId: options.newRunId,
    traces: () => {
      const query = ctx.get('sessionQuery')
      if (query === undefined) throw new BenchError('Trace grading needs the Session query service, which is not mounted.', 'BENCH_TRACE_UNAVAILABLE')
      const intervention = ctx.get('intervention')
      return {
        source: sessionQueryReader(query),
        config: traces,
        sources: {
          media: ctx.get('media'),
          feedback: intervention === undefined ? undefined : interventionFeedback(intervention, traces.notificationLookupLimit),
          classify: options.classifyApproval,
        },
      }
    },
  })
  const importModule = options.importModule ?? ((specifier: string) => import(specifier))
  const suites: BenchSuite[] = []
  const built = new Set<string>()
  for (const specifier of settings.suites) suites.push(await loadSuite(specifier, importModule, config, built))
  checkSuiteOptions(config.suiteOptions, suites, built)
  await checkDatasets(settings.datasets, suites)
  await service.recoverInterrupted()
  owned.service = service
  ctx.effect(function* () {
    for (const suite of suites) yield service.register(suite)
    if (runner !== undefined) yield service.registerRunner(runner)
  }, 'bench.registrations')
  ctx.effect(function* () {
    yield ctx.provide('bench', service)
  }, 'bench.service')
}
