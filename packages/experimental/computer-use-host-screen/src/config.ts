/**
 * Validated Schemastery configuration schema and explicit `resolveConfig()` for
 * `@moonweaveai/orsus-experimental-computer-use-host-screen`. Every priority, tag,
 * encoding format, quality, cache bound, restart limit, and timeout is declared here
 * with no hardcoded runtime tunables.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/config
 */

import { isAbsolute } from 'node:path'
import z from '@moonweaveai/schemastery'
import { HOST_SCREEN_IMAGE_FORMATS, type HostScreenImageFormat } from './types.ts'

/** Policy deciding how routine person input interacts with active background full-screen CUA. */
export const HOST_SCREEN_PERSON_INPUT_POLICIES = ['takeover-on-input', 'coexist'] as const

/**
 * Configured person-input policy (`'takeover-on-input'` pauses on movement/keys;
 * `'coexist'` lets person and agent work side by side during background dispatches).
 */
export type HostScreenPersonInputPolicy = (typeof HOST_SCREEN_PERSON_INPUT_POLICIES)[number]

/** Validated deployment configuration for `computer-use-host-screen`. */
export interface Config {
  /** Provider priority within `scope: 'host'` in `ctx.computerUse` (higher wins; default `10`). */
  readonly priority: number
  /** 64-bit hex tag stamped onto synthetic Tier-3 HID events and ignored by the person monitor. */
  readonly syntheticEventTag: string
  /** Person-input handling during full-screen work (`'takeover-on-input'` or `'coexist'`). */
  readonly personInputPolicy: HostScreenPersonInputPolicy
  /** Preserve the person's foreground window and restore their physical cursor if a Tier-3 fallback moves it. */
  readonly preserveUserFocus: boolean
  /** Encoded image format used for display frames and zoom crops (`'webp' | 'jpeg' | 'png'`). */
  readonly captureFormat: HostScreenImageFormat
  /** Lossy image quality (`1`..`100`) for WebP and JPEG encoding. */
  readonly captureQuality: number
  /** Maximum full-resolution display frames cached in memory for zero-recapture zoom crops. */
  readonly maxCachedFrames: number
  /** Maximum automatic restarts after helper crashes before stopping active screen sessions. */
  readonly helperRestartLimit: number
  /** Optional explicit list of Orsus Electron tree PIDs to exclude from display captures. */
  readonly orsusProcessPids?: number[]
  /** Per-request helper timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Graceful shutdown and cancellation acknowledgement budget in milliseconds. */
  readonly graceMs: number
  /** Optional absolute override path to the native helper executable. */
  readonly helperPath?: string
  /** Polling cadence in milliseconds for draining non-synthetic person events from the native tap. */
  readonly monitorPollIntervalMs: number
  /** Display change polling cadence on Windows and during an active macOS session without input permission. */
  readonly displayPollIntervalMs: number
  /** Maximum time in milliseconds to connect to or launch the shared native helper. */
  readonly connectTimeoutMs: number
  /** Maximum time in milliseconds for a single full-display screenshot request. */
  readonly screenshotTimeoutMs: number
  /** Per-call macOS Accessibility messaging timeout in milliseconds. */
  readonly axTimeoutMs: number
  /** Maximum time in milliseconds allowed for source native helper compilation. */
  readonly buildTimeoutMs: number
  /** Default drag duration in milliseconds for display-scoped drags. */
  readonly dragDurationMs: number
  /** Default drag interpolation steps for display-scoped drags. */
  readonly dragSteps: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  readonly maxRequestBytes: number
  /** Maximum bytes admitted for one helper response frame. */
  readonly maxResponseBytes: number
  /** Delay in milliseconds between Unicode keyboard chunks during `typeText`. */
  readonly textEventIntervalMs: number
  /** Maximum UTF-16 code units sent in one cancellable `typeText` chunk on Windows before yielding/pacing. */
  readonly textChunkSize: number
  /** Pointer displacement deadzone in pixels below which Windows activity polling ignores tiny sensor noise. */
  readonly pointerNoisePx: number
  /** Longest wait in milliseconds for the desktop to hide its own windows from a Windows screen picture. */
  readonly windowProtectionWaitMs: number
  /** How long in milliseconds Windows input waits before it reports that the window did not change; `0` never looks. */
  readonly windowChangeWaitMs: number
  /** Elapsed millisecond checkpoints before `windowChangeWaitMs` at which Windows checks for a settled window change. */
  readonly windowChangeCheckpointsMs: number[]
}

