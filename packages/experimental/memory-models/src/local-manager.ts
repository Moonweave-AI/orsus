/**
 * Release-ready local retrieval model and `llama.cpp` runtime manager for Orsus.
 *
 * Provides three hardware-adaptive consumer tiers with zero required Python or Docker:
 * - Tier 0 (`tier0_zero_download`, default): instant built-in lexical/BM25+subword
 *   hybrid retrieval (0 B disk, ~0 MiB RAM, works offline on any low-spec machine).
 * - Tier 1-Eco (`tier1_eco`, recommended for 8 GiB hosts): compact quantized
 *   `Qwen3-Embedding-0.6B` Q4_K_M GGUF (~378 MiB disk, ~550 MiB RAM).
 * - Tier 1-Balanced (`tier1_balanced`, recommended for 16 GiB+ hosts):
 *   `Qwen3-Embedding-0.6B` Q8_0 GGUF (~610 MiB) + fast `bge-reranker-v2-m3` Q4_0 GGUF
 *   (~403 MiB, cross-encoder reranking).
 *
 * Manages pinned official `llama.cpp` prebuilt binaries across all 6 OS x Arch targets
 * from `runtime-manifest.json` with HTTP Range resume, streaming SHA-256 verification,
 * atomic extraction, loopback-only process-group lifecycle, idle eviction, and bounded
 * crash restart backoff.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/local-manager
 */

import { type ChildProcess, execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, statfsSync } from 'node:fs'
import {
  access,
  chmod,
  constants as fsConstants,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
} from 'node:fs/promises'
import { createServer } from 'node:net'
import { freemem, homedir, totalmem } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { env as processEnv, platform as processPlatform } from 'node:process'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import {
  type FetchLike,
  invokeLlamaCppEmbeddings,
  invokeLlamaCppRerank,
  rerankPortScores,
} from './adapters.ts'
import { computeEmbeddingSpaceId, detectHostPlatformTarget, isSupportedPlatformTarget } from './model_registry.ts'
import {
  type HardwareTierId,
  type LocalModelAssetSpec,
  type LocalRuntimeManifest,
  type RuntimeTargetSpec,
  loadRuntimeManifest,
} from './runtime-manifest.ts'
import {
  ModelGatewayError,
  type RerankCandidateInput,
  type RerankItemResult,
} from './types.ts'

export type { HardwareTierId, LocalModelAssetSpec, LocalRuntimeManifest, RuntimeTargetSpec } from './runtime-manifest.ts'

/** End-user local retrieval execution tier (`tier1_compact_local` is preserved as an alias for Tier 1). */
export type LocalRetrievalTier = HardwareTierId | 'tier1_compact_local'

/** User-facing local model quality tier name corresponding to Tier 0, Tier 1-Eco, and Tier 1-Balanced. */
export type LocalModelQualityTier = 'off' | 'eco' | 'balanced'

/** Phase of an asynchronous background reindex job triggered after switching local embedding packs. */
export type BackgroundReindexPhase = 'idle' | 'running' | 'completed' | 'cancelled' | 'error'

/** Progress snapshot for the active or most recent non-blocking background reindex job. */
export interface BackgroundReindexStatus {
  readonly jobId: string | null
  readonly phase: BackgroundReindexPhase
  readonly fromTier: HardwareTierId | null
  readonly toTier: HardwareTierId | null
  readonly fromSpaceId: string | null
  readonly toSpaceId: string | null
  readonly processedItems: number
  readonly totalItems: number
  readonly percent: number
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly error: string | null
}

/** Context passed to an asynchronous {@link BackgroundReindexHandler} when the active embedding space changes. */
export interface BackgroundReindexContext {
  readonly jobId: string
  readonly fromTier: HardwareTierId
  readonly toTier: HardwareTierId
  readonly fromSpaceId: string | null
  readonly toSpaceId: string | null
  readonly signal: AbortSignal
  readonly reportProgress: (processedItems: number, totalItems: number) => void
}

/** Asynchronous callback executed off the hot path when switching local model packs changes the embedding space. */
export type BackgroundReindexHandler = (context: BackgroundReindexContext) => Promise<void>

/** Per-asset descriptor inside a {@link LocalModelPackDescriptor}. */
export interface LocalModelPackAssetDescriptor {
  readonly id: string
  readonly role: 'embedding' | 'reranker'
  readonly name: string
  readonly repoId: string
  readonly revision: string
  readonly sha256: string
  readonly bytes: number
  readonly estimatedRamMb: number
  readonly optional: boolean
  readonly installed: boolean
  readonly verified: boolean
  readonly partialBytes: number
  readonly filePath: string
}

/** Complete local model pack descriptor for one `Off` / `Eco` / `Balanced` tier. */
export interface LocalModelPackDescriptor {
  readonly qualityTier: LocalModelQualityTier
  readonly hardwareTier: HardwareTierId
  readonly embeddingAsset: LocalModelPackAssetDescriptor | null
  readonly rerankerAsset: LocalModelPackAssetDescriptor | null
  readonly assets: readonly LocalModelPackAssetDescriptor[]
  readonly embeddingSpaceId: string | null
  readonly totalDiskBytes: number
  readonly installedDiskBytes: number
  readonly estimatedRamMb: number
  readonly installed: boolean
  readonly verified: boolean
  readonly offlineReady: boolean
  readonly recommended: boolean
  readonly active: boolean
}

/** Per-asset SHA-256 verification outcome returned by {@link OrsusLocalModelManager.verifyTierAssets}. */
export interface LocalAssetVerificationOutcome {
  readonly assetId: string
  readonly fileName: string
  readonly expectedSha256: string
  readonly actualSha256: string | null
  readonly exists: boolean
  readonly sizeMatches: boolean
  readonly hashMatches: boolean
  readonly filePath: string
}

/** Aggregated on-disk SHA-256 verification result for one model pack. */
export interface PackVerificationResult {
  readonly tier: HardwareTierId
  readonly qualityTier: LocalModelQualityTier
  readonly verified: boolean
  readonly assets: readonly LocalAssetVerificationOutcome[]
}

/** Outcome returned by {@link OrsusLocalModelManager.selectQualityTier}. */
export interface SelectQualityTierResult {
  readonly previousTier: HardwareTierId
  readonly activeTier: HardwareTierId
  readonly qualityTier: LocalModelQualityTier
  readonly reindex: BackgroundReindexStatus
}

/** Source from which the local `llama-server` executable was resolved. */
export type RuntimeBinarySource = 'explicit' | 'prebundled' | 'provisioned' | 'env' | 'path' | 'missing'

/** Actionable self-healing remediation hint returned by {@link OrsusLocalModelManager.runLocalDoctor}. */
export type LocalDoctorRemediationAction =
  | 'none'
  | 'provision_runtime'
  | 'install_tier1_eco'
  | 'install_tier1_balanced'
  | 'start_runtime'
  | 'stay_tier0_low_ram'
  | 'stay_tier0_low_disk'
  | 'stay_tier0_unsupported_platform'
  | 'restart_runtime'

/** Progress event emitted during Tier 1 runtime or model asset verification and download. */
export interface LocalDownloadProgress {
  readonly kind?: 'runtime' | 'model' | undefined
  readonly phase: 'probing' | 'checking' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'error'
  readonly assetId: string
  readonly fileName: string
  readonly origin?: string | undefined
  readonly completedBytes: number
  readonly totalBytes: number
  readonly percent: number
  readonly speedBytesPerSec: number
  readonly resumedFromBytes: number
  readonly message?: string | undefined
}

/** Per-asset local installation and integrity snapshot. */
export interface LocalAssetStatus {
  readonly id: string
  readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
  readonly role: 'embedding' | 'reranker'
  readonly name: string
  readonly repoId: string
  readonly revision: string
  readonly bytes: number
  readonly estimatedRamMb: number
  readonly optional: boolean
  readonly installed: boolean
  readonly partialBytes: number
  readonly filePath: string
}

/** Inspection snapshot for the pinned `llama-server` runtime binary on the active platform target. */
export interface LocalRuntimeProvisionStatus {
  readonly target: string
  readonly supported: boolean
  readonly unsupportedReason: string | null
  readonly releaseTag: string
  readonly source: RuntimeBinarySource
  readonly binaryPath: string | null
  readonly archiveBytes: number
  readonly installed: boolean
}

/** Catalog status entry for one hardware tier surfaced to Memory Settings UI. */
export interface TierCatalogEntryStatus {
  readonly tier: HardwareTierId
  readonly assetIds: readonly string[]
  readonly totalDiskBytes: number
  readonly estimatedRamMb: number
  readonly installed: boolean
  readonly recommended: boolean
}

/** Hardware recommendation evaluating host RAM, free disk, and runtime platform support. */
export interface TierRecommendation {
  readonly recommendedTier: LocalRetrievalTier
  readonly recommendedHardwareTier: HardwareTierId
  readonly hostTotalRamMb: number
  readonly hostFreeRamMb: number
  readonly hostFreeDiskMb: number | null
  readonly minRamMbForTier1: number
  readonly minRamMbForTier1Balanced: number
  readonly minFreeDiskMbForTier1Eco: number
  readonly minFreeDiskMbForTier1Balanced: number
  readonly lowRamProtected: boolean
  readonly lowDiskProtected: boolean
  readonly platformSupported: boolean
  readonly unsupportedReason: string | null
  readonly includeOptionalRerankerRecommended: boolean
  readonly reason: string
}

/** Serialized status snapshot surfaced to Orsus RPCs and Memory Settings UI. */
export interface LocalModelManagerStatus {
  readonly activeTier: LocalRetrievalTier
  readonly resolvedHardwareTier: HardwareTierId
  readonly recommendation: TierRecommendation
  readonly runtime: LocalRuntimeProvisionStatus
  readonly tiers: readonly TierCatalogEntryStatus[]
  readonly storageDir: string
  readonly assets: readonly LocalAssetStatus[]
  readonly installedDiskBytes: number
  readonly downloadState: 'idle' | 'downloading' | 'error'
  readonly downloadProgress: LocalDownloadProgress | null
  readonly runtimeState: 'stopped' | 'starting' | 'running' | 'error'
  readonly runtimeEndpointUrl: string | null
  readonly rerankerEndpointUrl: string | null
  readonly runtimeBinaryPath: string | null
  readonly restartCount: number
  readonly idleEvictMs: number
  readonly lastActivityAt: string | null
  readonly lastError: string | null
  readonly reindex: BackgroundReindexStatus
  readonly packs: readonly LocalModelPackDescriptor[]
}

/** Local doctor probe summary returned by {@link OrsusLocalModelManager.runLocalDoctor}. */
export interface LocalManagerDoctorResult {
  readonly healthy: boolean
  readonly activeTier: LocalRetrievalTier
  readonly resolvedHardwareTier: HardwareTierId
  readonly runtimeSource: RuntimeBinarySource
  readonly platformSupported: boolean
  readonly lowRamProtected: boolean
  readonly lowDiskProtected: boolean
  readonly runtimeState: 'stopped' | 'starting' | 'running' | 'error'
  readonly endpointUrl: string | null
  readonly rerankerEndpointUrl: string | null
  readonly embedderHealthy: boolean
  readonly rerankerHealthy: boolean
  readonly binaryFound: boolean
  readonly installedAssetIds: readonly string[]
  readonly remediationAction: LocalDoctorRemediationAction
  readonly summary: string
}

/** Result returned by {@link OrsusLocalModelManager.installTier}. */
export interface TierInstallResult {
  readonly tier: 'tier1_eco' | 'tier1_balanced'
  readonly runtimeBinaryPath: string | null
  readonly assetPaths: Readonly<Record<string, string>>
}

/** Space that isolates vectors produced by one verified GGUF asset and its paired encoding protocol. */
export interface ManagedEmbeddingSpace {
  readonly id: string
  readonly modelId: string
  readonly modelRevision: string
  readonly dimensions: number
  readonly maxInputTokens: number
  readonly pooling: 'last_valid_token' | 'cls_token' | 'mean_token'
  readonly queryTemplateVersion: string
  readonly documentTemplateVersion: string
}

function embeddingSpaceForAsset(asset: LocalModelAssetSpec, instruction: string, maxInputTokens: number): ManagedEmbeddingSpace {
  if (asset.dimensions === undefined || asset.dimensions <= 0 || asset.pooling === 'rank') {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Managed embedding asset needs positive dimensions and embedding pooling')
  }
  const pooling = asset.pooling === 'cls' ? 'cls_token' : asset.pooling === 'mean' ? 'mean_token' : 'last_valid_token'
  const space: Omit<ManagedEmbeddingSpace, 'id'> = {
    modelId: `${asset.repoId}/${asset.name}`,
    modelRevision: asset.revision,
    dimensions: asset.dimensions,
    maxInputTokens,
    pooling,
    queryTemplateVersion: createHash('sha256').update(instruction).update(asset.sha256).digest('hex'),
    documentTemplateVersion: 'none',
  }
  return { ...space, id: computeEmbeddingSpaceId(space) }
}

/** Result returned by {@link OrsusLocalModelManager.embed}. */
export interface ManagedEmbedResult {
  readonly space: ManagedEmbeddingSpace
  readonly vectors: readonly (readonly number[])[]
  readonly rawNorms: readonly number[]
  readonly dimensions: number
  readonly modelId: string
  readonly modelRevision: string
  readonly endpointUrl: string
  readonly latencyMs: number
}

/** Result returned by {@link OrsusLocalModelManager.rerank}. */
export interface ManagedRerankResult {
  readonly items: readonly RerankItemResult[]
  readonly modelId: string
  readonly modelRevision: string
  readonly endpointUrl: string
  readonly latencyMs: number
}

