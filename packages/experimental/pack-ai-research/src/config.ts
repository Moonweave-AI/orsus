/**
 * Validated configuration schema and explicit request-to-spec resolution for
 * `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/config
 */

import type { BranchEnvMode } from '@moonweaveai/cantilune-experimental-research-loop'
import z from '@moonweaveai/schemastery'
import { PackAiResearchError } from './errors.ts'

/** Supported hardware build variants for the AI research container image and `pixi` toolchain. */
export const AI_RESEARCH_VARIANTS = ['cpu', 'cuda'] as const

/** One supported AI research image variant (`cpu` or `cuda`). */
export type AiResearchVariant = (typeof AI_RESEARCH_VARIANTS)[number]

/** Supported experiment branch isolation modes bridged into `ctx.researchLoop`. */
export const AI_RESEARCH_BRANCH_MODES = ['worktree', 'snapshot'] as const

const POSIX_ABS_PATH_PATTERN = /^\/[^\s\\]*$/u
const REPO_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38})\/(?:\*|[a-z0-9._-]{1,100})$/iu
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/iu

/** Deployment configuration fields of `@moonweaveai/cantilune-experimental-pack-ai-research`. */
export interface Config {
  /** Default environment image and `pixi` variant (`cpu` or `cuda`). */
  defaultVariant: AiResearchVariant
  /** Shared cache root directory mounted inside AI research environments (`/cache`). */
  cacheRoot: string
  /** Repositories owned by this workspace (`owner/repo` or `owner/*`); PRs or pushes targeting any other repo classify as `publish`. */
  ownedRepositories: string[]
  /**
   * External publication hosts (such as `arxiv.org`, `huggingface.co`, `openreview.net`, `zenodo.org`, `github.com`)
   * whose upload or release calls classify as `publish`.
   */
  publishHosts: string[]
  /** Lowercase tool names inspected as shell or script execution tools by the safety classifier. */
  shellTools: string[]
  /** Argument property names inspected for shell or script command text by the safety classifier. */
  commandArguments: string[]
  /** Default random seeds applied when an ablation grid omits an explicit seed array. */
  defaultSeeds: number[]
  /** Maximum total experiment runs (variants times seeds) allowed in one ablation grid plan. */
  maxAblationRuns: number
  /** Default maximum spend budget in US dollars allowed for one ablation grid plan. */
  maxExperimentCostUsd: number
  /** Default branch environment isolation mode (`worktree` or `snapshot`) assigned to planned `ExperimentSpec` entries. */
  defaultBranchMode: BranchEnvMode
  /** MLflow tracking URI recorded for experiment run reproducibility checks. */
  mlflowTrackingUri: string
  /** Overfull TeX box threshold in points forwarded to `latex-compile-log` manuscript verification. */
  overfullBoundPt: number
  /**
   * Venue style or class files (for example `neurips_2025.sty`) required in compiled manuscript transcripts
   * when not overridden per check.
   */
  requiredVenueStyleFiles: string[]
  /** Maximum manuscript page count enforced by `latex-compile-log`; `0` disables the default page ceiling. */
  maxManuscriptPages: number
  /** Whether `latex-claim-consistency` accepts macros linked to unverified evidence claims; keep `false` for submissions. */
  allowUnverifiedMacros: boolean
  /** Minimum pass rate in `(0, 1]` required across manuscript verifier checks (`latex-claim-consistency` and `latex-compile-log`). */
  minManuscriptPassRate: number
  /** Registered subagent provider id used to compose coding and reviewer subagents through `subagent-*`. */
  codingSubagentProvider: string
}