/** Partial configuration as written in `cordis.yml`; absent fields receive explicit defaults in {@link resolveConfig}. */
export type ConfigInput = Partial<Config>

/** Frozen resolved configuration produced by {@link resolveConfig}. */
export type ResolvedConfig = Readonly<Config>

const SYNTHETIC_TAG_PATTERN = /^0x[0-9a-fA-F]{1,16}$/

const captureFormatSchema: z<HostScreenImageFormat, HostScreenImageFormat> = z.union(
  HOST_SCREEN_IMAGE_FORMATS.map(format => z.const(format)),
)

const personInputPolicySchema: z<HostScreenPersonInputPolicy, HostScreenPersonInputPolicy> = z.union(
  HOST_SCREEN_PERSON_INPUT_POLICIES.map(policy => z.const(policy)),
)

/** Validated Schemastery configuration schema for `computer-use-host-screen`. */
export const Config = z.object({
  priority: z.number().step(1).min(0).max(1000).default(10),
  syntheticEventTag: z.string().pattern(SYNTHETIC_TAG_PATTERN).default('0x4f525355535f4355'),
  personInputPolicy: personInputPolicySchema.default('takeover-on-input'),
  preserveUserFocus: z.boolean().default(true),
  captureFormat: captureFormatSchema.default('webp'),
  captureQuality: z.number().step(1).min(1).max(100).default(82),
  maxCachedFrames: z.number().step(1).min(1).max(32).default(2),
  helperRestartLimit: z.number().step(1).min(0).max(10).default(1),
  orsusProcessPids: z.array(z.number().step(1).min(1).max(2 ** 31 - 1)),
  requestTimeoutMs: z.number().step(1).min(100).max(600_000).default(15_000),
  graceMs: z.number().step(1).min(100).max(60_000).default(3000),
  helperPath: z.string().min(1),
  monitorPollIntervalMs: z.number().step(1).min(5).max(500).default(20),
  displayPollIntervalMs: z.number().step(1).min(100).max(5000).default(500),
  connectTimeoutMs: z.number().step(1).min(100).max(60_000).default(5000),
  screenshotTimeoutMs: z.number().step(1).min(100).max(60_000).default(5000),
  axTimeoutMs: z.number().step(1).min(100).max(60_000).default(3000),
  buildTimeoutMs: z.number().step(1).min(1000).max(600_000).default(300_000),
  dragDurationMs: z.number().step(1).min(1).max(5000).default(400),
  dragSteps: z.number().step(1).min(1).max(240).default(20),
  maxRequestBytes: z.number().step(1).min(1024).default(1024 * 1024),
  maxResponseBytes: z.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: z.number().min(0).max(1000).default(0.25),
  textChunkSize: z.number().step(1).min(1).max(256).default(16),
  pointerNoisePx: z.number().min(0).max(50).default(2),
  windowProtectionWaitMs: z.number().step(1).min(0).max(5000).default(600),
  windowChangeWaitMs: z.number().step(1).min(0).max(5000).default(400),
  windowChangeCheckpointsMs: z.array(z.number().step(1).min(1).max(5000)).default([40, 80, 160]),
}) satisfies z<Record<string, unknown>, Config>

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'priority',
  'syntheticEventTag',
  'personInputPolicy',
  'preserveUserFocus',
  'captureFormat',
  'captureQuality',
  'maxCachedFrames',
  'helperRestartLimit',
  'orsusProcessPids',
  'requestTimeoutMs',
  'graceMs',
  'helperPath',
  'monitorPollIntervalMs',
  'displayPollIntervalMs',
  'connectTimeoutMs',
  'screenshotTimeoutMs',
  'axTimeoutMs',
  'buildTimeoutMs',
  'dragDurationMs',
  'dragSteps',
  'maxRequestBytes',
  'maxResponseBytes',
  'textEventIntervalMs',
  'textChunkSize',
  'pointerNoisePx',
  'windowProtectionWaitMs',
  'windowChangeWaitMs',
  'windowChangeCheckpointsMs',
])

