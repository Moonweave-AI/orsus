/**
 * Data-driven manifest loader and strict schema parser for pinned `llama.cpp`
 * runtime binaries (6 OS x Arch targets) and compact local GGUF model assets.
 *
 * All URLs, sizes, SHA-256 digests, and hardware tier thresholds live in
 * `runtime-manifest.json` rather than scattered inline code constants.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/runtime-manifest
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ModelGatewayError, type PlatformArchTarget } from './types.ts'

/** Hardware-adaptive local retrieval tier identifier (Phase 3 release spec). */
export type HardwareTierId = 'tier0_zero_download' | 'tier1_eco' | 'tier1_balanced'

/** Supported archive packaging format for official `llama.cpp` release bundles. */
export type RuntimeArchiveFormat = 'tar.gz' | 'zip'

/** Supported prebuilt `llama.cpp` release artifact descriptor for one target platform. */
export interface SupportedRuntimeTargetSpec {
  readonly supported: true
  readonly archiveName: string
  readonly archiveFormat: RuntimeArchiveFormat
  readonly url: string
  readonly bytes: number
  readonly sha256: string
  readonly binaryName: string
}

/** Explicit unsupported-platform entry that degrades cleanly to Tier 0 without faking. */
export interface UnsupportedRuntimeTargetSpec {
  readonly supported: false
  readonly unsupportedReason: string
}

/** Per-target runtime specification in {@link LocalRuntimeManifest}. */
export type RuntimeTargetSpec = SupportedRuntimeTargetSpec | UnsupportedRuntimeTargetSpec

/** Pinned release-level `llama.cpp` binary distribution metadata. */
export interface LlamaCppReleaseSpec {
  readonly repository: string
  readonly tag: string
  readonly publishedAt: string
  readonly targets: Readonly<Record<PlatformArchTarget, RuntimeTargetSpec>>
}

/** Release-pinned compact GGUF asset metadata for Tier 1-Eco or Tier 1-Balanced retrieval. */
export interface LocalModelAssetSpec {
  readonly id: string
  readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
  readonly role: 'embedding' | 'reranker'
  readonly name: string
  readonly repoId: string
  readonly revision: string
  readonly urlPath: string
  readonly sha256: string
  readonly bytes: number
  readonly estimatedRamMb: number
  readonly dimensions?: number | undefined
  readonly pooling?: 'last' | 'rank' | 'mean' | 'cls' | undefined
  readonly queryInstruction?: string | null | undefined
  readonly optional: boolean
}

/** Validated hardware, disk, timeout, and restart-backoff default thresholds loaded from manifest. */
export interface RuntimeManifestDefaults {
  /** Minimum total host RAM (MiB) required before Tier 1-Eco auto-enables (Plan Phase 3: 8 GiB). */
  readonly minRamMbForTier1Eco: number
  /** Minimum total host RAM (MiB) required before Tier 1-Balanced auto-enables (Plan Phase 3: ~16 GiB). */
  readonly minRamMbForTier1Balanced: number
  /** Minimum free disk (MiB) required for Tier 1-Eco (~395 MiB GGUF + runtime + headroom). */
  readonly minFreeDiskMbForTier1Eco: number
  /** Minimum free disk (MiB) required for Tier 1-Balanced (~1.05 GiB GGUFs + runtime + headroom). */
  readonly minFreeDiskMbForTier1Balanced: number
  /** Automatic idle shutdown delay in minutes after last local inference activity. */
  readonly idleEvictMinutes: number
  /** Mirror HEAD probe timeout in milliseconds. */
  readonly probeTimeoutMs: number
  /** Managed `llama-server` startup readiness deadline in milliseconds. */
  readonly startupTimeoutMs: number
  /** Individual `/health` poll request timeout in milliseconds. */
  readonly healthProbeTimeoutMs: number
  /** Delay between `/health` polls during runtime startup in milliseconds. */
  readonly healthPollIntervalMs: number
  /** Grace window between `SIGTERM` and `SIGKILL` during runtime teardown in milliseconds. */
  readonly stopGracePeriodMs: number
  /** Initial backoff delay in milliseconds before restarting a crashed runtime. */
  readonly restartBackoffBaseMs: number
  /** Maximum backoff delay cap in milliseconds between runtime restarts. */
  readonly restartBackoffMaxMs: number
  /** Maximum consecutive automatic crash restarts before reporting runtime error. */
  readonly maxRestartAttempts: number
  /** Maximum bounded HTTP Range resume attempts per download origin on mid-stream drops. */
  readonly maxDownloadResumeAttempts: number
  /** Default context window passed to `llama-server --ctx-size` (Spec Ch.9). */
  readonly defaultCtxSize: number
}