/** Configuration input accepted in `cordis.yml`; absent fields receive the validated defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated deployment specification resolved from {@link ConfigInput}. */
export interface AiResearchSpec {
  /** Default environment image and `pixi` variant (`cpu` or `cuda`). */
  readonly defaultVariant: AiResearchVariant
  /** Shared cache root directory mounted inside AI research environments. */
  readonly cacheRoot: string
  /** Normalized lowercase `owner/repo` or `owner/*` patterns owned by this workspace. */
  readonly ownedRepositories: readonly string[]
  /** Normalized lowercase external publication hostnames. */
  readonly publishHosts: ReadonlySet<string>
  /** Normalized lowercase shell tool names inspected by the safety classifier. */
  readonly shellTools: ReadonlySet<string>
  /** Command argument keys inspected on shell tools. */
  readonly commandArguments: readonly string[]
  /** Default random seeds for ablation grids. */
  readonly defaultSeeds: readonly number[]
  /** Hard cap on total runs per ablation grid plan. */
  readonly maxAblationRuns: number
  /** Default cost cap in US dollars per ablation grid plan. */
  readonly maxExperimentCostUsd: number
  /** Default branch environment isolation mode. */
  readonly defaultBranchMode: BranchEnvMode
  /** MLflow tracking URI. */
  readonly mlflowTrackingUri: string
  /** Overfull TeX box bound in points. */
  readonly overfullBoundPt: number
  /** Required venue style or class filenames. */
  readonly requiredVenueStyleFiles: readonly string[]
  /** Optional positive manuscript page ceiling (`undefined` when `maxManuscriptPages === 0`). */
  readonly maxManuscriptPages: number | undefined
  /** Whether unverified evidence macros are permitted during consistency checks. */
  readonly allowUnverifiedMacros: boolean
  /** Minimum pass rate across manuscript verifier checks. */
  readonly minManuscriptPassRate: number
  /** Registered coding subagent provider id. */
  readonly codingSubagentProvider: string
}

/** Validated loader configuration schema for `@moonweaveai/cantilune-experimental-pack-ai-research`. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultVariant: z.union([z.const('cpu'), z.const('cuda')]).default('cpu'),
  cacheRoot: z.string().min(1).default('/cache'),
  ownedRepositories: z.array(z.string().min(1)).default([]),
  publishHosts: z.array(z.string().min(1)).default([
    'arxiv.org',
    'huggingface.co',
    'openreview.net',
    'zenodo.org',
    'github.com',
  ]),
  shellTools: z.array(z.string().min(1)).default(['shell', 'bash', 'exec', 'terminal', 'run_command']),
  commandArguments: z.array(z.string().min(1)).default(['command', 'cmd', 'script', 'code']),
  defaultSeeds: z.array(z.number().step(1).min(0)).min(1).default([42, 43, 44]),
  maxAblationRuns: z.number().step(1).min(2).default(64),
  maxExperimentCostUsd: z.number().min(0.01).default(25),
  defaultBranchMode: z.union([z.const('worktree'), z.const('snapshot')]).default('worktree'),
  mlflowTrackingUri: z.string().min(1).default('file:///cache/mlflow'),
  overfullBoundPt: z.number().min(0).default(5),
  requiredVenueStyleFiles: z.array(z.string().min(1)).default([]),
  maxManuscriptPages: z.number().step(1).min(0).default(0),
  allowUnverifiedMacros: z.boolean().default(false),
  minManuscriptPassRate: z.number().min(0.01).max(1).default(1),
  codingSubagentProvider: z.string().min(1).default('spawn'),
})

/** Every recognized top-level key in {@link Config}. */
export const KNOWN_CONFIG_KEYS: readonly string[] = Object.freeze([
  'defaultVariant',
  'cacheRoot',
  'ownedRepositories',
  'publishHosts',
  'shellTools',
  'commandArguments',
  'defaultSeeds',
  'maxAblationRuns',
  'maxExperimentCostUsd',
  'defaultBranchMode',
  'mlflowTrackingUri',
  'overfullBoundPt',
  'requiredVenueStyleFiles',
  'maxManuscriptPages',
  'allowUnverifiedMacros',
  'minManuscriptPassRate',
  'codingSubagentProvider',
])

/**
 * Validate and resolve raw plugin configuration into an immutable {@link AiResearchSpec}.
 * Fails loudly before any service, skill, or classifier registers when an unknown key or
 * invalid deployment parameter is supplied.
 * @param input - raw plugin configuration from `cordis.yml` or programmatic callers.
 * @returns immutable validated specification.
 * @throws PackAiResearchError `PACK_AI_RESEARCH_CONFIG` on any unknown key or invalid setting.
 */