/** Structural local retrieval port consumed by `memory-pipeline` or `ModelGateway`. */
export interface ManagedLocalRetrievalPort {
  /** Report the currently running managed embedding space, when available. */
  currentEmbeddingSpace?(): ManagedEmbeddingSpace | undefined
  isEmbeddingReady(): boolean
  isRerankerReady(): boolean
  refresh(): Promise<boolean>
  embed(input: {
    readonly texts: readonly string[]
    readonly role: 'document' | 'query'
    readonly embedding_space_id: string
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly vectors: readonly (readonly number[])[]
    readonly embedding_space_id: string
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
    readonly cache_hit: boolean
  }>
  rerank(input: {
    readonly query: string
    readonly candidates: readonly RerankCandidateInput[]
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly scores: readonly { readonly id: string; readonly raw_logit: number; readonly normalized_score: number }[]
    readonly score_type: 'raw_logit_difference'
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
    readonly cache_hit: boolean
  }>
}

const DEFAULT_MANIFEST = loadRuntimeManifest()

/** Minimum total system RAM (MiB) required before Tier 1-Eco auto-enables (loaded from manifest). */
export const DEFAULT_MIN_RAM_MB_FOR_TIER1 = DEFAULT_MANIFEST.defaults.minRamMbForTier1Eco

/** Default HuggingFace-compatible download origins probed fastest-first (loaded from manifest). */
export const DEFAULT_LOCAL_MODEL_ORIGINS: readonly string[] = DEFAULT_MANIFEST.defaultModelOrigins

/** Default pinned Tier 1-Eco compact GGUF assets (loaded from manifest). */
export const DEFAULT_TIER1_ECO_ASSETS: readonly LocalModelAssetSpec[] =
  DEFAULT_MANIFEST.modelAssets.filter(a => a.tier === 'tier1_eco')

/** Default pinned Tier 1-Balanced compact GGUF assets (loaded from manifest). */
export const DEFAULT_TIER1_BALANCED_ASSETS: readonly LocalModelAssetSpec[] =
  DEFAULT_MANIFEST.modelAssets.filter(a => a.tier === 'tier1_balanced')

/** Complete default pinned Tier 1 compact GGUF asset catalog (Eco + Balanced, loaded from manifest). */
export const DEFAULT_TIER1_COMPACT_ASSETS: readonly LocalModelAssetSpec[] = DEFAULT_MANIFEST.modelAssets

/** Options passed to {@link SpawnProcessLike}. */
export interface SpawnProcessOptions {
  readonly shell: false
  readonly stdio: ['ignore', 'pipe', 'pipe']
  readonly detached?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

/** Injectable spawn signature for managed child-process lifecycle and unit tests. */
export type SpawnProcessLike = (
  command: string,
  args: readonly string[],
  options: SpawnProcessOptions,
) => ChildProcess

/** Configuration options for {@link OrsusLocalModelManager}. */
export interface OrsusLocalModelManagerOptions {
  readonly storageDir?: string | undefined
  readonly initialTier?: LocalRetrievalTier | undefined
  readonly manifest?: LocalRuntimeManifest | undefined
  readonly manifestPath?: string | undefined
  readonly target?: string | undefined
  readonly assets?: readonly LocalModelAssetSpec[] | undefined
  readonly origins?: readonly string[] | undefined
  readonly binaryPath?: string | undefined
  readonly prebundledResourcesDir?: string | undefined
  readonly runtimeBaseUrlOverride?: string | undefined
  readonly minRamMbForTier1?: number | undefined
  readonly minRamMbForTier1Eco?: number | undefined
  readonly minRamMbForTier1Balanced?: number | undefined
  readonly minFreeDiskMbForTier1Eco?: number | undefined
  readonly minFreeDiskMbForTier1Balanced?: number | undefined
  readonly idleEvictMinutes?: number | undefined
  readonly idleEvictMs?: number | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly startupTimeoutMs?: number | undefined
  readonly healthProbeTimeoutMs?: number | undefined
  readonly healthPollIntervalMs?: number | undefined
  readonly stopGracePeriodMs?: number | undefined
  readonly restartBackoffBaseMs?: number | undefined
  readonly restartBackoffMaxMs?: number | undefined
  readonly maxRestartAttempts?: number | undefined
  readonly maxDownloadResumeAttempts?: number | undefined
  readonly defaultCtxSize?: number | undefined
  readonly fetchImpl?: FetchLike | undefined
  readonly spawnImpl?: SpawnProcessLike | undefined
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined
  readonly totalMemBytesImpl?: () => number
  readonly freeMemBytesImpl?: () => number
  readonly freeDiskBytesImpl?: (dirPath: string) => number | null
  readonly onEmbeddingSpaceChanged?: BackgroundReindexHandler | undefined
}

/** Fully resolved, validated specification computed once by {@link resolveLocalModelManagerConfig}. */
export interface ResolvedLocalModelManagerSpec {
  readonly storageDir: string
  readonly initialTier: LocalRetrievalTier
  readonly manifest: LocalRuntimeManifest
  readonly target: string
  readonly assets: readonly LocalModelAssetSpec[]
  readonly origins: readonly string[]
  readonly explicitBinaryPath: string | undefined
  readonly prebundledResourcesDir: string | undefined
  readonly runtimeBaseUrlOverride: string | undefined
  readonly minRamMbForTier1Eco: number
  readonly minRamMbForTier1Balanced: number
  readonly minFreeDiskMbForTier1Eco: number
  readonly minFreeDiskMbForTier1Balanced: number
  readonly idleEvictMs: number
  readonly probeTimeoutMs: number
  readonly startupTimeoutMs: number
  readonly healthProbeTimeoutMs: number
  readonly healthPollIntervalMs: number
  readonly stopGracePeriodMs: number
  readonly restartBackoffBaseMs: number
  readonly restartBackoffMaxMs: number
  readonly maxRestartAttempts: number
  readonly maxDownloadResumeAttempts: number
  readonly defaultCtxSize: number
  readonly fetchImpl: FetchLike
  readonly spawnImpl: SpawnProcessLike
  readonly sleepImpl: (ms: number) => Promise<void>
  readonly totalMemBytesImpl: () => number
  readonly freeMemBytesImpl: () => number
  readonly freeDiskBytesImpl: (dirPath: string) => number | null
  readonly onEmbeddingSpaceChanged: BackgroundReindexHandler | undefined
}

function resolveTargetSpec(manifest: LocalRuntimeManifest, target: string): RuntimeTargetSpec {
  if (isSupportedPlatformTarget(target)) {
    return manifest.llamaCppRelease.targets[target]
  }
  return {
    supported: false,
    unsupportedReason: `No pinned official llama.cpp release binary exists in manifest for platform target '${target}'`,
  }
}

function assertPositiveNumber(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `OrsusLocalModelManager option '${name}' must be > 0 (got ${value})`)
  }
  return value
}

function assertNonNegativeNumber(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `OrsusLocalModelManager option '${name}' must be >= 0 (got ${value})`)
  }
  return value
}

function defaultFreeDiskBytes(dirPath: string): number | null {
  try {
    let probePath = resolve(dirPath)
    while (!existsSync(probePath)) {
      const parent = dirname(probePath)
      if (parent === probePath) break
      probePath = parent
    }
    const stats = statfsSync(probePath)
    return stats.bavail * stats.bsize
  } catch (_statfsErr) {
    // Some restricted filesystems disallow statfs; degrade cleanly by reporting null.
    return null
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolveWait) => {
    setTimeout(resolveWait, ms)
  })
}

function defaultSpawnProcess(
  command: string,
  args: readonly string[],
  options: SpawnProcessOptions,
): ChildProcess {
  return nodeSpawn(command, [...args], {
    shell: false,
    stdio: options.stdio,
    detached: options.detached,
    env: options.env,
  })
}

/**
 * Resolve and validate all {@link OrsusLocalModelManager} configuration options up front against
 * the pinned `runtime-manifest.json` defaults (explicit Config -> Spec step per AGENTS.md).
 *
 * @param options - optional user/deployment overrides and test hooks.
 * @returns validated {@link ResolvedLocalModelManagerSpec}.
 */
export function resolveLocalModelManagerConfig(
  options?: OrsusLocalModelManagerOptions,
): ResolvedLocalModelManagerSpec {
  const manifest =
    options?.manifest !== undefined
      ? options.manifest
      : options?.manifestPath !== undefined
        ? loadRuntimeManifest(options.manifestPath)
        : loadRuntimeManifest()
  const defs = manifest.defaults

  const minRamMbForTier1Eco = assertPositiveNumber(
    'minRamMbForTier1Eco',
    options?.minRamMbForTier1Eco ?? options?.minRamMbForTier1 ?? defs.minRamMbForTier1Eco,
  )
  const minRamMbForTier1Balanced = assertPositiveNumber(
    'minRamMbForTier1Balanced',
    Math.max(minRamMbForTier1Eco, options?.minRamMbForTier1Balanced ?? defs.minRamMbForTier1Balanced),
  )
  const minFreeDiskMbForTier1Eco = assertPositiveNumber(
    'minFreeDiskMbForTier1Eco',
    options?.minFreeDiskMbForTier1Eco ?? defs.minFreeDiskMbForTier1Eco,
  )
  const minFreeDiskMbForTier1Balanced = assertPositiveNumber(
    'minFreeDiskMbForTier1Balanced',
    Math.max(minFreeDiskMbForTier1Eco, options?.minFreeDiskMbForTier1Balanced ?? defs.minFreeDiskMbForTier1Balanced),
  )

  const idleEvictMs =
    options?.idleEvictMs !== undefined
      ? assertNonNegativeNumber('idleEvictMs', options.idleEvictMs)
      : assertNonNegativeNumber('idleEvictMinutes', options?.idleEvictMinutes ?? defs.idleEvictMinutes) * 60_000

  return {
    storageDir: options?.storageDir ?? join(homedir(), '.orsus', 'models', 'memory-local'),
    initialTier: options?.initialTier ?? 'tier0_zero_download',
    manifest,
    target: options?.target ?? detectHostPlatformTarget(),
    assets: options?.assets ?? manifest.modelAssets,
    origins: options?.origins ?? manifest.defaultModelOrigins,
    explicitBinaryPath: options?.binaryPath,
    prebundledResourcesDir: options?.prebundledResourcesDir,
    runtimeBaseUrlOverride: options?.runtimeBaseUrlOverride,
    minRamMbForTier1Eco,
    minRamMbForTier1Balanced,
    minFreeDiskMbForTier1Eco,
    minFreeDiskMbForTier1Balanced,
    idleEvictMs,
    probeTimeoutMs: assertPositiveNumber('probeTimeoutMs', options?.probeTimeoutMs ?? defs.probeTimeoutMs),
    startupTimeoutMs: assertPositiveNumber('startupTimeoutMs', options?.startupTimeoutMs ?? defs.startupTimeoutMs),
    healthProbeTimeoutMs: assertPositiveNumber('healthProbeTimeoutMs', options?.healthProbeTimeoutMs ?? defs.healthProbeTimeoutMs),
    healthPollIntervalMs: assertPositiveNumber('healthPollIntervalMs', options?.healthPollIntervalMs ?? defs.healthPollIntervalMs),
    stopGracePeriodMs: assertPositiveNumber('stopGracePeriodMs', options?.stopGracePeriodMs ?? defs.stopGracePeriodMs),
    restartBackoffBaseMs: assertPositiveNumber('restartBackoffBaseMs', options?.restartBackoffBaseMs ?? defs.restartBackoffBaseMs),
    restartBackoffMaxMs: assertPositiveNumber('restartBackoffMaxMs', options?.restartBackoffMaxMs ?? defs.restartBackoffMaxMs),
    maxRestartAttempts: assertNonNegativeNumber('maxRestartAttempts', options?.maxRestartAttempts ?? defs.maxRestartAttempts),
    maxDownloadResumeAttempts: assertPositiveNumber(
      'maxDownloadResumeAttempts',
      options?.maxDownloadResumeAttempts ?? defs.maxDownloadResumeAttempts,
    ),
    defaultCtxSize: assertPositiveNumber('defaultCtxSize', options?.defaultCtxSize ?? defs.defaultCtxSize),
    fetchImpl: options?.fetchImpl ?? globalThis.fetch,
    spawnImpl: options?.spawnImpl ?? defaultSpawnProcess,
    sleepImpl: options?.sleepImpl ?? defaultSleep,
    totalMemBytesImpl: options?.totalMemBytesImpl ?? totalmem,
    freeMemBytesImpl: options?.freeMemBytesImpl ?? freemem,
    freeDiskBytesImpl: options?.freeDiskBytesImpl ?? defaultFreeDiskBytes,
    onEmbeddingSpaceChanged: options?.onEmbeddingSpaceChanged,
  }
}

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === code
}

function isLikelyOfflineError(err: unknown): boolean {
  if (err instanceof ModelGatewayError && err.code === 'NETWORK_ERROR') return true
  if (err instanceof TypeError) return true
  if (typeof err === 'object' && err !== null) {
    if ('code' in err) {
      const code = String(err.code)
      if (
        code === 'ENOTFOUND' ||
        code === 'EAI_AGAIN' ||
        code === 'ECONNREFUSED' ||
        code === 'ENETUNREACH' ||
        code === 'EHOSTUNREACH' ||
        code === 'ECONNRESET' ||
        code === 'ETIMEDOUT'
      ) {
        return true
      }
    }
    if ('cause' in err && err.cause !== undefined && err.cause !== err) {
      return isLikelyOfflineError(err.cause)
    }
  }
  return false
}

function createIdleReindexStatus(): BackgroundReindexStatus {
  return {
    jobId: null,
    phase: 'idle',
    fromTier: null,
    toTier: null,
    fromSpaceId: null,
    toSpaceId: null,
    processedItems: 0,
    totalItems: 0,
    percent: 0,
    startedAt: null,
    completedAt: null,
    error: null,
  }
}

function normalizeHardwareTier(tier: LocalRetrievalTier): HardwareTierId {
  if (tier === 'tier1_compact_local') return 'tier1_balanced'
  return tier
}

/**
 * Map a {@link LocalRetrievalTier} to its user-facing quality tier (`off`, `eco`, or `balanced`).
 * @param tier - hardware or retrieval tier identifier.
 * @returns corresponding {@link LocalModelQualityTier}.
 */
export function hardwareTierToQualityTier(tier: LocalRetrievalTier): LocalModelQualityTier {
  const resolved = normalizeHardwareTier(tier)
  if (resolved === 'tier1_eco') return 'eco'
  if (resolved === 'tier1_balanced') return 'balanced'
  return 'off'
}

/**
 * Map a user-facing quality tier (`off`, `eco`, or `balanced`) to its {@link HardwareTierId}.
 * @param quality - user-facing quality tier name.
 * @returns corresponding {@link HardwareTierId}.
 */
export function qualityTierToHardwareTier(quality: LocalModelQualityTier): HardwareTierId {
  if (quality === 'eco') return 'tier1_eco'
  if (quality === 'balanced') return 'tier1_balanced'
  return 'tier0_zero_download'
}

/**
 * Compute SHA-256 hex digest of a local file by streaming chunks (never loading hundreds of MB into RAM).
 * @param filePath - absolute path to the file on disk.
 * @param signal - optional cancellation signal.
 * @returns lowercase 64-char SHA-256 hex string.
 */
export async function hashLocalFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const hash = createHash('sha256')
  const stream = createReadStream(filePath, signal ? { signal } : undefined)
  for await (const chunk of stream) {
    if (typeof chunk === 'string') {
      hash.update(chunk, 'utf8')
    } else if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
      hash.update(chunk)
    } else {
      throw new ModelGatewayError('VALIDATION_FAILED', 'Unexpected stream chunk type during SHA-256 verification')
    }
  }
  return hash.digest('hex')
}

async function verifyAssetOnDisk(
  filePath: string,
  asset: LocalModelAssetSpec,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size !== asset.bytes) return false
    const actualHash = await hashLocalFileSha256(filePath, signal)
    return actualHash === asset.sha256
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) return false
    throw err
  }
}

/**
 * Probe HuggingFace-compatible mirror origins with concurrent HEAD requests and return
 * deduplicated download URLs ordered with the fastest healthy origin first.
 *
 * @param urlPath - revision-pinned repository file path starting with `/`.
 * @param origins - configured origin base URLs.
 * @param timeoutMs - probe timeout in milliseconds.
 * @param signal - optional abort signal.
 * @param fetchImpl - optional injectable fetch for tests.
 * @returns ordered download URLs.
 */