/** Complete validated runtime + compact GGUF model manifest loaded from `runtime-manifest.json`. */
export interface LocalRuntimeManifest {
  readonly schemaVersion: 1
  readonly llamaCppRelease: LlamaCppReleaseSpec
  readonly defaultModelOrigins: readonly string[]
  readonly modelAssets: readonly LocalModelAssetSpec[]
  readonly defaults: RuntimeManifestDefaults
}

const ALL_PLATFORM_TARGETS: readonly PlatformArchTarget[] = [
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64',
  'win32-x64',
  'win32-arm64',
] as const

const SHA256_HEX_RE = /^[a-f0-9]{64}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRequiredString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const val = obj[key]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a non-empty string`)
  }
  return val
}

function readOptionalNullableString(obj: Record<string, unknown>, key: string, ctx: string): string | null | undefined {
  const val = obj[key]
  if (val === undefined || val === null) return val
  if (typeof val !== 'string') {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a string or null`)
  }
  return val
}

function readNonNegativeInt(obj: Record<string, unknown>, key: string, ctx: string): number {
  const val = obj[key]
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a non-negative integer`)
  }
  return val
}

function readPositiveInt(obj: Record<string, unknown>, key: string, ctx: string): number {
  const val = obj[key]
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a positive integer`)
  }
  return val
}

function readBoolean(obj: Record<string, unknown>, key: string, ctx: string): boolean {
  const val = obj[key]
  if (typeof val !== 'boolean') {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a boolean`)
  }
  return val
}

function readSha256(obj: Record<string, unknown>, key: string, ctx: string): string {
  const val = readRequiredString(obj, key, ctx)
  if (!SHA256_HEX_RE.test(val)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.${key} must be a 64-char lowercase hex SHA-256`)
  }
  return val
}

function parseRuntimeTargetSpec(raw: unknown, target: PlatformArchTarget): RuntimeTargetSpec {
  const ctx = `llamaCppRelease.targets.${target}`
  if (!isRecord(raw)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx} must be an object`)
  }
  const supported = readBoolean(raw, 'supported', ctx)
  if (!supported) {
    return {
      supported: false,
      unsupportedReason: readRequiredString(raw, 'unsupportedReason', ctx),
    }
  }
  const format = readRequiredString(raw, 'archiveFormat', ctx)
  if (format !== 'tar.gz' && format !== 'zip') {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.archiveFormat must be 'tar.gz' or 'zip'`)
  }
  return {
    supported: true,
    archiveName: readRequiredString(raw, 'archiveName', ctx),
    archiveFormat: format,
    url: readRequiredString(raw, 'url', ctx),
    bytes: readPositiveInt(raw, 'bytes', ctx),
    sha256: readSha256(raw, 'sha256', ctx),
    binaryName: readRequiredString(raw, 'binaryName', ctx),
  }
}