export function resolveAiResearchConfig(input: ConfigInput = {}): AiResearchSpec {
  for (const key of Object.keys(input)) {
    if (!KNOWN_CONFIG_KEYS.includes(key)) {
      throw new PackAiResearchError(`AI research pack received unknown config key "${key}".`, 'PACK_AI_RESEARCH_CONFIG')
    }
  }

  let parsed: Config
  try {
    parsed = Config(input)
  } catch (error: unknown) {
    throw new PackAiResearchError(
      `AI research pack configuration failed schema validation: ${error instanceof Error ? error.message : String(error)}`,
      'PACK_AI_RESEARCH_CONFIG',
      { cause: error },
    )
  }

  if (!POSIX_ABS_PATH_PATTERN.test(parsed.cacheRoot)) {
    throw new PackAiResearchError(`cacheRoot "${parsed.cacheRoot}" must be an absolute POSIX path without whitespace.`, 'PACK_AI_RESEARCH_CONFIG')
  }

  const ownedRepositories: string[] = []
  for (const rawRepo of parsed.ownedRepositories) {
    const normalized = rawRepo.trim().toLowerCase()
    if (!REPO_PATTERN.test(normalized)) {
      throw new PackAiResearchError(
        `ownedRepositories entry "${rawRepo}" must match "owner/repo" or "owner/*".`,
        'PACK_AI_RESEARCH_CONFIG',
      )
    }
    if (!ownedRepositories.includes(normalized)) ownedRepositories.push(normalized)
  }

  const publishHosts = new Set<string>()
  for (const rawHost of parsed.publishHosts) {
    const normalized = rawHost.trim().toLowerCase()
    if (!HOST_PATTERN.test(normalized)) {
      throw new PackAiResearchError(`publishHosts entry "${rawHost}" must be a valid hostname.`, 'PACK_AI_RESEARCH_CONFIG')
    }
    publishHosts.add(normalized)
  }

  const shellTools = new Set<string>()
  for (const tool of parsed.shellTools) {
    const normalized = tool.trim().toLowerCase()
    if (normalized === '') {
      throw new PackAiResearchError('shellTools entries must be non-empty strings.', 'PACK_AI_RESEARCH_CONFIG')
    }
    shellTools.add(normalized)
  }

  const commandArguments: string[] = []
  for (const arg of parsed.commandArguments) {
    const trimmed = arg.trim()
    if (trimmed === '') {
      throw new PackAiResearchError('commandArguments entries must be non-empty strings.', 'PACK_AI_RESEARCH_CONFIG')
    }
    if (!commandArguments.includes(trimmed)) commandArguments.push(trimmed)
  }

  const uniqueSeeds: number[] = []
  for (const seed of parsed.defaultSeeds) {
    if (!Number.isInteger(seed) || seed < 0) {
      throw new PackAiResearchError(`defaultSeeds entry "${String(seed)}" must be a non-negative integer.`, 'PACK_AI_RESEARCH_CONFIG')
    }
    if (!uniqueSeeds.includes(seed)) uniqueSeeds.push(seed)
  }
  if (uniqueSeeds.length === 0) {
    throw new PackAiResearchError('defaultSeeds must contain at least one seed.', 'PACK_AI_RESEARCH_CONFIG')
  }

  if (!Number.isFinite(parsed.maxExperimentCostUsd) || parsed.maxExperimentCostUsd <= 0) {
    throw new PackAiResearchError('maxExperimentCostUsd must be a positive finite number.', 'PACK_AI_RESEARCH_CONFIG')
  }

  if (!Number.isFinite(parsed.overfullBoundPt) || parsed.overfullBoundPt < 0) {
    throw new PackAiResearchError('overfullBoundPt must be a non-negative finite number.', 'PACK_AI_RESEARCH_CONFIG')
  }

  if (!Number.isFinite(parsed.minManuscriptPassRate) || parsed.minManuscriptPassRate <= 0 || parsed.minManuscriptPassRate > 1) {
    throw new PackAiResearchError('minManuscriptPassRate must be in (0, 1].', 'PACK_AI_RESEARCH_CONFIG')
  }

  const requiredVenueStyleFiles = parsed.requiredVenueStyleFiles
    .map(file => file.trim())
    .filter((file, index, list) => file !== '' && list.indexOf(file) === index)

  return Object.freeze({
    defaultVariant: parsed.defaultVariant,
    cacheRoot: parsed.cacheRoot,
    ownedRepositories: Object.freeze(ownedRepositories),
    publishHosts,
    shellTools,
    commandArguments: Object.freeze(commandArguments),
    defaultSeeds: Object.freeze(uniqueSeeds),
    maxAblationRuns: parsed.maxAblationRuns,
    maxExperimentCostUsd: parsed.maxExperimentCostUsd,
    defaultBranchMode: parsed.defaultBranchMode,
    mlflowTrackingUri: parsed.mlflowTrackingUri.trim(),
    overfullBoundPt: parsed.overfullBoundPt,
    requiredVenueStyleFiles: Object.freeze(requiredVenueStyleFiles),
    maxManuscriptPages: parsed.maxManuscriptPages > 0 ? parsed.maxManuscriptPages : undefined,
    allowUnverifiedMacros: parsed.allowUnverifiedMacros,
    minManuscriptPassRate: parsed.minManuscriptPassRate,
    codingSubagentProvider: parsed.codingSubagentProvider.trim(),
  })
}
