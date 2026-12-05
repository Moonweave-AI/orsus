/**
 * Validated loader configuration schema and explicit settings resolution for `@moonweaveai/dsh-experimental-research-loop`.
 * Every deployment-varying limit, timeout, prefix list, inbox parameter, compiler command, and reviewer route is configured
 * here rather than hardcoded.
 * @module @moonweaveai/dsh-experimental-research-loop/config
 */

import z from '@moonweaveai/schemastery'
import { ResearchLoopError } from './errors.ts'
import {
  MANUSCRIPT_REVIEWER_ROLES,
  RELEASE_UPLOAD_TARGETS,
  type ManuscriptReviewerRole,
  type ReleaseUploadTarget,
} from './ids.ts'

/** Provider and model identifier assigned to one manuscript reviewer subagent. */
export interface ReviewerModelRoute {
  /** Registered LLM provider route name (for example `anthropic` or `openai`). */
  readonly provider: string
  /** Provider-owned model identifier. */
  readonly model: string
}

/** Per-role model routing overrides for the four manuscript reviewer subagents; omitted roles use the default route. */
export interface ReviewerRoutesConfig {
  /** Model route for the `novelty-positioning` reviewer subagent. */
  'novelty-positioning'?: ReviewerModelRoute | undefined
  /** Model route for the `methodology-statistics` reviewer subagent. */
  'methodology-statistics'?: ReviewerModelRoute | undefined
  /** Model route for the `proofs-equations` reviewer subagent. */
  'proofs-equations'?: ReviewerModelRoute | undefined
  /** Model route for the `prose-clarity` reviewer subagent. */
  'prose-clarity'?: ReviewerModelRoute | undefined
}