export async function orderLocalModelOrigins(
  urlPath: string,
  origins: readonly string[] = DEFAULT_LOCAL_MODEL_ORIGINS,
  timeoutMs: number = DEFAULT_MANIFEST.defaults.probeTimeoutMs,
  signal?: AbortSignal,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<readonly string[]> {
  signal?.throwIfAborted()
  const urls = [...new Set(origins.map(origin => new URL(urlPath, origin).href))]
  if (urls.length <= 1) return urls

  const raceCtrl = new AbortController()
  const timer = setTimeout(() => { raceCtrl.abort() }, timeoutMs)
  const combined = signal ? AbortSignal.any([signal, raceCtrl.signal]) : raceCtrl.signal

  const requests = urls.map(async (url) => {
    const response = await fetchImpl(url, { method: 'HEAD', signal: combined })
    return { url, response }
  })

  let winner: string | undefined
  try {
    winner = await Promise.any(
      requests.map(async (reqPromise) => {
        const { url, response } = await reqPromise
        if (!response.ok) throw new Error(`HEAD ${url} returned HTTP ${response.status}`)
        return url
      }),
    )
  } catch (_allProbesFailed) {
    // Preserve configured order when HEAD probes fail or time out.
  } finally {
    clearTimeout(timer)
    raceCtrl.abort()
    const settled = await Promise.allSettled(requests)
    await Promise.allSettled(
      settled.map(async (entry) => {
        if (entry.status === 'fulfilled') await entry.value.response.body?.cancel()
      }),
    )
  }

  signal?.throwIfAborted()
  return winner === undefined ? urls : [winner, ...urls.filter(u => u !== winner)]
}

/**
 * Download one pinned file (model GGUF or runtime archive) with HTTP Range resume (`*.part`),
 * streaming progress notifications, strict byte-size and SHA-256 verification, and atomic rename.
 *
 * @param params - asset descriptor, storage directory, candidate URLs, kind, abort signal, and progress callback.
 * @returns verified local file path.
 */
export async function downloadVerifiedLocalAsset(params: {
  readonly asset: Pick<LocalModelAssetSpec, 'id' | 'name' | 'bytes' | 'sha256'>
  readonly storageDir: string
  readonly candidateUrls: readonly string[] | (() => Promise<readonly string[]>)
  readonly kind?: 'runtime' | 'model' | undefined
  readonly maxResumeAttempts?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly onProgress?: ((progress: LocalDownloadProgress) => void) | undefined
  readonly fetchImpl?: FetchLike | undefined
}): Promise<string> {
  const { asset, storageDir, candidateUrls, signal, onProgress } = params
  const kind = params.kind ?? 'model'
  const maxResumeAttempts = params.maxResumeAttempts ?? DEFAULT_MANIFEST.defaults.maxDownloadResumeAttempts
  const fetchFn = params.fetchImpl ?? globalThis.fetch
  signal?.throwIfAborted()

  await mkdir(storageDir, { recursive: true })
  const destPath = join(storageDir, asset.name)
  const partPath = `${destPath}.part`

  onProgress?.({
    kind,
    phase: 'checking',
    assetId: asset.id,
    fileName: asset.name,
    completedBytes: 0,
    totalBytes: asset.bytes,
    percent: 0,
    speedBytesPerSec: 0,
    resumedFromBytes: 0,
  })

  try {
    const existingInfo = await stat(destPath)
    if (existingInfo.isFile() && existingInfo.size === asset.bytes) {
      const existingSha = await hashLocalFileSha256(destPath, signal)
      if (existingSha === asset.sha256) {
        onProgress?.({
          kind,
          phase: 'ready',
          assetId: asset.id,
          fileName: asset.name,
          completedBytes: asset.bytes,
          totalBytes: asset.bytes,
          percent: 100,
          speedBytesPerSec: 0,
          resumedFromBytes: asset.bytes,
        })
        return destPath
      }
    }
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT')) throw err
  }

  let lastError: Error | undefined

  const urls = typeof candidateUrls === 'function' ? await candidateUrls() : candidateUrls
  for (const url of urls) {
    signal?.throwIfAborted()
    const origin = new URL(url).origin

    for (let attempt = 1; attempt <= maxResumeAttempts; attempt += 1) {
      signal?.throwIfAborted()
      let existingPartBytes = 0
      try {
        const partStat = await stat(partPath)
        if (partStat.isFile() && partStat.size > 0 && partStat.size < asset.bytes) {
          existingPartBytes = partStat.size
        } else if (partStat.size >= asset.bytes) {
          await rm(partPath, { force: true })
        }
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) throw err
      }

      try {
        const headers: Record<string, string> = {}
        if (existingPartBytes > 0) {
          headers.Range = `bytes=${existingPartBytes}-`
        }
        const init: RequestInit = { method: 'GET', headers }
        if (signal) init.signal = signal
        const response = await fetchFn(url, init)

        if (!response.ok || !response.body) {
          await response.body?.cancel()
          throw new ModelGatewayError(
            'HTTP_ERROR',
            `Asset download from ${origin} failed with HTTP ${response.status}`,
            { status: response.status, retryable: response.status >= 500 || response.status === 429 },
          )
        }

        const resumed = existingPartBytes > 0 && response.status === 206
        const resumedFromBytes = resumed ? existingPartBytes : 0
        let completedBytes = resumedFromBytes
        const startedAt = Date.now()

        const writer = createWriteStream(partPath, {
          flags: resumed ? 'a' : 'w',
          mode: 0o600,
        })

        try {
          const reader = response.body.getReader()
          while (true) {
            signal?.throwIfAborted()
            const { done, value } = await reader.read()
            if (done) break
            completedBytes += value.byteLength
            if (completedBytes > asset.bytes) {
              await reader.cancel()
              throw new ModelGatewayError(
                'VALIDATION_FAILED',
                `Downloaded size (${completedBytes}) exceeded pinned size (${asset.bytes}) for ${asset.name}`,
              )
            }
            await new Promise<void>((resolveWrite, rejectWrite) => {
              writer.write(value, (err) => {
                if (err) rejectWrite(err)
                else resolveWrite()
              })
            })
            const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
            const deltaBytes = completedBytes - resumedFromBytes
            onProgress?.({
              kind,
              phase: 'downloading',
              assetId: asset.id,
              fileName: asset.name,
              origin,
              completedBytes,
              totalBytes: asset.bytes,
              percent: Math.min(99.9, Number(((completedBytes / asset.bytes) * 100).toFixed(2))),
              speedBytesPerSec: Math.round(deltaBytes / elapsedSec),
              resumedFromBytes,
            })
          }
        } finally {
          await new Promise<void>((resolveEnd, rejectEnd) => {
            writer.end((err?: Error | null) => {
              if (err) rejectEnd(err)
              else resolveEnd()
            })
          })
        }

        onProgress?.({
          kind,
          phase: 'verifying',
          assetId: asset.id,
          fileName: asset.name,
          origin,
          completedBytes,
          totalBytes: asset.bytes,
          percent: 99.9,
          speedBytesPerSec: 0,
          resumedFromBytes,
        })

        const finalStat = await stat(partPath)
        const actualSha = await hashLocalFileSha256(partPath, signal)
        if (finalStat.size !== asset.bytes || actualSha !== asset.sha256) {
          await rm(partPath, { force: true })
          throw new ModelGatewayError(
            'VALIDATION_FAILED',
            `Integrity check failed for ${asset.name}: expected ${asset.bytes}B / ${asset.sha256.slice(0, 12)}, got ${finalStat.size}B / ${actualSha.slice(0, 12)}`,
          )
        }

        signal?.throwIfAborted()
        await rename(partPath, destPath)
        onProgress?.({
          kind,
          phase: 'ready',
          assetId: asset.id,
          fileName: asset.name,
          origin,
          completedBytes: asset.bytes,
          totalBytes: asset.bytes,
          percent: 100,
          speedBytesPerSec: 0,
          resumedFromBytes,
        })
        return destPath
      } catch (err) {
        if (signal?.aborted) throw err
        lastError = err instanceof Error ? err : new Error(String(err))
        // Do not retry non-retryable validation/4xx errors against the same origin.
        if (err instanceof ModelGatewayError && !err.retryable) {
          break
        }
      }
    }
  }

  onProgress?.({
    kind,
    phase: 'error',
    assetId: asset.id,
    fileName: asset.name,
    completedBytes: 0,
    totalBytes: asset.bytes,
    percent: 0,
    speedBytesPerSec: 0,
    resumedFromBytes: 0,
    message: lastError?.message ?? 'All download origins failed',
  })

  if (lastError instanceof ModelGatewayError) {
    throw lastError
  }
  const offline = isLikelyOfflineError(lastError)
  throw new ModelGatewayError(
    'NETWORK_ERROR',
    offline
      ? `Offline or mirror unreachable while downloading ${asset.name}: ${lastError?.message ?? 'all origins failed'}`
      : `Failed to download ${asset.name} from all configured origins: ${lastError?.message ?? 'unknown error'}`,
    {
      retryable: true,
      cause: lastError,
      details: { offline, assetId: asset.id, fileName: asset.name },
    },
  )
}

async function execFileSafe(
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolveExec, rejectExec) => {
    nodeExecFile(
      command,
      [...args],
      { shell: false, maxBuffer: 16 * 1024 * 1024, signal },
      (err, stdout, stderr) => {
        if (err) {
          rejectExec(
            new ModelGatewayError(
              'CONFIGURATION_ERROR',
              `Command '${command}' failed: ${err.message}${stderr ? ` (${stderr.trim()})` : ''}`,
              { cause: err },
            ),
          )
          return
        }
        resolveExec({ stdout, stderr })
      },
    )
  })
}

function assertArchiveEntriesSafe(listing: string): void {
  const lines = listing.split(/\r?\n/u).map(l => l.trim()).filter(l => l.length > 0)
  for (const entry of lines) {
    if (entry.startsWith('/') || entry.startsWith('\\') || /^[a-zA-Z]:/u.test(entry)) {
      throw new ModelGatewayError('VALIDATION_FAILED', `Archive contains unsafe absolute path entry: '${entry}'`)
    }
    const segments = entry.split(/[\\/]/u)
    if (segments.includes('..')) {
      throw new ModelGatewayError('VALIDATION_FAILED', `Archive contains unsafe path-traversal entry: '${entry}'`)
    }
  }
}

async function findFileRecursive(rootDir: string, targetFileName: string, maxDepth = 4): Promise<string | null> {
  if (maxDepth < 0) return null
  try {
    const entries = await readdir(rootDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(rootDir, entry.name)
      if (entry.isFile() && entry.name === targetFileName) {
        return fullPath
      }
      if (entry.isDirectory()) {
        const nested = await findFileRecursive(fullPath, targetFileName, maxDepth - 1)
        if (nested !== null) return nested
      }
    }
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) return null
    throw err
  }
  return null
}

/**
 * Validate and extract a pinned `llama.cpp` runtime archive (`tar.gz` or `zip`) atomically
 * into `targetDir` with path-traversal protection and executable permissions.
 *
 * @param params - archive path, format, expected binary filename, destination directory, and optional abort signal.
 * @returns verified absolute path to the extracted `llama-server` executable.
 */
export async function extractVerifiedRuntimeArchive(params: {
  readonly archivePath: string
  readonly archiveFormat: 'tar.gz' | 'zip'
  readonly binaryName: string
  readonly targetDir: string
  readonly signal?: AbortSignal | undefined
}): Promise<string> {
  const { archivePath, archiveFormat, binaryName, targetDir, signal } = params
  signal?.throwIfAborted()

  const parentDir = dirname(targetDir)
  await mkdir(parentDir, { recursive: true })
  const stagingDir = join(parentDir, `.staging-${randomUUID()}`)
  await mkdir(stagingDir, { recursive: true })

  try {
    const tarBin = processPlatform === 'win32' ? 'tar.exe' : 'tar'
    if (archiveFormat === 'tar.gz') {
      const listRes = await execFileSafe(tarBin, ['-tzf', archivePath], signal)
      assertArchiveEntriesSafe(listRes.stdout)
      await execFileSafe(tarBin, ['-xzf', archivePath, '-C', stagingDir], signal)
    } else {
      const listRes = await execFileSafe(tarBin, ['-tf', archivePath], signal)
      assertArchiveEntriesSafe(listRes.stdout)
      await execFileSafe(tarBin, ['-xf', archivePath, '-C', stagingDir], signal)
    }

    const stagedBinary = await findFileRecursive(stagingDir, binaryName)
    if (stagedBinary === null) {
      throw new ModelGatewayError(
        'VALIDATION_FAILED',
        `Extracted runtime archive '${archivePath}' does not contain '${binaryName}'`,
      )
    }
    if (processPlatform !== 'win32') {
      await chmod(stagedBinary, 0o755)
    }

    signal?.throwIfAborted()
    await rm(targetDir, { recursive: true, force: true })
    await rename(stagingDir, targetDir)

    const finalBinary = await findFileRecursive(targetDir, binaryName)
    if (finalBinary === null) {
      throw new ModelGatewayError(
        'VALIDATION_FAILED',
        `Provisioned runtime directory '${targetDir}' is missing '${binaryName}' after atomic publish`,
      )
    }
    return finalBinary
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true })
    throw err
  }
}

async function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      server.close((closeErr) => {
        if (closeErr) rejectPort(closeErr)
        else resolvePort(port)
      })
    })
  })
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, processPlatform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    const info = await stat(filePath)
    return info.isFile()
  } catch (_err) {
    return false
  }
}

/**
 * Locate the portable `llama-server` executable without invoking a shell.
 * Checks explicit override, optional pre-bundled directory, optional provisioned runtime directory,
 * `ORSUS_LLAMA_SERVER_BIN`, and `PATH` directories.
 *
 * @param explicitPath - optional explicit executable path.
 * @param extraSearch - optional pre-bundled and provisioned directory locations.
 * @returns resolved executable path or null when not installed.
 */
export async function findLlamaServerBinary(
  explicitPath?: string,
  extraSearch?: {
    readonly prebundledResourcesDir?: string | undefined
    readonly provisionedDir?: string | undefined
    readonly target?: string | undefined
  },
): Promise<string | null> {
  const located = await locateLlamaServerBinaryWithSource(explicitPath, extraSearch)
  return located.binaryPath
}