function requireIntInRange(value: number, field: string, min: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`computer-use-host-screen: "${field}" must be an integer between ${min} and ${max}`)
  }
}

/**
 * Validate raw or schema-parsed configuration explicitly, rejecting unknown keys,
 * malformed 64-bit hex tags, relative `helperPath`, non-positive PIDs, and out-of-range bounds.
 * @param input - raw or schema-evaluated plugin configuration.
 * @returns frozen validated {@link ResolvedConfig}.
 * @throws Error when any configuration invariant fails.
 */
export function resolveConfig(input: ConfigInput = {}): ResolvedConfig {
  for (const key of Object.keys(input)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new Error(`computer-use-host-screen: unknown config key "${key}"`)
    }
  }
  const parsed: Config = Config(input)
  requireIntInRange(parsed.priority, 'priority', 0, 1000)
  if (!SYNTHETIC_TAG_PATTERN.test(parsed.syntheticEventTag)) {
    throw new Error('computer-use-host-screen: "syntheticEventTag" must match /^0x[0-9a-fA-F]{1,16}$/')
  }
  if (!(HOST_SCREEN_PERSON_INPUT_POLICIES as readonly string[]).includes(parsed.personInputPolicy)) {
    throw new Error(`computer-use-host-screen: unsupported personInputPolicy "${parsed.personInputPolicy}"`)
  }
  if (typeof parsed.preserveUserFocus !== 'boolean') {
    throw new Error('computer-use-host-screen: "preserveUserFocus" must be a boolean')
  }
  if (!(HOST_SCREEN_IMAGE_FORMATS as readonly string[]).includes(parsed.captureFormat)) {
    throw new Error(`computer-use-host-screen: unsupported captureFormat "${parsed.captureFormat}"`)
  }
  requireIntInRange(parsed.captureQuality, 'captureQuality', 1, 100)
  requireIntInRange(parsed.maxCachedFrames, 'maxCachedFrames', 1, 32)
  requireIntInRange(parsed.helperRestartLimit, 'helperRestartLimit', 0, 10)
  requireIntInRange(parsed.requestTimeoutMs, 'requestTimeoutMs', 100, 600_000)
  requireIntInRange(parsed.graceMs, 'graceMs', 100, 60_000)
  requireIntInRange(parsed.monitorPollIntervalMs, 'monitorPollIntervalMs', 5, 500)
  requireIntInRange(parsed.displayPollIntervalMs, 'displayPollIntervalMs', 100, 5000)
  requireIntInRange(parsed.connectTimeoutMs, 'connectTimeoutMs', 100, 60_000)
  requireIntInRange(parsed.screenshotTimeoutMs, 'screenshotTimeoutMs', 100, 60_000)
  requireIntInRange(parsed.axTimeoutMs, 'axTimeoutMs', 100, 60_000)
  requireIntInRange(parsed.buildTimeoutMs, 'buildTimeoutMs', 1000, 600_000)
  requireIntInRange(parsed.dragDurationMs, 'dragDurationMs', 1, 5000)
  requireIntInRange(parsed.dragSteps, 'dragSteps', 1, 240)
  requireIntInRange(parsed.maxRequestBytes, 'maxRequestBytes', 1024, Number.MAX_SAFE_INTEGER)
  requireIntInRange(parsed.maxResponseBytes, 'maxResponseBytes', 1024, Number.MAX_SAFE_INTEGER)
  if (!Number.isFinite(parsed.textEventIntervalMs) || parsed.textEventIntervalMs < 0 || parsed.textEventIntervalMs > 1000) {
    throw new Error('computer-use-host-screen: "textEventIntervalMs" must be a finite number between 0 and 1000')
  }
  requireIntInRange(parsed.textChunkSize, 'textChunkSize', 1, 256)
  if (!Number.isFinite(parsed.pointerNoisePx) || parsed.pointerNoisePx < 0 || parsed.pointerNoisePx > 50) {
    throw new Error('computer-use-host-screen: "pointerNoisePx" must be a finite number between 0 and 50')
  }
  requireIntInRange(parsed.windowProtectionWaitMs, 'windowProtectionWaitMs', 0, 5000)
  requireIntInRange(parsed.windowChangeWaitMs, 'windowChangeWaitMs', 0, 5000)
  if (!Array.isArray(parsed.windowChangeCheckpointsMs) || parsed.windowChangeCheckpointsMs.length > 32) {
    throw new Error('computer-use-host-screen: "windowChangeCheckpointsMs" must be an array of at most 32 integers')
  }
  for (const checkpoint of parsed.windowChangeCheckpointsMs) {
    requireIntInRange(checkpoint, 'windowChangeCheckpointsMs[]', 1, 5000)
  }
  const windowChangeCheckpointsMs = [...new Set(parsed.windowChangeCheckpointsMs)].sort((a, b) => a - b)
  Object.freeze(windowChangeCheckpointsMs)
  if (parsed.helperPath !== undefined && !isAbsolute(parsed.helperPath)) {
    throw new Error('computer-use-host-screen: "helperPath" must be an absolute path')
  }
  let orsusProcessPids: number[] | undefined
  if (parsed.orsusProcessPids !== undefined) {
    for (const pid of parsed.orsusProcessPids) {
      if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2 ** 31 - 1) {
        throw new Error(`computer-use-host-screen: invalid PID "${String(pid)}" in orsusProcessPids`)
      }
    }
    orsusProcessPids = [...new Set(parsed.orsusProcessPids)]
  }
  return Object.freeze({
    priority: parsed.priority,
    syntheticEventTag: parsed.syntheticEventTag.toLowerCase(),
    personInputPolicy: parsed.personInputPolicy,
    preserveUserFocus: parsed.preserveUserFocus,
    captureFormat: parsed.captureFormat,
    captureQuality: parsed.captureQuality,
    maxCachedFrames: parsed.maxCachedFrames,
    helperRestartLimit: parsed.helperRestartLimit,
    requestTimeoutMs: parsed.requestTimeoutMs,
    graceMs: parsed.graceMs,
    monitorPollIntervalMs: parsed.monitorPollIntervalMs,
    displayPollIntervalMs: parsed.displayPollIntervalMs,
    connectTimeoutMs: parsed.connectTimeoutMs,
    screenshotTimeoutMs: parsed.screenshotTimeoutMs,
    axTimeoutMs: parsed.axTimeoutMs,
    buildTimeoutMs: parsed.buildTimeoutMs,
    dragDurationMs: parsed.dragDurationMs,
    dragSteps: parsed.dragSteps,
    maxRequestBytes: parsed.maxRequestBytes,
    maxResponseBytes: parsed.maxResponseBytes,
    textEventIntervalMs: parsed.textEventIntervalMs,
    textChunkSize: parsed.textChunkSize,
    pointerNoisePx: parsed.pointerNoisePx,
    windowProtectionWaitMs: parsed.windowProtectionWaitMs,
    windowChangeWaitMs: parsed.windowChangeWaitMs,
    windowChangeCheckpointsMs,
    ...(parsed.helperPath === undefined ? {} : { helperPath: parsed.helperPath }),
    ...(orsusProcessPids === undefined ? {} : { orsusProcessPids }),
  })
}