/** Deployment configuration of `@moonweaveai/dsh-experimental-research-loop`. */
export interface Config {
  /** Maximum number of nodes stored in one campaign graph. */
  maxNodesPerCampaign: number
  /** Maximum number of edges stored in one campaign graph. */
  maxEdgesPerCampaign: number
  /** Maximum concurrent experiment executions admitted per campaign suite. */
  maxActiveExperiments: number
  /** Cooperative timeout budget for one experiment run, in milliseconds. */
  experimentTimeoutMs: number
  /** Maximum sources examined by one `targeted_literature_probe`. */
  probeMaxSources: number
  /** Cooperative timeout budget for one `targeted_literature_probe`, in milliseconds. */
  probeTimeoutMs: number
  /** Minutes before an unanswered checkpoint inbox item expires. */
  checkpointTtlMinutes: number
  /** Fallback human principal ids notified for checkpoints when a request names no recipients. */
  defaultFallbackApprovers: string[]
  /** Inbox section name used when posting checkpoint approval items. */
  checkpointInboxSection: string
  /** Maximum nodes summarized in one `campaign` `status` tool response. */
  maxStatusNodes: number
  /** Allowed web archive URL prefixes accepted by `web_fetch` when `frame.asOf` is active. */
  archiveUrlPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as market-data tools under `frame.asOf`. */
  marketDataToolPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as scholarly literature tools under `frame.asOf`. */
  scholarToolPrefixes: string[]
  /** Exact tool names treated as memory recall tools under `frame.asOf`. */
  memoryToolNames: string[]
  /** LaTeX compiler argv prefix executed inside the environment (`latexmk` or `tectonic`). */
  latexCompiler: string[]
  /** Cooperative timeout budget for one LaTeX compilation step, in milliseconds. */
  latexCompileTimeoutMs: number
  /** Maximum manuscript polish rounds executed before stopping when thresholds do not pass. */
  polishMaxRounds: number
  /** Minimum score in `[0, 1]` required from each of the four manuscript reviewer subagents to pass. */
  minReviewScore: number
  /** Maximum overfull box size in points allowed by `latex-compile-log` during manuscript builds. */
  overfullBoundPt: number
  /** Workspace-relative directory where claim-backed LaTeX macros and table fragments are emitted. */
  manuscriptGeneratedDir: string
  /** Registered subagent provider used to invoke manuscript reviewer subagents. */
  reviewerSubagentProvider: string
  /** Cooperative timeout budget for one manuscript reviewer subagent call, in milliseconds. */
  reviewerTimeoutMs: number
  /** Optional per-role model routes (`provider` + `model`) for the four manuscript reviewer subagents. */
  reviewerRoutes: ReviewerRoutesConfig
  /** Container image tag or digest providing the arXiv-compatible TeX Live environment. */
  arxivTexImage: string
  /** Compiler argv prefix executed inside the arXiv-compatible TeX Live environment. */
  arxivCompilerCommand: string[]
  /** Glob patterns excluded when assembling a clean reproduction repository (checkpoints, logs, and local env files). */
  reproExcludedGlobs: string[]
  /** External release upload targets permitted when human approval and owner-granted credentials are verified. */
  allowedUploadTargets: ReleaseUploadTarget[]
  /** Cooperative timeout budget for release packaging compilation and upload operations, in milliseconds. */
  packageTimeoutMs: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Resolved, immutable deployment settings after explicit validation. */
export interface ResearchLoopSettings {
  readonly maxNodesPerCampaign: number
  readonly maxEdgesPerCampaign: number
  readonly maxActiveExperiments: number
  readonly experimentTimeoutMs: number
  readonly probeMaxSources: number
  readonly probeTimeoutMs: number
  readonly checkpointTtlMinutes: number
  readonly defaultFallbackApprovers: readonly string[]
  readonly checkpointInboxSection: string
  readonly maxStatusNodes: number
  readonly archiveUrlPrefixes: readonly string[]
  readonly marketDataToolPrefixes: readonly string[]
  readonly scholarToolPrefixes: readonly string[]
  readonly memoryToolNames: readonly string[]
  readonly latexCompiler: readonly [string, ...string[]]
  readonly latexCompileTimeoutMs: number
  readonly polishMaxRounds: number
  readonly minReviewScore: number
  readonly overfullBoundPt: number
  readonly manuscriptGeneratedDir: string
  readonly reviewerSubagentProvider: string
  readonly reviewerTimeoutMs: number
  readonly reviewerRoutes: Readonly<Partial<Record<ManuscriptReviewerRole, ReviewerModelRoute>>>
  readonly arxivTexImage: string
  readonly arxivCompilerCommand: readonly [string, ...string[]]
  readonly reproExcludedGlobs: readonly string[]
  readonly allowedUploadTargets: readonly ReleaseUploadTarget[]
  readonly packageTimeoutMs: number
}

/** Every configuration key accepted by {@link Config}. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxNodesPerCampaign',
  'maxEdgesPerCampaign',
  'maxActiveExperiments',
  'experimentTimeoutMs',
  'probeMaxSources',
  'probeTimeoutMs',
  'checkpointTtlMinutes',
  'defaultFallbackApprovers',
  'checkpointInboxSection',
  'maxStatusNodes',
  'archiveUrlPrefixes',
  'marketDataToolPrefixes',
  'scholarToolPrefixes',
  'memoryToolNames',
  'latexCompiler',
  'latexCompileTimeoutMs',
  'polishMaxRounds',
  'minReviewScore',
  'overfullBoundPt',
  'manuscriptGeneratedDir',
  'reviewerSubagentProvider',
  'reviewerTimeoutMs',
  'reviewerRoutes',
  'arxivTexImage',
  'arxivCompilerCommand',
  'reproExcludedGlobs',
  'allowedUploadTargets',
  'packageTimeoutMs',
]

const optionalReviewerRoute: z<ReviewerModelRoute | undefined> = z.union([
  z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
  }),
  z.const(undefined),
])

const reviewerRoutesSchema: z<ReviewerRoutesConfig> = z.object({
  'novelty-positioning': optionalReviewerRoute,
  'methodology-statistics': optionalReviewerRoute,
  'proofs-equations': optionalReviewerRoute,
  'prose-clarity': optionalReviewerRoute,
}).default({})

const uploadTargetSchema: z<ReleaseUploadTarget> = z.union([
  z.const('arxiv'),
  z.const('github'),
  z.const('huggingface'),
  z.const('openreview'),
  z.const('zenodo'),
])

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxNodesPerCampaign: z.number().step(1).min(1).default(500),
  maxEdgesPerCampaign: z.number().step(1).min(1).default(2000),
  maxActiveExperiments: z.number().step(1).min(1).default(4),
  experimentTimeoutMs: z.number().step(1).min(1).default(300_000),
  probeMaxSources: z.number().step(1).min(1).default(8),
  probeTimeoutMs: z.number().step(1).min(1).default(120_000),
  checkpointTtlMinutes: z.number().step(1).min(1).default(1440),
  defaultFallbackApprovers: z.array(z.string().min(1)).default([]),
  checkpointInboxSection: z.string().min(1).default('research-checkpoint'),
  maxStatusNodes: z.number().step(1).min(1).default(50),
  archiveUrlPrefixes: z.array(z.string().min(1)).default([
    'https://web.archive.org/web/',
    'http://web.archive.org/web/',
    'https://archive.is/',
    'https://archive.ph/',
    'https://archive.today/',
  ]),
  marketDataToolPrefixes: z.array(z.string().min(1)).default([
    'market_',
    'finance_',
    'edgar_',
    'fred_',
    'polygon_',
    'databento_',
    'ccxt_',
    'akshare_',
    'baostock_',
    'tushare_',
  ]),
  scholarToolPrefixes: z.array(z.string().min(1)).default([
    'scholar',
    'literature_',
  ]),
  memoryToolNames: z.array(z.string().min(1)).default([
    'memory_recall',
  ]),
  latexCompiler: z.array(z.string().min(1)).min(1).default([
    'latexmk',
    '-pdf',
    '-interaction=nonstopmode',
    '-halt-on-error',
  ]),
  latexCompileTimeoutMs: z.number().step(1).min(1).default(120_000),
  polishMaxRounds: z.number().step(1).min(1).default(4),
  minReviewScore: z.number().min(0).max(1).default(0.8),
  overfullBoundPt: z.number().min(0).default(5),
  manuscriptGeneratedDir: z.string().min(1).default('generated'),
  reviewerSubagentProvider: z.string().min(1).default('spawn'),
  reviewerTimeoutMs: z.number().step(1).min(1).default(120_000),
  reviewerRoutes: reviewerRoutesSchema,
  arxivTexImage: z.string().min(1).default('texlive/texlive:TL2023-historic'),
  arxivCompilerCommand: z.array(z.string().min(1)).min(1).default([
    'pdflatex',
    '-interaction=nonstopmode',
    '-halt-on-error',
  ]),
  reproExcludedGlobs: z.array(z.string().min(1)).default([
    '*.ckpt',
    '*.pt',
    '*.pth',
    '*.safetensors',
    'checkpoints/**',
    'wandb/**',
    'tmp/**',
    '*.log',
    '.env',
    '.env.*',
    '*.pem',
    '*.key',
    '.git/**',
    '.DS_Store',
  ]),
  allowedUploadTargets: z.array(uploadTargetSchema).default([
    'arxiv',
    'github',
    'huggingface',
    'openreview',
    'zenodo',
  ]),
  packageTimeoutMs: z.number().step(1).min(1).default(300_000),
})

function configInvalid(message: string): ResearchLoopError {
  return new ResearchLoopError(`research-loop: ${message}`, 'RESEARCH_LOOP_CONFIG_INVALID')
}

function assertPositiveInt(field: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw configInvalid(`${field} must be a positive integer`)
  }
}

function normalizeUniqueStrings(field: string, values: readonly string[], lowercase: boolean): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) throw configInvalid(`${field} entries must be non-empty`)
    const item = lowercase ? trimmed.toLowerCase() : trimmed
    if (seen.has(item)) throw configInvalid(`${field} contains duplicate entry "${trimmed}"`)
    seen.add(item)
    result.push(item)
  }
  return result
}

function normalizeCommandTokens(field: string, values: readonly string[]): readonly [string, ...string[]] {
  const cleaned = values.map(entry => entry.trim())
  const [executable, ...rest] = cleaned
  if (executable === undefined || executable.length === 0) {
    throw configInvalid(`${field} must contain at least one non-empty executable token`)
  }
  if (rest.some(token => token.length === 0)) {
    throw configInvalid(`${field} entries must be non-empty`)
  }
  return [executable, ...rest]
}

function normalizeUploadTargets(values: readonly string[]): readonly ReleaseUploadTarget[] {
  const allowed: ReadonlySet<string> = new Set(RELEASE_UPLOAD_TARGETS)
  const seen = new Set<ReleaseUploadTarget>()
  const result: ReleaseUploadTarget[] = []
  for (const raw of values) {
    const trimmed = raw.trim().toLowerCase()
    if (!allowed.has(trimmed)) {
      throw configInvalid(`allowedUploadTargets contains unsupported target "${raw}"`)
    }
    const target = trimmed as ReleaseUploadTarget
    if (seen.has(target)) {
      throw configInvalid(`allowedUploadTargets contains duplicate target "${target}"`)
    }
    seen.add(target)
    result.push(target)
  }
  return result
}

function normalizeRelativeDir(field: string, raw: string): string {
  const trimmed = raw.trim()
  const segments = trimmed.split('/')
  if (
    trimmed.length === 0
    || trimmed.startsWith('/')
    || trimmed.includes('\\')
    || trimmed.includes('\0')
    || segments.some(segment => segment === '' || segment === '.' || segment === '..')
  ) {
    throw configInvalid(`${field} must be a clean workspace-relative directory path`)
  }
  return trimmed
}

function normalizeReviewerRoutes(
  routes: ReviewerRoutesConfig,
): Readonly<Partial<Record<ManuscriptReviewerRole, ReviewerModelRoute>>> {
  const allowedRoles: ReadonlySet<string> = new Set(MANUSCRIPT_REVIEWER_ROLES)
  for (const key of Object.keys(routes)) {
    if (!allowedRoles.has(key)) {
      throw configInvalid(`unknown reviewerRoutes role "${key}"`)
    }
  }
  const resolved: Partial<Record<ManuscriptReviewerRole, ReviewerModelRoute>> = {}
  for (const role of MANUSCRIPT_REVIEWER_ROLES) {
    const route = routes[role]
    if (route === undefined) continue
    for (const field of Object.keys(route)) {
      if (field !== 'provider' && field !== 'model') {
        throw configInvalid(`unknown reviewerRoutes.${role} key "${field}"`)
      }
    }
    const provider = route.provider.trim()
    const model = route.model.trim()
    if (provider.length === 0 || model.length === 0) {
      throw configInvalid(`reviewerRoutes.${role} requires non-empty provider and model`)
    }
    resolved[role] = { provider, model }
  }
  return resolved
}

/**
 * Validate plugin configuration loudly before opening storage or registering services.
 * @param config - schemastery-populated configuration object.
 * @returns validated, normalized immutable settings.
 * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` on unknown keys, invalid bounds, or malformed prefixes.
 */
export function resolveResearchLoopSettings(config: Config): ResearchLoopSettings {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) {
    throw configInvalid(`unknown config key "${unknownKey}"`)
  }
  assertPositiveInt('maxNodesPerCampaign', config.maxNodesPerCampaign)
  assertPositiveInt('maxEdgesPerCampaign', config.maxEdgesPerCampaign)
  assertPositiveInt('maxActiveExperiments', config.maxActiveExperiments)
  assertPositiveInt('experimentTimeoutMs', config.experimentTimeoutMs)
  assertPositiveInt('probeMaxSources', config.probeMaxSources)
  assertPositiveInt('probeTimeoutMs', config.probeTimeoutMs)
  assertPositiveInt('checkpointTtlMinutes', config.checkpointTtlMinutes)
  assertPositiveInt('maxStatusNodes', config.maxStatusNodes)
  assertPositiveInt('latexCompileTimeoutMs', config.latexCompileTimeoutMs)
  assertPositiveInt('polishMaxRounds', config.polishMaxRounds)
  assertPositiveInt('reviewerTimeoutMs', config.reviewerTimeoutMs)
  assertPositiveInt('packageTimeoutMs', config.packageTimeoutMs)
  if (!Number.isFinite(config.minReviewScore) || config.minReviewScore < 0 || config.minReviewScore > 1) {
    throw configInvalid('minReviewScore must be a finite number between 0 and 1')
  }
  if (!Number.isFinite(config.overfullBoundPt) || config.overfullBoundPt < 0) {
    throw configInvalid('overfullBoundPt must be a non-negative finite number')
  }
  const checkpointInboxSection = config.checkpointInboxSection.trim()
  if (checkpointInboxSection.length === 0) {
    throw configInvalid('checkpointInboxSection must be non-empty')
  }
  const reviewerSubagentProvider = config.reviewerSubagentProvider.trim()
  if (reviewerSubagentProvider.length === 0) {
    throw configInvalid('reviewerSubagentProvider must be non-empty')
  }
  const arxivTexImage = config.arxivTexImage.trim()
  if (arxivTexImage.length === 0 || /\s|\0/u.test(arxivTexImage)) {
    throw configInvalid('arxivTexImage must be a non-empty container image reference without whitespace')
  }
  const manuscriptGeneratedDir = normalizeRelativeDir('manuscriptGeneratedDir', config.manuscriptGeneratedDir)
  const latexCompiler = normalizeCommandTokens('latexCompiler', config.latexCompiler)
  const arxivCompilerCommand = normalizeCommandTokens('arxivCompilerCommand', config.arxivCompilerCommand)
  const reviewerRoutes = normalizeReviewerRoutes(config.reviewerRoutes)
  const reproExcludedGlobs = normalizeUniqueStrings('reproExcludedGlobs', config.reproExcludedGlobs, false)
  for (const pattern of reproExcludedGlobs) {
    if (pattern.includes('\0')) {
      throw configInvalid('reproExcludedGlobs entries must not contain NUL bytes')
    }
  }
  const allowedUploadTargets = normalizeUploadTargets(config.allowedUploadTargets)