async function locateLlamaServerBinaryWithSource(
  explicitPath?: string,
  extraSearch?: {
    readonly prebundledResourcesDir?: string | undefined
    readonly provisionedDir?: string | undefined
    readonly target?: string | undefined
  },
): Promise<{ readonly source: RuntimeBinarySource; readonly binaryPath: string | null }> {
  const target = extraSearch?.target ?? detectHostPlatformTarget()
  const exeName = target.startsWith('win32-') ? 'llama-server.exe' : 'llama-server'

  if (explicitPath && (await isExecutableFile(explicitPath))) {
    return { source: 'explicit', binaryPath: explicitPath }
  }

  if (extraSearch?.prebundledResourcesDir) {
    const directCandidates = [
      join(extraSearch.prebundledResourcesDir, target, exeName),
      join(extraSearch.prebundledResourcesDir, exeName),
    ]
    for (const candidate of directCandidates) {
      if (await isExecutableFile(candidate)) {
        return { source: 'prebundled', binaryPath: candidate }
      }
    }
    const nestedPrebundled = await findFileRecursive(join(extraSearch.prebundledResourcesDir, target), exeName)
    if (nestedPrebundled !== null && (await isExecutableFile(nestedPrebundled))) {
      return { source: 'prebundled', binaryPath: nestedPrebundled }
    }
  }

  if (extraSearch?.provisionedDir) {
    const provisioned = await findFileRecursive(extraSearch.provisionedDir, exeName)
    if (provisioned !== null && (await isExecutableFile(provisioned))) {
      return { source: 'provisioned', binaryPath: provisioned }
    }
  }

  const envBin = processEnv.ORSUS_LLAMA_SERVER_BIN?.trim()
  if (envBin && (await isExecutableFile(envBin))) {
    return { source: 'env', binaryPath: envBin }
  }

  const rawPath = processEnv.PATH ?? ''
  for (const dir of rawPath.split(delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const candidate = join(trimmed, exeName)
    if (await isExecutableFile(candidate)) {
      return { source: 'path', binaryPath: candidate }
    }
  }
  return { source: 'missing', binaryPath: null }
}

/** Options of {@link OrsusLocalModelManager.startRuntime}. */
export interface LocalRuntimeStartOptions {
  /** Retrieval tier to serve; omitted, the selected or installed one. */
  readonly tier?: LocalRetrievalTier | undefined
  /** Loopback port of the embedding server; omitted, a free one. */
  readonly port?: number | undefined
  /** Loopback port of the reranker; omitted, a free one. */
  readonly rerankPort?: number | undefined
  /** Start although the machine has less memory than the tier asks for. */
  readonly allowLowRamOverride?: boolean | undefined
  /** Start although the disk has less free space than the tier asks for. */
  readonly allowLowDiskOverride?: boolean | undefined
  /** Context size in tokens. */
  readonly ctxSize?: number | undefined
  /** Cancels the start. */
  readonly signal?: AbortSignal | undefined
}

interface ManagedServerHandle {
  readonly binary: string
  readonly role: 'embedding' | 'reranker'
  readonly proc: ChildProcess
  readonly detachedGroup: boolean
  readonly endpointUrl: string
  readonly modelAsset: LocalModelAssetSpec
  readonly port: number
  readonly ctxSize: number
}

function sendSignalToProcessOrGroup(proc: ChildProcess, detachedGroup: boolean, signal: NodeJS.Signals): void {
  const pid = proc.pid
  if (processPlatform !== 'win32' && detachedGroup && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, signal)
      return
    } catch (_pgKillErr) {
      // Fall through to direct child kill when child is not a process-group leader.
    }
  }
  try {
    proc.kill(signal)
  } catch (_directKillErr) {
    // Process already exited.
  }
}

function stoppedWhileStarting(): ModelGatewayError {
  return new ModelGatewayError('CONFIGURATION_ERROR', 'The local model runtime was stopped while it was starting')
}

async function terminateManagedServer(handle: ManagedServerHandle, gracePeriodMs: number): Promise<void> {
  const { proc, detachedGroup } = handle
  if (proc.exitCode !== null || proc.killed) return

  if (processPlatform === 'win32' && typeof proc.pid === 'number' && proc.pid > 0) {
    try {
      await execFileSafe('taskkill', ['/PID', String(proc.pid), '/T', '/F'])
      return
    } catch (_taskkillErr) {
      // Fallback to Node kill below.
    }
  }

  await new Promise<void>((resolveStop) => {
    const forceTimer = setTimeout(() => {
      sendSignalToProcessOrGroup(proc, detachedGroup, 'SIGKILL')
      resolveStop()
    }, gracePeriodMs)
    proc.once('exit', () => {
      clearTimeout(forceTimer)
      resolveStop()
    })
    sendSignalToProcessOrGroup(proc, detachedGroup, 'SIGTERM')
  })
}