function parseModelAssetSpec(raw: unknown, index: number): LocalModelAssetSpec {
  const ctx = `modelAssets[${index}]`
  if (!isRecord(raw)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx} must be an object`)
  }
  const role = readRequiredString(raw, 'role', ctx)
  if (role !== 'embedding' && role !== 'reranker') {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.role must be 'embedding' or 'reranker'`)
  }
  const rawTier = raw.tier
  let tier: 'tier1_eco' | 'tier1_balanced' | undefined
  if (rawTier !== undefined) {
    if (rawTier !== 'tier1_eco' && rawTier !== 'tier1_balanced') {
      throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.tier must be 'tier1_eco' or 'tier1_balanced'`)
    }
    tier = rawTier
  }
  const rawPooling = raw.pooling
  let pooling: 'last' | 'rank' | 'mean' | 'cls' | undefined
  if (rawPooling !== undefined) {
    if (rawPooling !== 'last' && rawPooling !== 'rank' && rawPooling !== 'mean' && rawPooling !== 'cls') {
      throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx}.pooling is invalid`)
    }
    pooling = rawPooling
  }
  const dimensions = raw.dimensions === undefined ? undefined : readNonNegativeInt(raw, 'dimensions', ctx)
  return {
    id: readRequiredString(raw, 'id', ctx),
    tier,
    role,
    name: readRequiredString(raw, 'name', ctx),
    repoId: readRequiredString(raw, 'repoId', ctx),
    revision: readRequiredString(raw, 'revision', ctx),
    urlPath: readRequiredString(raw, 'urlPath', ctx),
    sha256: readSha256(raw, 'sha256', ctx),
    bytes: readPositiveInt(raw, 'bytes', ctx),
    estimatedRamMb: readPositiveInt(raw, 'estimatedRamMb', ctx),
    dimensions,
    pooling,
    queryInstruction: readOptionalNullableString(raw, 'queryInstruction', ctx),
    optional: readBoolean(raw, 'optional', ctx),
  }
}

function parseManifestDefaults(raw: unknown): RuntimeManifestDefaults {
  const ctx = 'defaults'
  if (!isRecord(raw)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field ${ctx} must be an object`)
  }
  return {
    minRamMbForTier1Eco: readPositiveInt(raw, 'minRamMbForTier1Eco', ctx),
    minRamMbForTier1Balanced: readPositiveInt(raw, 'minRamMbForTier1Balanced', ctx),
    minFreeDiskMbForTier1Eco: readPositiveInt(raw, 'minFreeDiskMbForTier1Eco', ctx),
    minFreeDiskMbForTier1Balanced: readPositiveInt(raw, 'minFreeDiskMbForTier1Balanced', ctx),
    idleEvictMinutes: readPositiveInt(raw, 'idleEvictMinutes', ctx),
    probeTimeoutMs: readPositiveInt(raw, 'probeTimeoutMs', ctx),
    startupTimeoutMs: readPositiveInt(raw, 'startupTimeoutMs', ctx),
    healthProbeTimeoutMs: readPositiveInt(raw, 'healthProbeTimeoutMs', ctx),
    healthPollIntervalMs: readPositiveInt(raw, 'healthPollIntervalMs', ctx),
    stopGracePeriodMs: readPositiveInt(raw, 'stopGracePeriodMs', ctx),
    restartBackoffBaseMs: readPositiveInt(raw, 'restartBackoffBaseMs', ctx),
    restartBackoffMaxMs: readPositiveInt(raw, 'restartBackoffMaxMs', ctx),
    maxRestartAttempts: readNonNegativeInt(raw, 'maxRestartAttempts', ctx),
    maxDownloadResumeAttempts: readPositiveInt(raw, 'maxDownloadResumeAttempts', ctx),
    defaultCtxSize: readPositiveInt(raw, 'defaultCtxSize', ctx),
  }
}

/**
 * Validate and parse an untrusted JSON object into a typed {@link LocalRuntimeManifest}.
 * Rejects missing targets, invalid SHA-256 digests, or non-positive sizes loudly.
 *
 * @param raw - parsed JSON value from `runtime-manifest.json` or an override file.
 * @returns validated {@link LocalRuntimeManifest}.
 */
export function parseRuntimeManifest(raw: unknown): LocalRuntimeManifest {
  if (!isRecord(raw)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Runtime manifest root must be a JSON object')
  }
  if (raw.schemaVersion !== 1) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Unsupported runtime manifest schemaVersion: ${String(raw.schemaVersion)}`)
  }
  if (!isRecord(raw.llamaCppRelease)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Manifest field llamaCppRelease must be an object')
  }
  const releaseObj = raw.llamaCppRelease
  if (!isRecord(releaseObj.targets)) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Manifest field llamaCppRelease.targets must be an object')
  }
  const targetsObj = releaseObj.targets

  const parsedTargets: Record<PlatformArchTarget, RuntimeTargetSpec> = {
    'darwin-arm64': parseRuntimeTargetSpec(targetsObj['darwin-arm64'], 'darwin-arm64'),
    'darwin-x64': parseRuntimeTargetSpec(targetsObj['darwin-x64'], 'darwin-x64'),
    'linux-x64': parseRuntimeTargetSpec(targetsObj['linux-x64'], 'linux-x64'),
    'linux-arm64': parseRuntimeTargetSpec(targetsObj['linux-arm64'], 'linux-arm64'),
    'win32-x64': parseRuntimeTargetSpec(targetsObj['win32-x64'], 'win32-x64'),
    'win32-arm64': parseRuntimeTargetSpec(targetsObj['win32-arm64'], 'win32-arm64'),
  }

  for (const target of ALL_PLATFORM_TARGETS) {
    if (!(target in targetsObj)) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', `Runtime manifest is missing target '${target}'`)
    }
  }

  if (!Array.isArray(raw.defaultModelOrigins) || raw.defaultModelOrigins.length === 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Manifest field defaultModelOrigins must be a non-empty array')
  }
  const rawOrigins: readonly unknown[] = raw.defaultModelOrigins
  const defaultModelOrigins: string[] = []
  for (let i = 0; i < rawOrigins.length; i += 1) {
    const entry = rawOrigins[i]
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new ModelGatewayError('CONFIGURATION_ERROR', `Manifest field defaultModelOrigins[${i}] must be a non-empty string`)
    }
    defaultModelOrigins.push(entry)
  }

  if (!Array.isArray(raw.modelAssets) || raw.modelAssets.length === 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'Manifest field modelAssets must be a non-empty array')
  }
  const modelAssets = raw.modelAssets.map((entry, idx) => parseModelAssetSpec(entry, idx))

  return {
    schemaVersion: 1,
    llamaCppRelease: {
      repository: readRequiredString(releaseObj, 'repository', 'llamaCppRelease'),
      tag: readRequiredString(releaseObj, 'tag', 'llamaCppRelease'),
      publishedAt: readRequiredString(releaseObj, 'publishedAt', 'llamaCppRelease'),
      targets: parsedTargets,
    },
    defaultModelOrigins,
    modelAssets,
    defaults: parseManifestDefaults(raw.defaults),
  }
}