  const archiveUrlPrefixes = normalizeUniqueStrings('archiveUrlPrefixes', config.archiveUrlPrefixes, true)
  for (const prefix of archiveUrlPrefixes) {
    if (!prefix.startsWith('https://') && !prefix.startsWith('http://')) {
      throw configInvalid(`archiveUrlPrefixes entry "${prefix}" must start with http:// or https://`)
    }
  }
  const marketDataToolPrefixes = normalizeUniqueStrings('marketDataToolPrefixes', config.marketDataToolPrefixes, true)
  const scholarToolPrefixes = normalizeUniqueStrings('scholarToolPrefixes', config.scholarToolPrefixes, true)
  const memoryToolNames = normalizeUniqueStrings('memoryToolNames', config.memoryToolNames, true)
  const defaultFallbackApprovers = normalizeUniqueStrings('defaultFallbackApprovers', config.defaultFallbackApprovers, false)

  return {
    maxNodesPerCampaign: config.maxNodesPerCampaign,
    maxEdgesPerCampaign: config.maxEdgesPerCampaign,
    maxActiveExperiments: config.maxActiveExperiments,
    experimentTimeoutMs: config.experimentTimeoutMs,
    probeMaxSources: config.probeMaxSources,
    probeTimeoutMs: config.probeTimeoutMs,
    checkpointTtlMinutes: config.checkpointTtlMinutes,
    defaultFallbackApprovers,
    checkpointInboxSection,
    maxStatusNodes: config.maxStatusNodes,
    archiveUrlPrefixes,
    marketDataToolPrefixes,
    scholarToolPrefixes,
    memoryToolNames,
    latexCompiler,
    latexCompileTimeoutMs: config.latexCompileTimeoutMs,
    polishMaxRounds: config.polishMaxRounds,
    minReviewScore: config.minReviewScore,
    overfullBoundPt: config.overfullBoundPt,
    manuscriptGeneratedDir,
    reviewerSubagentProvider,
    reviewerTimeoutMs: config.reviewerTimeoutMs,
    reviewerRoutes,
    arxivTexImage,
    arxivCompilerCommand,
    reproExcludedGlobs,
    allowedUploadTargets,
    packageTimeoutMs: config.packageTimeoutMs,
  }
}