function buildRuntimeSpawnEnv(binaryPath: string): NodeJS.ProcessEnv {
  const binDir = dirname(binaryPath)
  const env: NodeJS.ProcessEnv = { ...processEnv }
  if (processPlatform === 'linux') {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${binDir}:${env.LD_LIBRARY_PATH}` : binDir
  } else if (processPlatform === 'darwin') {
    env.DYLD_LIBRARY_PATH = env.DYLD_LIBRARY_PATH ? `${binDir}:${env.DYLD_LIBRARY_PATH}` : binDir
  }
  return env
}

/**
 * Release-ready local retrieval model & `llama.cpp` runtime lifecycle manager for Orsus Desktop & Web.
 * Defaults cleanly to Tier 0 (zero-download instant lexical/BM25+subword) and manages opt-in
 * Tier 1-Eco / Tier 1-Balanced GGUF assets, pinned 6-arch runtime provisioning, process-group
 * teardown, idle eviction, and bounded crash restart backoff.
 */
export class OrsusLocalModelManager {
  /** Resolved validated configuration spec computed up front. */
  readonly spec: ResolvedLocalModelManagerSpec
  /** Directory storing verified local GGUF model files and provisioned runtime binaries. */
  readonly storageDir: string
  /** Configured Tier 1 compact asset catalog. */
  readonly assets: readonly LocalModelAssetSpec[]
  /** HuggingFace-compatible mirror origins. */
  readonly origins: readonly string[]
  /** Minimum system RAM (MiB) before Tier 1-Eco is allowed without explicit override. */
  readonly minRamMbForTier1: number
  /** Automatic idle shutdown delay in milliseconds. */
  readonly idleEvictMs: number

  private activeTier: LocalRetrievalTier
  private resolvedHardwareTier: HardwareTierId
  private embedServer: ManagedServerHandle | null = null
  private rerankServer: ManagedServerHandle | null = null
  private runtimeState: 'stopped' | 'starting' | 'running' | 'error' = 'stopped'
  private downloadState: 'idle' | 'downloading' | 'error' = 'idle'
  private downloadProgress: LocalDownloadProgress | null = null
  private activeDownloadController: AbortController | null = null
  private runtimeBinaryPath: string | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private exitCleanupHook: (() => void) | null = null
  private sigintCleanupHook: (() => void) | null = null
  private sigtermCleanupHook: (() => void) | null = null
  private lastActivityAt: string | null = null
  private lastError: string | null = null
  private restartCounts = { embedding: 0, reranker: 0 }
  private readonly restarting = new Map<'embedding' | 'reranker', Promise<ManagedServerHandle>>()
  /** The running {@link startRuntime}; starts run one after another and a stop cancels the current one. */
  private pendingStart: { readonly controller: AbortController; readonly settled: Promise<void> } | null = null
  /** Every spawned server that has not exited, including one that is not ready yet. */
  private readonly liveServers = new Set<ManagedServerHandle>()
  private tierGeneration = 0
  /** Raised by each stop, so that starts and restarts requested before it end. */
  private stopCount = 0
  private verifiedAssetIds = new Set<string>()
  private reindexStatus: BackgroundReindexStatus = createIdleReindexStatus()
  private activeReindexController: AbortController | null = null
  private activeReindexJobId: string | null = null
  private lastStartOptions: {
    readonly tier?: LocalRetrievalTier | undefined
    readonly allowLowRamOverride?: boolean | undefined
    readonly allowLowDiskOverride?: boolean | undefined
    readonly ctxSize?: number | undefined
  } | null = null

  /**
   * Create a new {@link OrsusLocalModelManager} defaulting to Tier 0 zero-download mode.
   * @param options - storage path, manifest/tier overrides, RAM/disk thresholds, idle eviction, and test hooks.
   */
  constructor(options?: OrsusLocalModelManagerOptions) {
    this.spec = resolveLocalModelManagerConfig(options)
    this.storageDir = this.spec.storageDir
    this.assets = this.spec.assets
    this.origins = this.spec.origins
    this.minRamMbForTier1 = this.spec.minRamMbForTier1Eco
    this.idleEvictMs = this.spec.idleEvictMs
    this.activeTier = this.spec.initialTier
    this.resolvedHardwareTier = normalizeHardwareTier(this.spec.initialTier)
  }

  private provisionedRuntimeDir(): string {
    return join(
      this.storageDir,
      'runtime',
      this.spec.manifest.llamaCppRelease.tag,
      this.spec.target,
    )
  }

  private resolveAssetsForTier(
    tier: 'tier1_eco' | 'tier1_balanced',
    includeOptionalReranker: boolean,
  ): readonly LocalModelAssetSpec[] {
    const tierMatches = this.assets.filter(a => a.tier === tier)
    const pool = tierMatches.length > 0 ? tierMatches : this.assets
    return pool.filter(a => !a.optional || includeOptionalReranker)
  }

  private resolvePrimaryEmbeddingAsset(tier: HardwareTierId): LocalModelAssetSpec | undefined {
    const preferred =
      tier === 'tier1_eco'
        ? this.assets.find(a => a.role === 'embedding' && a.tier === 'tier1_eco')
        : this.assets.find(a => a.role === 'embedding' && a.tier === 'tier1_balanced')
    return preferred ?? this.assets.find(a => a.role === 'embedding' && !a.optional) ?? this.assets.find(a => a.role === 'embedding')
  }

  private resolveRerankerAsset(tier: HardwareTierId): LocalModelAssetSpec | undefined {
    if (tier === 'tier1_eco') return undefined
    return (
      this.assets.find(a => a.role === 'reranker' && a.tier === 'tier1_balanced') ??
      this.assets.find(a => a.role === 'reranker')
    )
  }

  private recordDownloadFailure(signal: AbortSignal, err: unknown): void {
    if (signal.aborted) {
      this.downloadState = 'idle'
      this.downloadProgress = null
    } else {
      this.downloadState = 'error'
      this.lastError = err instanceof Error ? err.message : String(err)
    }
  }

  private releaseDownloadController(controller: AbortController): void {
    if (this.activeDownloadController === controller) {
      this.activeDownloadController = null
    }
  }

  /** Delete the installed llama.cpp runtime, if present, and append its path to `removed`. */
  private async removeRuntimeDir(removed: string[]): Promise<void> {
    const runtimeDir = join(this.storageDir, 'runtime')
    try {
      await stat(runtimeDir)
      await rm(runtimeDir, { recursive: true, force: true })
      removed.push(runtimeDir)
      this.runtimeBinaryPath = null
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT')) throw err
    }
  }

  /**
   * Evaluate host RAM, free disk, and platform support to recommend Tier 0, Tier 1-Eco, or Tier 1-Balanced.
   * @returns {@link TierRecommendation}.
   */
  recommendTier(): TierRecommendation {
    const totalMb = Math.round(this.spec.totalMemBytesImpl() / (1024 * 1024))
    const freeMb = Math.round(this.spec.freeMemBytesImpl() / (1024 * 1024))
    const freeDiskBytes = this.spec.freeDiskBytesImpl(this.storageDir)
    const hostFreeDiskMb = freeDiskBytes !== null ? Math.round(freeDiskBytes / (1024 * 1024)) : null

    const targetSpec = resolveTargetSpec(this.spec.manifest, this.spec.target)
    const platformSupported = targetSpec.supported
    const unsupportedReason = targetSpec.supported ? null : targetSpec.unsupportedReason

    const lowRamProtected = totalMb < this.spec.minRamMbForTier1Eco
    const lowDiskProtected = hostFreeDiskMb !== null && hostFreeDiskMb < this.spec.minFreeDiskMbForTier1Eco

    // The fields that every recommendation reports about the tier and this host.
    const recommend = <T extends TierRecommendation['recommendedTier'] & TierRecommendation['recommendedHardwareTier']>(tier: T) => ({
      recommendedTier: tier,
      recommendedHardwareTier: tier,
      hostTotalRamMb: totalMb,
      hostFreeRamMb: freeMb,
      hostFreeDiskMb,
      minRamMbForTier1: this.spec.minRamMbForTier1Eco,
      minRamMbForTier1Balanced: this.spec.minRamMbForTier1Balanced,
      minFreeDiskMbForTier1Eco: this.spec.minFreeDiskMbForTier1Eco,
      minFreeDiskMbForTier1Balanced: this.spec.minFreeDiskMbForTier1Balanced,
    })

    if (!platformSupported) {
      return {
        ...recommend('tier0_zero_download'),
        lowRamProtected,
        lowDiskProtected,
        platformSupported: false,
        unsupportedReason,
        includeOptionalRerankerRecommended: false,
        reason: `Target ${this.spec.target} has no pinned llama.cpp prebuilt binary (${unsupportedReason ?? 'unsupported'}); staying on Tier 0 zero-download lexical/BM25+subword mode.`,
      }
    }

    if (lowRamProtected) {
      return {
        ...recommend('tier0_zero_download'),
        lowRamProtected: true,
        lowDiskProtected,
        platformSupported: true,
        unsupportedReason: null,
        includeOptionalRerankerRecommended: false,
        reason: `Host RAM (${totalMb} MiB) is below ${this.spec.minRamMbForTier1Eco} MiB safety threshold; staying on Tier 0 zero-download lexical/BM25+subword mode.`,
      }
    }

    if (lowDiskProtected) {
      return {
        ...recommend('tier0_zero_download'),
        lowRamProtected: false,
        lowDiskProtected: true,
        platformSupported: true,
        unsupportedReason: null,
        includeOptionalRerankerRecommended: false,
        reason: `Free disk space (${hostFreeDiskMb} MiB) is below ${this.spec.minFreeDiskMbForTier1Eco} MiB required for Tier 1-Eco; staying on Tier 0 zero-download mode.`,
      }
    }

    const diskSupportsBalanced =
      hostFreeDiskMb === null || hostFreeDiskMb >= this.spec.minFreeDiskMbForTier1Balanced
    if (totalMb >= this.spec.minRamMbForTier1Balanced && diskSupportsBalanced) {
      return {
        ...recommend('tier1_balanced'),
        lowRamProtected: false,
        lowDiskProtected: false,
        platformSupported: true,
        unsupportedReason: null,
        includeOptionalRerankerRecommended: true,
        reason: `Host RAM (${totalMb} MiB) and disk support Tier 1-Balanced (Qwen3-Embedding-0.6B Q8_0 + fast bge-reranker-v2-m3 Q4_0).`,
      }
    }

    return {
      ...recommend('tier1_eco'),
      lowRamProtected: false,
      lowDiskProtected: false,
      platformSupported: true,
      unsupportedReason: null,
      includeOptionalRerankerRecommended: false,
      reason: `Host RAM (${totalMb} MiB) supports Tier 1-Eco (compact Qwen3-Embedding-0.6B Q4_K_M, ~378 MiB disk / ~550 MiB RAM).`,
    }
  }

  /**
   * Inspect whether the pinned `llama-server` runtime binary is available from explicit config,
   * pre-bundled desktop resources, provisioned app data, environment, or PATH.
   *
   * @returns {@link LocalRuntimeProvisionStatus}.
   */
  async inspectRuntime(): Promise<LocalRuntimeProvisionStatus> {
    const targetSpec = resolveTargetSpec(this.spec.manifest, this.spec.target)
    const located = await locateLlamaServerBinaryWithSource(this.spec.explicitBinaryPath, {
      prebundledResourcesDir: this.spec.prebundledResourcesDir,
      provisionedDir: this.provisionedRuntimeDir(),
      target: this.spec.target,
    })
    return {
      target: this.spec.target,
      supported: targetSpec.supported,
      unsupportedReason: targetSpec.supported ? null : targetSpec.unsupportedReason,
      releaseTag: this.spec.manifest.llamaCppRelease.tag,
      source: located.source,
      binaryPath: located.binaryPath,
      archiveBytes: targetSpec.supported ? targetSpec.bytes : 0,
      installed: located.binaryPath !== null,
    }
  }

  /**
   * Download, SHA-256 verify, and atomically extract the pinned official `llama.cpp` release
   * binary for the active OS x Arch target into `<storageDir>/runtime/<tag>/<target>/`.
   *
   * @param options - optional mirror base URL override, cancellation signal, and progress callback.
   * @returns verified absolute path to the provisioned `llama-server` binary.
   */
  async provisionRuntime(options?: {
    readonly mirrorBaseUrl?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly onProgress?: ((progress: LocalDownloadProgress) => void) | undefined
  }): Promise<string> {
    const existing = await this.inspectRuntime()
    if (existing.binaryPath !== null && (existing.source === 'explicit' || existing.source === 'prebundled' || existing.source === 'provisioned')) {
      this.runtimeBinaryPath = existing.binaryPath
      return existing.binaryPath
    }

    const targetSpec = resolveTargetSpec(this.spec.manifest, this.spec.target)
    if (!targetSpec.supported) {
      throw new ModelGatewayError(
        'UNSUPPORTED_OPERATION',
        `Cannot provision llama-server for unsupported target '${this.spec.target}': ${targetSpec.unsupportedReason}`,
      )
    }

    if (this.activeDownloadController !== null) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', 'A local runtime or model download is already in progress')
    }

    const downloadCtrl = new AbortController()
    this.activeDownloadController = downloadCtrl
    const combinedSignal = options?.signal
      ? AbortSignal.any([options.signal, downloadCtrl.signal])
      : downloadCtrl.signal

    const emitProgress = (progress: LocalDownloadProgress): void => {
      this.downloadProgress = progress
      options?.onProgress?.(progress)
    }

    const mirrorBase = options?.mirrorBaseUrl?.trim() ?? this.spec.runtimeBaseUrlOverride?.trim()
    const candidateUrls: string[] = []
    if (mirrorBase && mirrorBase.length > 0) {
      const normalizedMirror = mirrorBase.endsWith('/') ? mirrorBase : `${mirrorBase}/`
      candidateUrls.push(new URL(targetSpec.archiveName, normalizedMirror).href)
    }
    if (!candidateUrls.includes(targetSpec.url)) {
      candidateUrls.push(targetSpec.url)
    }

    const runtimeDownloadDir = join(this.storageDir, 'runtime', '.downloads')
    const runtimeTargetDir = this.provisionedRuntimeDir()
    const assetId = `llama_cpp_${this.spec.manifest.llamaCppRelease.tag}_${this.spec.target}`

    this.downloadState = 'downloading'
    this.lastError = null

    try {
      const archivePath = await downloadVerifiedLocalAsset({
        asset: {
          id: assetId,
          name: targetSpec.archiveName,
          bytes: targetSpec.bytes,
          sha256: targetSpec.sha256,
        },
        storageDir: runtimeDownloadDir,
        candidateUrls,
        kind: 'runtime',
        maxResumeAttempts: this.spec.maxDownloadResumeAttempts,
        signal: combinedSignal,
        onProgress: emitProgress,
        fetchImpl: this.spec.fetchImpl,
      })

      emitProgress({
        kind: 'runtime',
        phase: 'extracting',
        assetId,
        fileName: targetSpec.archiveName,
        completedBytes: targetSpec.bytes,
        totalBytes: targetSpec.bytes,
        percent: 99.9,
        speedBytesPerSec: 0,
        resumedFromBytes: 0,
      })

      const extractedBinary = await extractVerifiedRuntimeArchive({
        archivePath,
        archiveFormat: targetSpec.archiveFormat,
        binaryName: targetSpec.binaryName,
        targetDir: runtimeTargetDir,
        signal: combinedSignal,
      })

      // Clean up the verified archive after atomic extraction so disk space is not doubled.
      await rm(archivePath, { force: true })

      this.runtimeBinaryPath = extractedBinary
      this.downloadState = 'idle'
      emitProgress({
        kind: 'runtime',
        phase: 'ready',
        assetId,
        fileName: targetSpec.binaryName,
        completedBytes: targetSpec.bytes,
        totalBytes: targetSpec.bytes,
        percent: 100,
        speedBytesPerSec: 0,
        resumedFromBytes: 0,
      })
      return extractedBinary
    } catch (err) {
      this.recordDownloadFailure(combinedSignal, err)
      throw err
    } finally {
      this.releaseDownloadController(downloadCtrl)
    }
  }

  /**
   * Inspect installed and partial Tier 1 GGUF files on disk without starting any network call.
   * @returns list of {@link LocalAssetStatus} entries.
   */
  async inspectAssets(): Promise<readonly LocalAssetStatus[]> {
    const out: LocalAssetStatus[] = []
    for (const asset of this.assets) {
      const filePath = join(this.storageDir, asset.name)
      const partPath = `${filePath}.part`
      let installed = false
      let partialBytes = 0

      try {
        const info = await stat(filePath)
        installed = info.isFile() && info.size === asset.bytes
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) throw err
      }

      if (!installed) {
        try {
          const partInfo = await stat(partPath)
          if (partInfo.isFile()) partialBytes = partInfo.size
        } catch (err) {
          if (!isErrnoCode(err, 'ENOENT')) throw err
        }
      }

      out.push({
        id: asset.id,
        tier: asset.tier,
        role: asset.role,
        name: asset.name,
        repoId: asset.repoId,
        revision: asset.revision,
        bytes: asset.bytes,
        estimatedRamMb: asset.estimatedRamMb,
        optional: asset.optional,
        installed,
        partialBytes,
        filePath,
      })
    }
    return out
  }

  /**
   * Compute the deterministic {@link ManagedEmbeddingSpace} produced by one retrieval tier's
   * primary embedding asset, or `null` for `tier0_zero_download` (lexical-only Off mode).
   *
   * @param tier - target hardware tier or quality tier alias.
   * @returns managed embedding space descriptor, or `null` when no dense model applies.
   */
  getEmbeddingSpaceForTier(tier: LocalRetrievalTier | LocalModelQualityTier): ManagedEmbeddingSpace | null {
    const hardwareTier: HardwareTierId =
      tier === 'off' || tier === 'eco' || tier === 'balanced'
        ? qualityTierToHardwareTier(tier)
        : normalizeHardwareTier(tier)
    if (hardwareTier === 'tier0_zero_download') return null
    const primaryEmbed = this.resolvePrimaryEmbeddingAsset(hardwareTier)
    if (!primaryEmbed) return null
    return embeddingSpaceForAsset(primaryEmbed, primaryEmbed.queryInstruction ?? '', this.spec.defaultCtxSize)
  }

  /** Selected hardware tier without rescanning the model directory. */
  get activeHardwareTier(): HardwareTierId {
    return this.resolvedHardwareTier
  }

  /**
   * Return the current non-blocking background reindex status snapshot.
   * @returns {@link BackgroundReindexStatus}.
   */
  getReindexStatus(): BackgroundReindexStatus {
    return this.reindexStatus
  }

  /**
   * Trigger a non-blocking background reindex after a pack or embedding-space switch.
   * Supersedes and cancels any prior in-flight background reindex job without blocking the caller.
   *
   * @param params - source tier, target tier, and optional override handler.
   * @returns immediate {@link BackgroundReindexStatus} snapshot for the started (or completed) job.
   */
  triggerBackgroundReindex(params: {
    readonly fromTier: HardwareTierId
    readonly toTier: HardwareTierId
    readonly handler?: BackgroundReindexHandler | undefined
  }): BackgroundReindexStatus {
    const fromSpaceId = this.getEmbeddingSpaceForTier(params.fromTier)?.id ?? null
    const toSpaceId = this.getEmbeddingSpaceForTier(params.toTier)?.id ?? null
    if (fromSpaceId === toSpaceId) {
      return this.reindexStatus
    }

    if (this.activeReindexController !== null) {
      this.activeReindexController.abort(new Error('Superseded by newer local model pack selection'))
      this.activeReindexController = null
    }

    const jobId = `reindex_${randomUUID()}`
    const startedAt = new Date().toISOString()
    const handler = params.handler ?? this.spec.onEmbeddingSpaceChanged

    if (handler === undefined) {
      this.activeReindexJobId = null
      this.reindexStatus = {
        jobId,
        phase: 'completed',
        fromTier: params.fromTier,
        toTier: params.toTier,
        fromSpaceId,
        toSpaceId,
        processedItems: 0,
        totalItems: 0,
        percent: 100,
        startedAt,
        completedAt: startedAt,
        error: null,
      }
      return this.reindexStatus
    }

    const controller = new AbortController()
    this.activeReindexController = controller
    this.activeReindexJobId = jobId
    this.reindexStatus = {
      jobId,
      phase: 'running',
      fromTier: params.fromTier,
      toTier: params.toTier,
      fromSpaceId,
      toSpaceId,
      processedItems: 0,
      totalItems: 0,
      percent: 0,
      startedAt,
      completedAt: null,
      error: null,
    }

    const reportProgress = (processedItems: number, totalItems: number): void => {
      if (this.activeReindexJobId !== jobId || controller.signal.aborted) return
      const safeTotal = Math.max(0, Math.floor(totalItems))
      const safeProcessed = Math.max(0, Math.min(safeTotal > 0 ? safeTotal : Math.floor(processedItems), Math.floor(processedItems)))
      const percent = safeTotal > 0
        ? Math.min(100, Number(((safeProcessed / safeTotal) * 100).toFixed(1)))
        : 0
      this.reindexStatus = {
        ...this.reindexStatus,
        processedItems: safeProcessed,
        totalItems: safeTotal,
        percent,
      }
    }

    void Promise.resolve()
      .then(() =>
        handler({
          jobId,
          fromTier: params.fromTier,
          toTier: params.toTier,
          fromSpaceId,
          toSpaceId,
          signal: controller.signal,
          reportProgress,
        }),
      )
      .then(() => {
        if (this.activeReindexJobId !== jobId) return
        this.activeReindexController = null
        this.activeReindexJobId = null
        if (controller.signal.aborted) {
          this.reindexStatus = {
            ...this.reindexStatus,
            phase: 'cancelled',
            completedAt: new Date().toISOString(),
          }
          return
        }
        this.reindexStatus = {
          ...this.reindexStatus,
          phase: 'completed',
          processedItems: Math.max(this.reindexStatus.processedItems, this.reindexStatus.totalItems),
          percent: 100,
          completedAt: new Date().toISOString(),
          error: null,
        }
      })
      .catch((err: unknown) => {
        if (this.activeReindexJobId !== jobId) return
        this.activeReindexController = null
        this.activeReindexJobId = null
        if (controller.signal.aborted) {
          this.reindexStatus = {
            ...this.reindexStatus,
            phase: 'cancelled',
            completedAt: new Date().toISOString(),
            error: null,
          }
          return
        }
        this.reindexStatus = {
          ...this.reindexStatus,
          phase: 'error',
          completedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        }
      })

    return this.reindexStatus
  }

  /**
   * Cancel any in-flight background reindex job cleanly without blocking.
   * @returns `true` if a running reindex was aborted, `false` when idle.
   */
  cancelBackgroundReindex(): boolean {
    if (this.activeReindexController === null) return false
    const ctrl = this.activeReindexController
    this.activeReindexController = null
    this.activeReindexJobId = null
    ctrl.abort(new Error('Background memory reindex cancelled by user'))
    this.reindexStatus = {
      ...this.reindexStatus,
      phase: 'cancelled',
      completedAt: new Date().toISOString(),
      error: null,
    }
    return true
  }

  /**
   * Verify on-disk SHA-256 checksums for every GGUF asset in one tier pack without network access.
   *
   * @param tier - target hardware tier or `off`/`eco`/`balanced` quality tier.
   * @param signal - optional cancellation signal.
   * @returns structured {@link PackVerificationResult}.
   */
  async verifyTierAssets(
    tier: LocalRetrievalTier | LocalModelQualityTier,
    signal?: AbortSignal,
  ): Promise<PackVerificationResult> {
    const hardwareTier: HardwareTierId =
      tier === 'off' || tier === 'eco' || tier === 'balanced'
        ? qualityTierToHardwareTier(tier)
        : normalizeHardwareTier(tier)
    const qualityTier = hardwareTierToQualityTier(hardwareTier)
    if (hardwareTier === 'tier0_zero_download') {
      return { tier: hardwareTier, qualityTier, verified: true, assets: [] }
    }

    const targets = this.resolveAssetsForTier(hardwareTier, true)
    const outcomes: LocalAssetVerificationOutcome[] = []
    for (const asset of targets) {
      signal?.throwIfAborted()
      const filePath = join(this.storageDir, asset.name)
      let exists = false
      let sizeMatches = false
      let actualSha256: string | null = null
      let hashMatches = false

      try {
        const info = await stat(filePath)
        exists = info.isFile()
        sizeMatches = exists && info.size === asset.bytes
        if (exists) {
          actualSha256 = await hashLocalFileSha256(filePath, signal)
          hashMatches = sizeMatches && actualSha256 === asset.sha256
        }
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) throw err
      }

      if (hashMatches) {
        this.verifiedAssetIds.add(asset.id)
      } else {
        this.verifiedAssetIds.delete(asset.id)
      }

      outcomes.push({
        assetId: asset.id,
        fileName: asset.name,
        expectedSha256: asset.sha256,
        actualSha256,
        exists,
        sizeMatches,
        hashMatches,
        filePath,
      })
    }

    const requiredTargets = targets.filter(a => !a.optional)
    const requiredOutcomes = outcomes.filter(o => requiredTargets.some(r => r.id === o.assetId))
    const verified = requiredOutcomes.length > 0 && requiredOutcomes.every(o => o.hashMatches)
    return { tier: hardwareTier, qualityTier, verified, assets: outcomes }
  }

  /**
   * Build structured descriptors for the `Off`, `Eco`, and `Balanced` local model packs including
   * pinned SHA-256 digests, disk/RAM footprint, offline readiness, and verification state.
   *
   * @param options - pass `{ verifyHashes: true }` to stream-hash installed files on disk.
   * @returns ordered list of three {@link LocalModelPackDescriptor} entries (`off`, `eco`, `balanced`).
   */
  async getModelPackDescriptors(options?: {
    readonly verifyHashes?: boolean | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<readonly LocalModelPackDescriptor[]> {
    const [assets, runtime] = await Promise.all([this.inspectAssets(), this.inspectRuntime()])
    const rec = this.recommendTier()
    if (options?.verifyHashes === true) {
      await this.verifyTierAssets('tier1_eco', options.signal)
      await this.verifyTierAssets('tier1_balanced', options.signal)
    }
    return this.buildPackDescriptors(assets, runtime, rec)
  }

  /**
   * Remove downloaded GGUF and `.part` files belonging to one specific Tier 1 pack (`eco` or `balanced`)
   * without deleting the other pack. Switches cleanly back to `tier0_zero_download` if removing the active pack.
   *
   * @param tier - pack to remove (`tier1_eco`, `tier1_balanced`, `eco`, or `balanced`).
   * @param options - pass `{ removeRuntimeIfUnused: true }` to delete the provisioned runtime when no Tier 1 files remain.
   * @returns list of removed file or directory paths.
   */
  async removeTierPack(
    tier: 'tier1_eco' | 'tier1_balanced' | 'eco' | 'balanced',
    options?: { readonly removeRuntimeIfUnused?: boolean | undefined },
  ): Promise<readonly string[]> {
    const hardwareTier: 'tier1_eco' | 'tier1_balanced' =
      tier === 'eco' || tier === 'tier1_eco' ? 'tier1_eco' : 'tier1_balanced'
    if (this.resolvedHardwareTier === hardwareTier) {
      this.cancelBackgroundReindex()
      await this.setActiveTier('tier0_zero_download')
    }
    const targets = this.assets.filter(a => a.tier === hardwareTier)
    const removed: string[] = []
    for (const asset of targets) {
      this.verifiedAssetIds.delete(asset.id)
      const dest = join(this.storageDir, asset.name)
      const part = `${dest}.part`
      for (const candidate of [dest, part]) {
        try {
          await stat(candidate)
          await rm(candidate, { force: true })
          removed.push(candidate)
        } catch (err) {
          if (!isErrnoCode(err, 'ENOENT')) throw err
        }
      }
    }
    if (options?.removeRuntimeIfUnused === true) {
      const remaining = await this.inspectAssets()
      const anyInstalled = remaining.some(a => a.installed || a.partialBytes > 0)
      if (!anyInstalled) {
        await this.removeRuntimeDir(removed)
      }
    }
    return removed
  }

  /**
   * Select a user-facing quality tier (`off`, `eco`, or `balanced`) and trigger a non-blocking
   * background reindex whenever the active embedding space changes.
   *
   * @param quality - target quality tier (`off`, `eco`, or `balanced`).
   * @param options - optional background reindex controls.
   * @returns previous tier, active tier, and immediate {@link BackgroundReindexStatus}.
   */
  async selectQualityTier(
    quality: LocalModelQualityTier,
    options?: {
      readonly triggerReindex?: boolean | undefined
      readonly reindexHandler?: BackgroundReindexHandler | undefined
    },
  ): Promise<SelectQualityTierResult> {
    const previousTier = this.resolvedHardwareTier
    const targetHardwareTier = qualityTierToHardwareTier(quality)
    await this.setActiveTier(targetHardwareTier, { triggerReindex: false })
    const reindex =
      options?.triggerReindex === false
        ? this.reindexStatus
        : this.triggerBackgroundReindex({
          fromTier: previousTier,
          toTier: targetHardwareTier,
          handler: options?.reindexHandler,
        })
    return {
      previousTier,
      activeTier: targetHardwareTier,
      qualityTier: quality,
      reindex,
    }
  }

  /**
   * Select the retrieval tier and stop any child processes using the previous tier.
   * When the active embedding space changes and an `onEmbeddingSpaceChanged` callback is configured,
   * triggers a non-blocking background reindex unless `options.triggerReindex` is `false`.
   * @param tier - target tier.
   * @param options - optional background reindex toggle.
   * @returns void.
   */
  async setActiveTier(
    tier: LocalRetrievalTier,
    options?: { readonly triggerReindex?: boolean | undefined },
  ): Promise<void> {
    const previousTier = this.resolvedHardwareTier
    const resolved = normalizeHardwareTier(tier)
    if (tier === 'tier0_zero_download' || this.resolvedHardwareTier !== resolved) {
      this.tierGeneration += 1
      this.lastStartOptions = null
      await this.stopRuntime()
    }
    this.activeTier = tier
    this.resolvedHardwareTier = resolved
    if (
      options?.triggerReindex !== false &&
      previousTier !== resolved &&
      this.spec.onEmbeddingSpaceChanged !== undefined
    ) {
      this.triggerBackgroundReindex({ fromTier: previousTier, toTier: resolved })
    }
  }

  /**
   * Install one complete hardware tier (`tier1_eco` or `tier1_balanced`), provisioning the
   * pinned `llama.cpp` runtime if missing and downloading + SHA-256-verifying the tier's GGUF weights.
   *
   * @param tier - target hardware tier (`tier1_eco` or `tier1_balanced`).
   * @param options - mirror overrides, optional reranker flag, cancellation signal, and progress callback.
   * @returns provisioned binary path and verified asset paths.
   */
  async installTier(
    tier: 'tier1_eco' | 'tier1_balanced',
    options?: {
      readonly includeOptionalReranker?: boolean | undefined
      readonly provisionRuntimeIfMissing?: boolean | undefined
      readonly mirror?: string | undefined
      readonly runtimeMirrorBaseUrl?: string | undefined
      readonly signal?: AbortSignal | undefined
      readonly onProgress?: ((progress: LocalDownloadProgress) => void) | undefined
    },
  ): Promise<TierInstallResult> {
    let runtimeBinaryPath: string | null = null
    if (options?.provisionRuntimeIfMissing !== false) {
      const inspected = await this.inspectRuntime()
      runtimeBinaryPath =
        inspected.binaryPath !== null
          ? inspected.binaryPath
          : await this.provisionRuntime({
            mirrorBaseUrl: options?.runtimeMirrorBaseUrl,
            signal: options?.signal,
            onProgress: options?.onProgress,
          })
    }
    const includeReranker =
      options?.includeOptionalReranker !== undefined
        ? options.includeOptionalReranker
        : tier === 'tier1_balanced'
    const targets = this.resolveAssetsForTier(tier, includeReranker)
    const assetPaths = await this.installTier1({
      assetIds: targets.map(t => t.id),
      mirror: options?.mirror,
      signal: options?.signal,
      onProgress: options?.onProgress,
    })
    return { tier, runtimeBinaryPath, assetPaths }
  }

  /**
   * Download and SHA-256-verify Tier 1 compact local model asset(s) with mirror fallback and resume.
   * Tracks live progress for Orsus Settings UI and supports cancellation via {@link cancelDownload}.
   *
   * @param options - tier, asset filter, mirror, runtime provisioning, abort signal, and progress options.
   * @returns map of asset ID -> verified local file path.
   */
  async installTier1(options?: {
    readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
    readonly includeOptionalReranker?: boolean | undefined
    readonly provisionRuntimeIfMissing?: boolean | undefined
    readonly assetIds?: readonly string[] | undefined
    readonly mirror?: string | undefined
    readonly runtimeMirrorBaseUrl?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly onProgress?: ((progress: LocalDownloadProgress) => void) | undefined
  }): Promise<Readonly<Record<string, string>>> {
    if (options?.provisionRuntimeIfMissing === true) {
      const inspected = await this.inspectRuntime()
      if (inspected.binaryPath === null) {
        await this.provisionRuntime({
          mirrorBaseUrl: options.runtimeMirrorBaseUrl,
          signal: options.signal,
          onProgress: options.onProgress,
        })
      }
    }

    if (this.activeDownloadController !== null) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', 'A Tier 1 local model download is already in progress')
    }

    const includeOptional = options?.includeOptionalReranker === true
    const allowedIds = options?.assetIds ? new Set(options.assetIds) : null
    const targets =
      allowedIds !== null
        ? this.assets.filter(a => allowedIds.has(a.id))
        : options?.tier !== undefined
          ? this.resolveAssetsForTier(options.tier, includeOptional)
          : this.assets.filter(a => !a.optional || includeOptional)

    if (targets.length === 0) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', 'No Tier 1 local model assets matched the install request')
    }

    const downloadCtrl = new AbortController()
    this.activeDownloadController = downloadCtrl
    const combinedSignal = options?.signal
      ? AbortSignal.any([options.signal, downloadCtrl.signal])
      : downloadCtrl.signal

    const configuredOrigins = options?.mirror?.trim()
      ? [options.mirror.trim(), ...this.origins.filter(o => o !== options.mirror?.trim())]
      : this.origins

    const emitProgress = (progress: LocalDownloadProgress): void => {
      this.downloadProgress = progress
      options?.onProgress?.(progress)
    }

    this.downloadState = 'downloading'
    this.lastError = null
    const installedPaths: Record<string, string> = {}

    try {
      for (const asset of targets) {
        combinedSignal.throwIfAborted()
        const dest = await downloadVerifiedLocalAsset({
          asset,
          storageDir: this.storageDir,
          candidateUrls: () => {
            emitProgress({
              kind: 'model',
              phase: 'probing',
              assetId: asset.id,
              fileName: asset.name,
              completedBytes: 0,
              totalBytes: asset.bytes,
              percent: 0,
              speedBytesPerSec: 0,
              resumedFromBytes: 0,
            })
            return orderLocalModelOrigins(
              asset.urlPath, configuredOrigins, this.spec.probeTimeoutMs, combinedSignal, this.spec.fetchImpl,
            )
          },
          kind: 'model',
          maxResumeAttempts: this.spec.maxDownloadResumeAttempts,
          signal: combinedSignal,
          onProgress: emitProgress,
          fetchImpl: this.spec.fetchImpl,
        })
        installedPaths[asset.id] = dest
        this.verifiedAssetIds.add(asset.id)
      }

      this.downloadState = 'idle'
      return installedPaths
    } catch (err) {
      this.recordDownloadFailure(combinedSignal, err)
      throw err
    } finally {
      this.releaseDownloadController(downloadCtrl)
    }
  }

  /**
   * Cancel an in-progress Tier 1 runtime or model download, preserving any `.part` file for HTTP Range resume.
   * @returns `true` if an active download was aborted, `false` when idle.
   */
  cancelDownload(): boolean {
    if (this.activeDownloadController === null) return false
    const ctrl = this.activeDownloadController
    this.activeDownloadController = null
    this.downloadState = 'idle'
    this.downloadProgress = null
    ctrl.abort(new Error('Local model download canceled by user'))
    return true
  }

  /**
   * Reset the idle-eviction timer whenever a local inference request is served.
   * @returns void.
   */
  touchActivity(): void {
    this.lastActivityAt = new Date().toISOString()
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (this.runtimeState === 'running' && this.idleEvictMs > 0) {
      this.idleTimer = setTimeout(() => {
        // A start in progress decides about the servers itself.
        if (this.pendingStart === null) void this.stopServers()
        else this.touchActivity()
      }, this.idleEvictMs)
      this.idleTimer.unref()
    }
  }

  private registerProcessCleanupHooks(): void {
    if (this.exitCleanupHook !== null) return
    const killAllSync = (): void => {
      for (const server of this.liveServers) sendSignalToProcessOrGroup(server.proc, server.detachedGroup, 'SIGTERM')
    }
    const onSignal = (): void => {
      killAllSync()
    }
    this.exitCleanupHook = killAllSync
    this.sigintCleanupHook = onSignal
    this.sigtermCleanupHook = onSignal
    process.once('exit', killAllSync)
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
  }

  private unregisterProcessCleanupHooks(): void {
    if (this.exitCleanupHook !== null) {
      process.off('exit', this.exitCleanupHook)
      this.exitCleanupHook = null
    }
    if (this.sigintCleanupHook !== null) {
      process.off('SIGINT', this.sigintCleanupHook)
      this.sigintCleanupHook = null
    }
    if (this.sigtermCleanupHook !== null) {
      process.off('SIGTERM', this.sigtermCleanupHook)
      this.sigtermCleanupHook = null
    }
  }

  private async spawnManagedServer(params: {
    readonly role: 'embedding' | 'reranker'
    readonly binary: string
    readonly asset: LocalModelAssetSpec
    readonly modelFilePath: string
    readonly port: number
    readonly ctxSize: number
    readonly signal?: AbortSignal | undefined
  }): Promise<ManagedServerHandle> {
    const baseRoot = `http://127.0.0.1:${params.port}`
    const apiBase = `${baseRoot}/v1`
    const modeArgs =
      params.role === 'embedding'
        ? ['--embeddings', '--pooling', params.asset.pooling ?? 'last']
        : ['--reranking']

    const args = [
      '--model',
      params.modelFilePath,
      '--host',
      '127.0.0.1',
      '--port',
      String(params.port),
      ...modeArgs,
      '--ctx-size',
      String(params.ctxSize),
      '--parallel',
      '1',
    ]

    const detachedGroup = processPlatform !== 'win32'
    const proc = this.spec.spawnImpl(params.binary, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: detachedGroup,
      env: buildRuntimeSpawnEnv(params.binary),
    })

    const handle: ManagedServerHandle = {
      binary: params.binary,
      role: params.role,
      proc,
      detachedGroup,
      endpointUrl: apiBase,
      modelAsset: params.asset,
      port: params.port,
      ctxSize: params.ctxSize,
    }

    this.liveServers.add(handle)
    const exitState: { exited: boolean; code: number | null; startFailure?: Error } = { exited: false, code: null }
    let stderrTail = ''
    proc.stderr?.on('data', (chunk: unknown) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : ''
      if (text.length > 0) {
        stderrTail = (stderrTail + text).slice(-512)
      }
    })
    proc.once('error', (error) => {
      exitState.startFailure = error
      if (proc.pid === undefined) this.liveServers.delete(handle)
    })
    proc.once('exit', (code) => {
      this.liveServers.delete(handle)
      exitState.exited = true
      exitState.code = code
      if (params.role === 'embedding' && this.embedServer === handle) {
        this.embedServer = null
        if (this.runtimeState === 'running') {
          this.runtimeState = 'stopped'
        }
      }
      if (params.role === 'reranker' && this.rerankServer === handle) {
        this.rerankServer = null
      }
    })

    const deadline = Date.now() + this.spec.startupTimeoutMs
    try {
      while (Date.now() < deadline) {
        params.signal?.throwIfAborted()
        if (exitState.startFailure !== undefined) {
          throw new ModelGatewayError('NETWORK_ERROR', `llama-server (${params.role}) could not be started: ${exitState.startFailure.message}`)
        }
        if (exitState.exited) {
          const detail = stderrTail.trim()
          throw new ModelGatewayError(
            'NETWORK_ERROR',
            `llama-server (${params.role}) exited (code=${String(exitState.code)}) before passing /health readiness check${detail.length > 0 ? `: ${detail}` : ''}`,
          )
        }
        let ready = false
        try {
          const res = await this.spec.fetchImpl(`${baseRoot}/health`, {
            method: 'GET',
            signal: AbortSignal.timeout(this.spec.healthProbeTimeoutMs),
          })
          ready = res.ok
        } catch (_notReadyYet) {
          // Continue polling until startupTimeoutMs.
        }
        params.signal?.throwIfAborted()
        if (ready) return handle
        await this.spec.sleepImpl(this.spec.healthPollIntervalMs)
      }
      throw new ModelGatewayError(
        'TIMEOUT',
        `Timed out waiting for local llama-server (${params.role}) readiness at ${baseRoot}/health`,
        { retryable: true },
      )
    } catch (error) {
      await terminateManagedServer(handle, this.spec.stopGracePeriodMs)
      throw error
    }
  }

  /**
   * Start the managed loopback `llama-server` runtime for Tier 1 embeddings (and optional
   * fast cross-encoder reranker when `tier1_balanced` reranker asset is verified on disk).
   * Refuses low-RAM (< 8 GiB) machines unless `allowLowRamOverride: true` is passed.
   *
   * @param options - optional tier, loopback port(s), low-RAM/disk overrides, context size, and cancellation signal.
   * @returns loopback embedding base URL (e.g. `http://127.0.0.1:<port>/v1`).
   */
  async startRuntime(options?: LocalRuntimeStartOptions): Promise<string> {
    const stops = this.stopCount
    while (this.pendingStart !== null) {
      await this.pendingStart.settled
      options?.signal?.throwIfAborted()
      if (stops !== this.stopCount) throw stoppedWhileStarting()
    }
    const controller = new AbortController()
    const signal = options?.signal === undefined ? controller.signal : AbortSignal.any([options.signal, controller.signal])
    const start = this.startServers({ ...options, signal })
    const finish = (): void => { this.pendingStart = null }
    this.pendingStart = { controller, settled: start.then(finish, finish) }
    return await start
  }

  private async startServers(options: LocalRuntimeStartOptions & { readonly signal: AbortSignal }): Promise<string> {
    const requestedTier = options.tier
    if (this.runtimeState === 'running' && this.embedServer !== null
      && (requestedTier === undefined || requestedTier === 'tier0_zero_download'
        || normalizeHardwareTier(requestedTier) === this.resolvedHardwareTier)) {
      const { binary, ctxSize, endpointUrl } = this.embedServer
      this.touchActivity()
      if (this.rerankServer === null) {
        this.rerankServer = await this.startReranker(this.resolvedHardwareTier, binary, ctxSize, options)
        this.restartCounts.reranker = 0
      }
      return endpointUrl
    }

    const rec = this.recommendTier()
    if (rec.lowRamProtected && options.allowLowRamOverride !== true) {
      throw new ModelGatewayError('MEMORY_BUDGET_EXCEEDED', rec.reason, {
        details: { hostTotalRamMb: rec.hostTotalRamMb, minRamMbForTier1: rec.minRamMbForTier1 },
      })
    }
    if (rec.lowDiskProtected && options.allowLowDiskOverride !== true) {
      throw new ModelGatewayError('MEMORY_BUDGET_EXCEEDED', rec.reason, {
        details: { hostFreeDiskMb: rec.hostFreeDiskMb, minFreeDiskMbForTier1Eco: rec.minFreeDiskMbForTier1Eco },
      })
    }

    let resolvedTier: HardwareTierId
    if (requestedTier !== undefined && requestedTier !== 'tier0_zero_download') {
      resolvedTier = normalizeHardwareTier(requestedTier)
    } else if (this.resolvedHardwareTier !== 'tier0_zero_download') {
      resolvedTier = this.resolvedHardwareTier
    } else {
      // Auto-select whichever installed tier matches disk (prefer balanced if installed, else eco).
      const balancedEmbed = this.resolvePrimaryEmbeddingAsset('tier1_balanced')
      const ecoEmbed = this.resolvePrimaryEmbeddingAsset('tier1_eco')
      if (balancedEmbed && (await verifyAssetOnDisk(join(this.storageDir, balancedEmbed.name), balancedEmbed, options.signal))) {
        resolvedTier = 'tier1_balanced'
      } else if (ecoEmbed && (await verifyAssetOnDisk(join(this.storageDir, ecoEmbed.name), ecoEmbed, options.signal))) {
        resolvedTier = 'tier1_eco'
      } else {
        resolvedTier = rec.recommendedHardwareTier === 'tier0_zero_download' ? 'tier1_eco' : rec.recommendedHardwareTier
      }
    }

    const primaryEmbed = this.resolvePrimaryEmbeddingAsset(resolvedTier)
    if (!primaryEmbed) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', `No primary Tier 1 embedding asset configured for '${resolvedTier}'`)
    }
    const ctxSize = options.ctxSize ?? this.spec.defaultCtxSize
    embeddingSpaceForAsset(primaryEmbed, primaryEmbed.queryInstruction ?? '', ctxSize)
    const embedModelPath = join(this.storageDir, primaryEmbed.name)
    if (!(await verifyAssetOnDisk(embedModelPath, primaryEmbed, options.signal))) {
      throw new ModelGatewayError(
        'CONFIGURATION_ERROR',
        `Tier 1 model asset ${primaryEmbed.name} is not installed or failed SHA-256 verification; run installTier() or installTier1() first.`,
      )
    }

    const runtimeInfo = await this.inspectRuntime()
    if (runtimeInfo.binaryPath === null) {
      throw new ModelGatewayError(
        'UNSUPPORTED_OPERATION',
        `No llama-server executable found for ${this.spec.target}; run provisionRuntime() or stay safely on Tier 0 lexical retrieval.`,
      )
    }

    const embedPort = options.port ?? (await allocateLoopbackPort())

    options.signal.throwIfAborted()
    if (resolvedTier !== this.resolvedHardwareTier) {
      this.tierGeneration += 1
      this.lastStartOptions = null
      await this.stopServers()
      options.signal.throwIfAborted()
    }
    this.runtimeState = 'starting'
    this.runtimeBinaryPath = runtimeInfo.binaryPath
    this.lastError = null
    this.lastStartOptions = {
      tier: requestedTier,
      allowLowRamOverride: options.allowLowRamOverride,
      allowLowDiskOverride: options.allowLowDiskOverride,
      ctxSize,
    }

    try {
      this.registerProcessCleanupHooks()
      const embedHandle = await this.spawnManagedServer({
        role: 'embedding',
        binary: runtimeInfo.binaryPath,
        asset: primaryEmbed,
        modelFilePath: embedModelPath,
        port: embedPort,
        ctxSize,
        signal: options.signal,
      })
      this.embedServer = embedHandle

      // Optionally start fast cross-encoder reranker if installed for tier1_balanced.
      // One that outlived a crash of the embedding server keeps serving.
      this.rerankServer ??= await this.startReranker(resolvedTier, runtimeInfo.binaryPath, ctxSize, options)

      options.signal.throwIfAborted()
      this.runtimeState = 'running'
      this.resolvedHardwareTier = resolvedTier
      this.activeTier = requestedTier ?? 'tier1_compact_local'
      this.restartCounts = { embedding: 0, reranker: 0 }
      this.touchActivity()
      return embedHandle.endpointUrl
    } catch (err) {
      await this.stopServers()
      if (options.signal.aborted) {
        this.lastStartOptions = null
        this.lastError = null
        throw err
      }
      this.runtimeState = 'error'
      this.lastError = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  private async hasRerankerFile(): Promise<boolean> {
    const asset = this.resolveRerankerAsset(this.resolvedHardwareTier)
    if (asset === undefined) return false
    try {
      return (await stat(join(this.storageDir, asset.name))).size === asset.bytes
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) return false
      throw error
    }
  }

  /** Start the reranker of `tier` when its model file is installed; `null` when the tier runs without one. */
  private async startReranker(
    tier: HardwareTierId,
    binary: string,
    ctxSize: number,
    options: { readonly rerankPort?: number | undefined; readonly signal: AbortSignal },
  ): Promise<ManagedServerHandle | null> {
    const asset = this.resolveRerankerAsset(tier)
    if (asset === undefined) return null
    const modelFilePath = join(this.storageDir, asset.name)
    if (!(await verifyAssetOnDisk(modelFilePath, asset, options.signal))) return null
    const port = options.rerankPort ?? (await allocateLoopbackPort())
    return await this.spawnManagedServer({ role: 'reranker', binary, asset, modelFilePath, port, ctxSize, signal: options.signal })
  }

  private async ensureServerWithRestartBackoff(role: 'embedding' | 'reranker'): Promise<ManagedServerHandle> {
    const existing = role === 'embedding' ? this.embedServer : this.rerankServer
    if (existing !== null && existing.proc.exitCode === null && !existing.proc.killed) {
      this.touchActivity()
      return existing
    }
    // Requests that find the same server missing share one restart and its attempts.
    let restart = this.restarting.get(role)
    if (restart === undefined) {
      restart = this.restartServer(role).finally(() => { this.restarting.delete(role) })
      this.restarting.set(role, restart)
    }
    return await restart
  }

  private async restartServer(role: 'embedding' | 'reranker'): Promise<ManagedServerHandle> {
    const restartOptions = this.lastStartOptions
    if (restartOptions === null) {
      throw new ModelGatewayError(
        'CONFIGURATION_ERROR',
        `Local llama-server (${role}) is not running; call startRuntime() first.`,
      )
    }

    const restartGeneration = this.tierGeneration
    const stops = this.stopCount
    const assertWanted = (): void => {
      if (restartGeneration === this.tierGeneration && stops === this.stopCount) return
      throw new ModelGatewayError('CONFIGURATION_ERROR', 'The local model runtime was stopped or changed while it was restarting')
    }

    const missingReranker = new ModelGatewayError('CONFIGURATION_ERROR', 'No verified local reranker is installed for the selected tier.')
    if (role === 'reranker' && !(await this.hasRerankerFile())) throw missingReranker

    while (this.restartCounts[role] < this.spec.maxRestartAttempts) {
      const delayMs = Math.min(
        this.spec.restartBackoffMaxMs,
        this.spec.restartBackoffBaseMs * 2 ** this.restartCounts[role],
      )
      this.restartCounts[role] += 1
      await this.spec.sleepImpl(delayMs)
      assertWanted()
      try {
        await this.startRuntime(restartOptions)
      } catch (err) {
        assertWanted()
        this.lastError = err instanceof Error ? err.message : String(err)
        continue
      }
      const restarted = role === 'embedding' ? this.embedServer : this.rerankServer
      if (restarted !== null) {
        this.restartCounts[role] = 0
        return restarted
      }
      if (role === 'reranker') throw missingReranker
    }

    // Embeddings keep working without a reranker.
    if (role === 'embedding') this.runtimeState = 'error'
    throw new ModelGatewayError(
      'NETWORK_ERROR',
      `Managed llama-server (${role}) exceeded maxRestartAttempts (${this.spec.maxRestartAttempts}): ${this.lastError ?? 'process exited'}`,
    )
  }

  /**
   * Compute verified L2-normalized embeddings through the managed loopback `llama-server`,
   * applying the pinned paired query/document instruction protocol (`queryInstruction` on
   * queries, raw text on documents) and refreshing the idle eviction timer.
   *
   * @param input - texts, query/document role, optional instruction override, expected dim, and deadline.
   * @returns verified {@link ManagedEmbedResult}.
   */
  async embed(input: {
    readonly texts: readonly string[]
    readonly role: 'query' | 'document'
    readonly instruction?: string | undefined
    readonly expectedDim?: number | undefined
    readonly deadlineMs?: number | undefined
  }): Promise<ManagedEmbedResult> {
    const handle = await this.ensureServerWithRestartBackoff('embedding')
    const instruction = input.instruction ?? handle.modelAsset.queryInstruction ?? ''
    const space = embeddingSpaceForAsset(handle.modelAsset, instruction, handle.ctxSize)
    const queryPrefix = input.role === 'query' ? instruction : ''
    const formattedTexts = queryPrefix.length > 0
      ? input.texts.map(text => `${queryPrefix}${text}`)
      : input.texts

    const expectedDim = input.expectedDim ?? handle.modelAsset.dimensions
    const res = await invokeLlamaCppEmbeddings({
      baseUrl: handle.endpointUrl,
      model: handle.modelAsset.name,
      texts: formattedTexts,
      expectedDim: expectedDim !== undefined && expectedDim > 0 ? expectedDim : undefined,
      normalize: true,
      deadlineMs: input.deadlineMs,
      transport: { fetchImpl: this.spec.fetchImpl },
    })
    this.touchActivity()
    return {
      space,
      vectors: res.vectors,
      rawNorms: res.rawNorms,
      dimensions: res.dimensions,
      modelId: handle.modelAsset.repoId,
      modelRevision: handle.modelAsset.revision,
      endpointUrl: handle.endpointUrl,
      latencyMs: res.latencyMs,
    }
  }

  /**
   * Score candidate passages using the managed loopback `llama-server` cross-encoder reranker
   * (`bge-reranker-v2-m3` GGUF) and refresh the idle eviction timer.
   *
   * @param input - query, candidate list, and optional deadline.
   * @returns deterministically sorted {@link ManagedRerankResult}.
   */
  async rerank(input: {
    readonly query: string
    readonly candidates: readonly RerankCandidateInput[]
    readonly deadlineMs?: number | undefined
  }): Promise<ManagedRerankResult> {
    const handle = await this.ensureServerWithRestartBackoff('reranker')
    const res = await invokeLlamaCppRerank({
      baseUrl: handle.endpointUrl,
      model: handle.modelAsset.name,
      query: input.query,
      candidates: input.candidates,
      deadlineMs: input.deadlineMs,
      transport: { fetchImpl: this.spec.fetchImpl },
    })
    this.touchActivity()
    return {
      items: res.items,
      modelId: handle.modelAsset.repoId,
      modelRevision: handle.modelAsset.revision,
      endpointUrl: handle.endpointUrl,
      latencyMs: res.latencyMs,
    }
  }

  /**
   * Expose this manager as a structural {@link ManagedLocalRetrievalPort} consumable by
   * `memory-pipeline` (`OrsusCtxLlmAdapter`) or `ModelGateway`.
   *
   * @returns {@link ManagedLocalRetrievalPort}.
   */
  createLocalRetrievalPort(): ManagedLocalRetrievalPort {
    return {
      currentEmbeddingSpace: () => this.runtimeState === 'running' && this.embedServer !== null
        ? embeddingSpaceForAsset(
          this.embedServer.modelAsset, this.embedServer.modelAsset.queryInstruction ?? '', this.embedServer.ctxSize,
        )
        : undefined,
      isEmbeddingReady: () => this.runtimeState === 'running' && this.embedServer !== null,
      isRerankerReady: () => this.runtimeState === 'running' && this.rerankServer !== null,
      refresh: async () => {
        const server = this.embedServer
        if (this.runtimeState !== 'running' || server === null) return false
        return await this.probeHealthEndpoint(server.endpointUrl) && this.embedServer === server
      },
      embed: async (input) => {
        const res = await this.embed({
          texts: input.texts,
          role: input.role,
          deadlineMs: input.deadline_ms,
        })
        if (input.embedding_space_id !== res.space.id) {
          throw new ModelGatewayError('EMBEDDING_SPACE_MISMATCH', 'The active managed embedding space changed during memory retrieval')
        }
        return {
          vectors: res.vectors,
          embedding_space_id: res.space.id,
          model_id: res.space.modelId,
          model_revision: res.space.modelRevision,
          tokens_used: 0,
          latency_ms: res.latencyMs,
          cache_hit: false,
        }
      },
      rerank: async (input) => {
        const res = await this.rerank({
          query: input.query,
          candidates: input.candidates,
          deadlineMs: input.deadline_ms,
        })
        return {
          scores: rerankPortScores(res.items),
          score_type: 'raw_logit_difference',
          model_id: res.modelId,
          model_revision: res.modelRevision,
          tokens_used: 0,
          latency_ms: res.latencyMs,
          cache_hit: false,
        }
      },
    }
  }

  /**
   * Stop all managed local `llama-server` child processes (process-group kill on POSIX,
   * tree kill on Windows) and release idle timers and exit/signal hooks.
   *
   * @returns void.
   */
  async stopRuntime(): Promise<void> {
    this.stopCount += 1
    const pending = this.pendingStart
    pending?.controller.abort(stoppedWhileStarting())
    await pending?.settled
    await this.stopServers()
  }

  private async stopServers(): Promise<void> {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.unregisterProcessCleanupHooks()

    const handles: ManagedServerHandle[] = []
    if (this.embedServer !== null) {
      handles.push(this.embedServer)
      this.embedServer = null
    }
    if (this.rerankServer !== null) {
      handles.push(this.rerankServer)
      this.rerankServer = null
    }
    this.runtimeState = 'stopped'

    await Promise.all(
      handles.map(handle => terminateManagedServer(handle, this.spec.stopGracePeriodMs)),
    )
  }

  /**
   * Stop any active local runtime and remove downloaded Tier 1 GGUF files and partial caches
   * (and provisioned runtime binaries when `removeRuntime: true`).
   * Reverts active tier cleanly back to Tier 0 zero-download mode.
   *
   * @param options - pass `{ removeRuntime: true }` to also delete the provisioned `llama-server` directory.
   * @returns list of removed file/directory paths.
   */
  async uninstallTier1(options?: { readonly removeRuntime?: boolean | undefined }): Promise<readonly string[]> {
    await this.setActiveTier('tier0_zero_download', { triggerReindex: false })
    this.cancelBackgroundReindex()
    this.verifiedAssetIds.clear()
    const removed: string[] = []
    for (const asset of this.assets) {
      const dest = join(this.storageDir, asset.name)
      const part = `${dest}.part`
      for (const target of [dest, part]) {
        try {
          await stat(target)
          await rm(target, { force: true })
          removed.push(target)
        } catch (err) {
          if (!isErrnoCode(err, 'ENOENT')) throw err
        }
      }
    }
    if (options?.removeRuntime === true) {
      await this.removeRuntimeDir(removed)
    }
    return removed
  }

  private buildTierCatalog(
    assets: readonly LocalAssetStatus[],
    rec: TierRecommendation,
  ): readonly TierCatalogEntryStatus[] {
    const ecoAssets = assets.filter(a => a.tier === 'tier1_eco')
    const balancedAssets = assets.filter(a => a.tier === 'tier1_balanced')
    return [
      {
        tier: 'tier0_zero_download',
        assetIds: [],
        totalDiskBytes: 0,
        estimatedRamMb: 0,
        installed: true,
        recommended: rec.recommendedHardwareTier === 'tier0_zero_download',
      },
      {
        tier: 'tier1_eco',
        assetIds: ecoAssets.map(a => a.id),
        totalDiskBytes: ecoAssets.reduce((sum, a) => sum + a.bytes, 0),
        estimatedRamMb: ecoAssets.reduce((sum, a) => sum + a.estimatedRamMb, 0),
        installed: ecoAssets.length > 0 && ecoAssets.every(a => a.installed),
        recommended: rec.recommendedHardwareTier === 'tier1_eco',
      },
      {
        tier: 'tier1_balanced',
        assetIds: balancedAssets.map(a => a.id),
        totalDiskBytes: balancedAssets.reduce((sum, a) => sum + a.bytes, 0),
        estimatedRamMb: balancedAssets.reduce((sum, a) => sum + a.estimatedRamMb, 0),
        installed: balancedAssets.length > 0 && balancedAssets.filter(a => !a.optional).every(a => a.installed),
        recommended: rec.recommendedHardwareTier === 'tier1_balanced',
      },
    ]
  }

  private buildPackDescriptors(
    assets: readonly LocalAssetStatus[],
    runtime: LocalRuntimeProvisionStatus,
    rec: TierRecommendation,
  ): readonly LocalModelPackDescriptor[] {
    const assetSpecById = new Map(this.assets.map(spec => [spec.id, spec]))
    const toPackAssets = (tier: 'tier1_eco' | 'tier1_balanced'): readonly LocalModelPackAssetDescriptor[] =>
      assets
        .filter(a => a.tier === tier)
        .map((a) => {
          const spec = assetSpecById.get(a.id)
          return {
            id: a.id,
            role: a.role,
            name: a.name,
            repoId: a.repoId,
            revision: a.revision,
            sha256: spec?.sha256 ?? '',
            bytes: a.bytes,
            estimatedRamMb: a.estimatedRamMb,
            optional: a.optional,
            installed: a.installed,
            verified: a.installed && this.verifiedAssetIds.has(a.id),
            partialBytes: a.partialBytes,
            filePath: a.filePath,
          }
        })

    const ecoPackAssets = toPackAssets('tier1_eco')
    const balancedPackAssets = toPackAssets('tier1_balanced')
    const ecoRequiredInstalled = ecoPackAssets.length > 0 && ecoPackAssets.filter(a => !a.optional).every(a => a.installed)
    const balancedRequiredInstalled = balancedPackAssets.length > 0 && balancedPackAssets.filter(a => !a.optional).every(a => a.installed)

    return [
      {
        qualityTier: 'off',
        hardwareTier: 'tier0_zero_download',
        embeddingAsset: null,
        rerankerAsset: null,
        assets: [],
        embeddingSpaceId: null,
        totalDiskBytes: 0,
        installedDiskBytes: 0,
        estimatedRamMb: 0,
        installed: true,
        verified: true,
        offlineReady: true,
        recommended: rec.recommendedHardwareTier === 'tier0_zero_download',
        active: this.resolvedHardwareTier === 'tier0_zero_download',
      },
      {
        qualityTier: 'eco',
        hardwareTier: 'tier1_eco',
        embeddingAsset: ecoPackAssets.find(a => a.role === 'embedding') ?? null,
        rerankerAsset: ecoPackAssets.find(a => a.role === 'reranker') ?? null,
        assets: ecoPackAssets,
        embeddingSpaceId: this.getEmbeddingSpaceForTier('tier1_eco')?.id ?? null,
        totalDiskBytes: ecoPackAssets.reduce((sum, a) => sum + a.bytes, 0),
        installedDiskBytes: ecoPackAssets.reduce((sum, a) => sum + (a.installed ? a.bytes : a.partialBytes), 0),
        estimatedRamMb: ecoPackAssets.reduce((sum, a) => sum + a.estimatedRamMb, 0),
        installed: ecoRequiredInstalled,
        verified: ecoRequiredInstalled && ecoPackAssets.filter(a => !a.optional).every(a => a.verified),
        offlineReady: ecoRequiredInstalled && runtime.installed,
        recommended: rec.recommendedHardwareTier === 'tier1_eco',
        active: this.resolvedHardwareTier === 'tier1_eco',
      },
      {
        qualityTier: 'balanced',
        hardwareTier: 'tier1_balanced',
        embeddingAsset: balancedPackAssets.find(a => a.role === 'embedding') ?? null,
        rerankerAsset: balancedPackAssets.find(a => a.role === 'reranker') ?? null,
        assets: balancedPackAssets,
        embeddingSpaceId: this.getEmbeddingSpaceForTier('tier1_balanced')?.id ?? null,
        totalDiskBytes: balancedPackAssets.reduce((sum, a) => sum + a.bytes, 0),
        installedDiskBytes: balancedPackAssets.reduce((sum, a) => sum + (a.installed ? a.bytes : a.partialBytes), 0),
        estimatedRamMb: balancedPackAssets.reduce((sum, a) => sum + a.estimatedRamMb, 0),
        installed: balancedRequiredInstalled,
        verified: balancedRequiredInstalled && balancedPackAssets.filter(a => !a.optional).every(a => a.verified),
        offlineReady: balancedRequiredInstalled && runtime.installed,
        recommended: rec.recommendedHardwareTier === 'tier1_balanced',
        active: this.resolvedHardwareTier === 'tier1_balanced',
      },
    ]
  }

  /**
   * Read ongoing work without inspecting files or probing local endpoints.
   * @returns Current runtime, transfer and indexing activity.
   */
  getActivity(): Pick<LocalModelManagerStatus,
    'downloadState' | 'downloadProgress' | 'runtimeState' | 'runtimeEndpointUrl' | 'rerankerEndpointUrl' | 'lastError' | 'reindex'> {
    return {
      downloadState: this.downloadState,
      downloadProgress: this.downloadProgress,
      runtimeState: this.runtimeState,
      runtimeEndpointUrl: this.embedServer?.endpointUrl ?? null,
      rerankerEndpointUrl: this.rerankServer?.endpointUrl ?? null,
      lastError: this.lastError,
      reindex: this.reindexStatus,
    }
  }

  /**
   * Collect complete JSON-serializable status for Orsus Settings UI and diagnostics.
   * @returns {@link LocalModelManagerStatus}.
   */
  async getStatus(): Promise<LocalModelManagerStatus> {
    const [assets, runtime] = await Promise.all([this.inspectAssets(), this.inspectRuntime()])
    const recommendation = this.recommendTier()
    const installedDiskBytes = assets.reduce((acc, a) => acc + (a.installed ? a.bytes : a.partialBytes), 0)
    return {
      activeTier: this.activeTier,
      resolvedHardwareTier: this.resolvedHardwareTier,
      recommendation,
      runtime,
      tiers: this.buildTierCatalog(assets, recommendation),
      storageDir: this.storageDir,
      assets,
      installedDiskBytes,
      ...this.getActivity(),
      runtimeBinaryPath: this.runtimeBinaryPath ?? runtime.binaryPath,
      restartCount: this.restartCounts.embedding + this.restartCounts.reranker,
      idleEvictMs: this.idleEvictMs,
      lastActivityAt: this.lastActivityAt,
      packs: this.buildPackDescriptors(assets, runtime, recommendation),
    }
  }

  private async probeHealthEndpoint(endpointUrl: string | null): Promise<boolean> {
    if (endpointUrl === null) return false
    const root = endpointUrl.replace(/\/v1$/u, '')
    try {
      const res = await this.spec.fetchImpl(`${root}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.spec.healthProbeTimeoutMs),
      })
      return res.ok
    } catch (_probeErr) {
      return false
    }
  }

  /**
   * Run a non-destructive local health probe for Memory Settings UI (`doctor` badge + remediation hint).
   * @param inventory - current status from the same inspection, if already read.
   * @returns {@link LocalManagerDoctorResult}.
   */
  async runLocalDoctor(inventory?: LocalModelManagerStatus): Promise<LocalManagerDoctorResult> {
    const status = inventory ?? await this.getStatus()
    const installedIds = status.assets.filter(a => a.installed).map(a => a.id)

    if (status.activeTier === 'tier0_zero_download') {
      const remediationAction: LocalDoctorRemediationAction = !status.recommendation.platformSupported
        ? 'stay_tier0_unsupported_platform'
        : status.recommendation.lowRamProtected
          ? 'stay_tier0_low_ram'
          : status.recommendation.lowDiskProtected
            ? 'stay_tier0_low_disk'
            : 'none'
      return {
        healthy: true,
        activeTier: status.activeTier,
        resolvedHardwareTier: status.resolvedHardwareTier,
        runtimeSource: status.runtime.source,
        platformSupported: status.recommendation.platformSupported,
        lowRamProtected: status.recommendation.lowRamProtected,
        lowDiskProtected: status.recommendation.lowDiskProtected,
        runtimeState: status.runtimeState,
        endpointUrl: null,
        rerankerEndpointUrl: null,
        embedderHealthy: false,
        rerankerHealthy: false,
        binaryFound: status.runtime.installed,
        installedAssetIds: installedIds,
        remediationAction,
        summary: 'Tier 0 zero-download lexical/BM25+subword retrieval active (0 MiB model RAM, works offline).',
      }
    }

    const [embedderHealthy, rerankerHealthy] = await Promise.all([
      status.runtimeState === 'running' && this.probeHealthEndpoint(status.runtimeEndpointUrl),
      this.probeHealthEndpoint(status.rerankerEndpointUrl),
    ])

    const healthy = embedderHealthy && installedIds.length > 0
    let remediationAction: LocalDoctorRemediationAction = 'none'
    if (!healthy) {
      if (!status.recommendation.platformSupported) {
        remediationAction = 'stay_tier0_unsupported_platform'
      } else if (status.recommendation.lowRamProtected) {
        remediationAction = 'stay_tier0_low_ram'
      } else if (status.recommendation.lowDiskProtected) {
        remediationAction = 'stay_tier0_low_disk'
      } else if (!status.runtime.installed) {
        remediationAction = 'provision_runtime'
      } else if (installedIds.length === 0) {
        remediationAction =
          status.recommendation.recommendedHardwareTier === 'tier1_balanced'
            ? 'install_tier1_balanced'
            : 'install_tier1_eco'
      } else if (status.runtimeState === 'error') {
        remediationAction = 'restart_runtime'
      } else {
        remediationAction = 'start_runtime'
      }
    }

    return {
      healthy,
      activeTier: status.activeTier,
      resolvedHardwareTier: status.resolvedHardwareTier,
      runtimeSource: status.runtime.source,
      platformSupported: status.recommendation.platformSupported,
      lowRamProtected: status.recommendation.lowRamProtected,
      lowDiskProtected: status.recommendation.lowDiskProtected,
      runtimeState: status.runtimeState,
      endpointUrl: status.runtimeEndpointUrl,
      rerankerEndpointUrl: status.rerankerEndpointUrl,
      embedderHealthy,
      rerankerHealthy,
      binaryFound: status.runtime.installed,
      installedAssetIds: installedIds,
      remediationAction,
      summary: healthy
        ? `Tier 1 (${status.resolvedHardwareTier}) local runtime healthy at ${status.runtimeEndpointUrl ?? ''}${rerankerHealthy ? ` + reranker ${status.rerankerEndpointUrl}` : ''}`
        : `Tier 1 (${status.resolvedHardwareTier}) local runtime not active (state=${status.runtimeState}, installed=${installedIds.length}, binary=${String(status.runtime.installed)}, action=${remediationAction})`,
    }
  }

  /**
   * Cancel any active download, stop all managed child processes, and release process hooks
   * for Cordis `ctx.effect` teardown.
   * @returns void.
   */
  async dispose(): Promise<void> {
    this.cancelDownload()
    this.cancelBackgroundReindex()
    await this.setActiveTier('tier0_zero_download', { triggerReindex: false })
  }
}