function resolveDefaultManifestPath(): string {
  const candidates = [
    new URL('../runtime-manifest.json', import.meta.url),
    new URL('../../runtime-manifest.json', import.meta.url),
  ]
  for (const candidate of candidates) {
    const filePath = fileURLToPath(candidate)
    if (existsSync(filePath)) return filePath
  }
  throw new ModelGatewayError(
    'CONFIGURATION_ERROR',
    `Unable to locate runtime-manifest.json relative to ${import.meta.url}`,
  )
}

let cachedDefaultManifest: LocalRuntimeManifest | null = null

/**
 * Load and validate the pinned Orsus local runtime + GGUF model manifest from disk.
 * When `manifestPath` is omitted, reads the package-shipped `runtime-manifest.json`.
 *
 * @param manifestPath - optional absolute path to a custom runtime manifest JSON file.
 * @returns validated {@link LocalRuntimeManifest}.
 */
export function loadRuntimeManifest(manifestPath?: string): LocalRuntimeManifest {
  if (manifestPath === undefined && cachedDefaultManifest !== null) {
    return cachedDefaultManifest
  }
  const resolvedPath = manifestPath ?? resolveDefaultManifestPath()
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(resolvedPath, 'utf8'))
  } catch (err) {
    throw new ModelGatewayError(
      'CONFIGURATION_ERROR',
      `Failed to read runtime manifest at ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    )
  }
  const manifest = parseRuntimeManifest(parsedJson)
  if (manifestPath === undefined) {
    cachedDefaultManifest = manifest
  }
  return manifest
}
