/**
 * macOS `HostScreenDriver` backed by the extended `@moonweaveai/orsus-experimental-cua-macos`
 * Swift native helper (`DisplayCapture.swift` + `TaggedInputAndMonitor.swift`):
 * `SCContentFilter(display:excludingWindows:)` Orsus PID exclusion, 3-tier input with
 * `kCGEventSourceUserData` synthetic tagging, pre-dispatch `AXSecureTextField` refusal,
 * listen-only `CGEventTap` person-input monitoring, and zero-recapture zoom crops.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/macos
 */

import { Buffer } from 'node:buffer'
import { NativeClient, NativeError, type NativeChannelFactory, type NativeClientConfig } from '@moonweaveai/orsus-cua/native-client'
import {
  createSharedNativeChannel,
  macosNativePackageRoot,
  nativeHostArchitecture,
  resolveNativeExecutable,
} from '@moonweaveai/orsus-experimental-cua-macos'
import { DisplayId, type DisplayInfo, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { systemClock, type Clock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import type { ResolvedConfig } from '../../config.ts'
import {
  HostScreenDriverError,
  type CropFrameOptions,
  type CropRect,
  type DisplayChangeEvent,
  type DisplayChangeHandler,
  type DriverCaptureOptions,
  type DriverCaptureResult,
  type DriverDispatchOptions,
  type DriverInputAction,
  type DriverInputReceipt,
  type EncodedCrop,
  type HostScreenCapabilities,
  type HostScreenDriver,
  type HostScreenPermissions,
  type HostScreenTargetInspection,
  type PersonInputHandler,
  type ReleasedHeldInputs,
} from '../../types.ts'
import { addExcludedPidsFromEnvironment } from '../excluded-pids.ts'
import { abortableSleep, clearOrsusAway, type OrsusWindowOptions, type RequestOrsusStepAside } from '../step-aside.ts'

const DisplaySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
  scaleFactor: z.number().positive(),
  primary: z.boolean(),
})

const DisplaysSchema = z.array(DisplaySchema)

const DisplayUnderPointerSchema = z.object({
  display: DisplaySchema.nullable(),
  pointer: z.object({ x: z.number(), y: z.number() }).nullable().optional(),
  reconfigurationCount: z.number().nonnegative().optional(),
})

const encodedImageFields = {
  displayId: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  data: z.string().min(1),
  pixelWidth: z.number().int().positive(),
  pixelHeight: z.number().int().positive(),
  scaleFactor: z.number().positive(),
}

const CaptureDisplaySchema = z.object({
  ...encodedImageFields,
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
  excludedWindowCount: z.number().int().nonnegative(),
  capturedAt: z.number(),
})

const CropLastFrameSchema = z.object({
  ...encodedImageFields,
  cropRect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
})

const InspectTargetSchema = z.object({
  app: z.object({
    pid: z.number().int().positive().optional(),
    bundleId: z.string().optional(),
    name: z.string().optional(),
    executablePath: z.string().optional(),
  }),
  role: z.string().nullable(),
  subrole: z.string().nullable(),
  title: z.string().nullable(),
  identifier: z.string().nullable(),
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() }).nullable(),
  isSecureField: z.boolean(),
})

const GetAppSchema = z.object({
  appHandle: z.string().min(1),
  pid: z.number().int().positive(),
})

const DispatchReceiptSchema = z.object({
  dispatched: z.literal(true),
  verified: z.boolean(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
})

const ReleaseHeldSchema = z.object({
  releasedButtons: z.array(z.string()),
  releasedModifiers: z.array(z.number()),
})

const PermissionsSchema = z.object({
  screenRecording: z.boolean(),
  accessibility: z.boolean(),
  listenEvent: z.boolean(),
  sessionLocked: z.boolean().nullable(),
})

const PersonEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pointer-move'),
    dx: z.number(),
    dy: z.number(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  z.object({
    kind: z.literal('pointer-button'),
    button: z.enum(['left', 'right', 'middle']),
    pressed: z.boolean(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  z.object({
    kind: z.literal('key'),
    key: z.string().min(1),
    pressed: z.boolean(),
  }),
])

const PollPersonEventsSchema = z.object({
  events: z.array(PersonEventSchema),
  droppedCount: z.number().int().nonnegative(),
  running: z.boolean(),
  reconfigurationCount: z.number().int().nonnegative(),
  lastReconfiguredAt: z.number().nullable().optional(),
})

const ReconfigurationSchema = z.object({
  count: z.number().int().nonnegative(),
  lastChangedAt: z.number().nullable(),
  displays: DisplaysSchema,
})

const CRASH_NATIVE_CODES = new Set(['NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO', 'NATIVE_CLOSED', 'NATIVE_CLEANUP'])

function toDisplayInfo(raw: z.output<typeof DisplaySchema>): DisplayInfo {
  return {
    id: DisplayId(raw.id),
    name: raw.name,
    bounds: { x: raw.bounds.x, y: raw.bounds.y, width: raw.bounds.width, height: raw.bounds.height },
    scaleFactor: raw.scaleFactor,
    primary: raw.primary,
  }
}

function toPersonInput(raw: z.output<typeof PersonEventSchema>): PersonInput {
  switch (raw.kind) {
    case 'pointer-move':
      return {
        kind: 'pointer-move',
        dx: raw.dx,
        dy: raw.dy,
        ...(raw.x === undefined ? {} : { x: raw.x }),
        ...(raw.y === undefined ? {} : { y: raw.y }),
      }
    case 'pointer-button':
      return {
        kind: 'pointer-button',
        button: raw.button,
        pressed: raw.pressed,
        ...(raw.x === undefined ? {} : { x: raw.x }),
        ...(raw.y === undefined ? {} : { y: raw.y }),
      }
    case 'key':
      return {
        kind: 'key',
        key: raw.key,
        pressed: raw.pressed,
      }
  }
}

function mapNativeError(error: unknown): Error {
  if (error instanceof HostScreenDriverError) return error
  if (error instanceof NativeError) {
    if (error.code === 'SECURE_FIELD_REFUSED') {
      return new HostScreenDriverError('SECURE_FIELD_REFUSED', error.message, { cause: error })
    }
    if (error.code === 'FRAME_NOT_CACHED') {
      return new HostScreenDriverError('FRAME_NOT_CACHED', error.message, { cause: error })
    }
    if (error.code === 'DISPLAY_NOT_FOUND') {
      return new HostScreenDriverError('DISPLAY_NOT_FOUND', error.message, { cause: error })
    }
    if (error.code === 'DISPLAY_UNAVAILABLE') {
      return new HostScreenDriverError('DISPLAY_UNAVAILABLE', error.message, { cause: error })
    }
    if (error.code === 'PERMISSION_DENIED') {
      return new HostScreenDriverError('PERMISSION_DENIED', error.message, { cause: error })
    }
    if (error.code === 'NATIVE_TIMEOUT') {
      return new HostScreenDriverError('HELPER_TIMEOUT', `The macOS screen helper was too slow: ${error.message}. Try again; if it repeats, restart Orsus.`, { cause: error })
    }
    if (error.code === 'NATIVE_STARTUP' || error.code === 'NATIVE_CONNECT' || error.code === 'NATIVE_CONNECT_TIMEOUT'
      || error.code === 'NATIVE_RUNTIME_DIRECTORY' || error.code === 'NATIVE_PROTOCOL') {
      return new HostScreenDriverError('HELPER_UNAVAILABLE', `The macOS screen helper could not start: ${error.message}. Restart Orsus; if it repeats, reinstall it.`, { cause: error })
    }
    if (error.code === 'SESSION_LOCKED') {
      return new HostScreenDriverError('SCREEN_LOCKED', 'The Mac is locked. Unlock it and try again.', { cause: error })
    }
    if (error.code === 'SESSION_UNAVAILABLE') {
      return new HostScreenDriverError('LOCK_STATE_UNKNOWN', 'macOS did not report a usable desktop session. Sign in at the screen and try again.', { cause: error })
    }
    if (CRASH_NATIVE_CODES.has(error.code)) {
      return new HostScreenDriverError('HELPER_CRASHED', error.message, { cause: error })
    }
  }
  return error instanceof Error ? error : new Error(String(error))
}

function resolveDefaultOrsusPids(config: ResolvedConfig): readonly number[] {
  if (config.orsusProcessPids !== undefined) {
    return config.orsusProcessPids
  }
  const pids = new Set<number>([process.pid])
  addExcludedPidsFromEnvironment(pids)
  return [...pids]
}

/** Points of a pointer action, in display coordinates. */
function pointsOf(action: DriverInputAction): readonly { readonly x: number; readonly y: number }[] {
  switch (action.kind) {
    case 'drag':
      return [{ x: action.fromX, y: action.fromY }, { x: action.toX, y: action.toY }]
    case 'click':
    case 'scroll':
    case 'hover':
      return [{ x: action.x, y: action.y }]
    case 'setValue':
      return action.x === undefined || action.y === undefined ? [] : [{ x: action.x, y: action.y }]
    case 'typeText':
    case 'pressKey':
      return []
    default:
      return assertNever(action)
  }
}

/** Static capabilities supported by the macOS native host-screen driver. */
export const MACOS_HOST_SCREEN_CAPABILITIES: HostScreenCapabilities = Object.freeze({
  platform: 'macos',
  fullDisplay: true,
  supportsCaptureExclusion: true,
  supportsSyntheticEventTagging: true,
  supportsPersonInputMonitor: true,
  supportsSecureFieldDetection: true,
  supportsNativeCrop: true,
  supportedTiers: [1, 2, 3] as const,
})

/** Explicit dependencies accepted by {@link createMacosHostScreenDriver}. */
export interface MacosHostScreenDriverOptions extends OrsusWindowOptions {
  /** Managed subprocess provider used to launch and clean up the shared Swift helper. */
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Resolved plugin configuration. */
  readonly config: ResolvedConfig
  /** Optional prepared native helper executable path override (defaults to `config.helperPath` or prepared binary). */
  readonly helperPath?: string | undefined
  /** Optional native executable resolver for embedded runtimes and isolated tests. */
  readonly resolveExecutable?: ((signal: AbortSignal) => Promise<string>) | undefined
  /** Optional native channel factory override (defaults to `createSharedNativeChannel`). */
  readonly createChannel?: NativeChannelFactory | undefined
  /** Optional clock owning monitor poll timers (defaults to `systemClock`). */
  readonly clock?: Clock | undefined
}

/**
 * Register the macOS driver without building or launching the Swift helper.
 * @param options - subprocess runtime, resolved config, and optional overrides.
 * @param signal - cancellation signal for driver creation.
 * @returns driver that prepares its executable on the first operation.
 */
export function createMacosHostScreenDriver(
  options: MacosHostScreenDriverOptions,
  signal?: AbortSignal,
): Promise<HostScreenDriver> {
  if (signal?.aborted) {
    const reason: unknown = signal.reason
    return Promise.reject(reason instanceof Error ? reason : new DOMException('Cancelled', 'AbortError'))
  }
  return Promise.resolve(new MacosHostScreenDriver(options))
}

class MacosHostScreenDriver implements HostScreenDriver {
  readonly platform = 'macos' as const
  readonly capabilities = MACOS_HOST_SCREEN_CAPABILITIES

  private readonly nativeConfig: Omit<NativeClientConfig, 'helperPath'>
  private readonly resolveExecutable: (signal: AbortSignal) => Promise<string>
  private helperPath: string | undefined
  private readonly createChannel: NativeChannelFactory
  private readonly clock: Clock
  private readonly resolveExcludedPids: () => readonly number[]
  private readonly requestStepAside: RequestOrsusStepAside | undefined
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly log: ((message: string) => void) | undefined
  private readonly owner: { subprocess: Pick<SubprocessRuntime, 'spawn'> }
  private readonly config: ResolvedConfig
  private readonly lifetime = new AbortController()
  private readonly personListeners = new Set<PersonInputHandler>()
  private readonly displayChangeListeners = new Set<DisplayChangeHandler>()
  private opsClient: NativeClient | undefined
  private opsQueue: Promise<void> = Promise.resolve()
  private monitorClient: NativeClient | undefined
  private monitorRunning = false
  private monitorPollTimer: TimerHandle | undefined
  private monitorPollingInFlight: Promise<void> | undefined
  private monitorDenied = false
  /** A running helper keeps the permissions it started with, so a missing one is re-read from a new helper. */
  private permissionMissingSince: number | undefined
  private lastReconfigurationCount: number | undefined
  private lastNonOrsusTarget: {
    readonly pid: number
    readonly bundleId?: string | undefined
  } | undefined
  private disposed = false

  constructor(options: MacosHostScreenDriverOptions) {
    this.config = options.config
    this.owner = { subprocess: options.subprocess }
    this.createChannel = options.createChannel ?? createSharedNativeChannel
    this.clock = options.clock ?? systemClock
    this.resolveExcludedPids = options.resolveExcludedPids ?? (() => resolveDefaultOrsusPids(options.config))
    this.requestStepAside = options.requestStepAside
    this.sleep = options.sleep ?? ((ms, signal) => abortableSleep(this.clock, ms, signal))
    this.log = options.log
    this.helperPath = options.helperPath ?? options.config.helperPath
    this.resolveExecutable = options.resolveExecutable ?? (signal => resolveNativeExecutable({
      packageRoot: macosNativePackageRoot(),
      architecture: nativeHostArchitecture(process.platform, process.arch),
      subprocess: options.subprocess,
      timeoutMs: options.config.buildTimeoutMs,
      graceMs: options.config.graceMs,
      signal,
    }))
    this.nativeConfig = {
      cwd: process.cwd(),
      timeoutMs: options.config.requestTimeoutMs,
      connectTimeoutMs: options.config.connectTimeoutMs,
      screenshotTimeoutMs: options.config.screenshotTimeoutMs,
      axTimeoutMs: options.config.axTimeoutMs,
      maxRequestBytes: options.config.maxRequestBytes,
      maxResponseBytes: options.config.maxResponseBytes,
      graceMs: options.config.graceMs,
      textEventIntervalMs: options.config.textEventIntervalMs,
    }
  }

  private async openClient(signal: AbortSignal): Promise<NativeClient> {
    const helperPath = this.helperPath ?? await this.resolveExecutable(signal)
    signal.throwIfAborted()
    this.helperPath = helperPath
    return new NativeClient(this.owner, { ...this.nativeConfig, helperPath }, this.createChannel, this.log)
  }

  private async ensureOpsClient(signal: AbortSignal): Promise<NativeClient> {
    if (this.disposed) {
      throw new HostScreenDriverError('HELPER_CRASHED', 'macOS host-screen driver has been disposed.')
    }
    if (this.opsClient === undefined || this.opsClient.disposed) {
      this.opsClient = await this.openClient(signal)
    }
    return this.opsClient
  }

  private signalOf(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
  }

  private async requestOps(method: string, params: Record<string, JsonValue>, signal?: AbortSignal): Promise<JsonValue> {
    const combined = this.signalOf(signal)
    combined.throwIfAborted()
    const run = async (): Promise<JsonValue> => {
      combined.throwIfAborted()
      const client = await this.ensureOpsClient(combined)
      try {
        return await client.request(method, params, combined)
      } catch (error) {
        throw mapNativeError(error)
      }
    }
    const next = this.opsQueue.then(run, run)
    this.opsQueue = next.then(() => undefined, () => undefined)
    return await next
  }

  async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
    const raw = await this.requestOps('listDisplays', {}, signal)
    return DisplaysSchema.parse(raw).map(toDisplayInfo)
  }

  async displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined> {
    const raw = await this.requestOps('displayUnderPointer', {}, signal)
    const parsed = DisplayUnderPointerSchema.parse(raw)
    if (parsed.reconfigurationCount !== undefined && this.lastReconfigurationCount === undefined) {
      this.lastReconfigurationCount = parsed.reconfigurationCount
    }
    return parsed.display === null ? undefined : toDisplayInfo(parsed.display)
  }

  async captureDisplay(options: DriverCaptureOptions = {}): Promise<DriverCaptureResult> {
    const excludedPids = options.excludedPids ?? this.resolveExcludedPids()
    const params: Record<string, JsonValue> = {
      ...(options.displayId === undefined ? {} : { displayId: String(options.displayId) }),
      ...(excludedPids.length === 0 ? {} : { excludedPids: [...excludedPids] }),
      format: options.format ?? this.config.captureFormat,
      quality: options.quality ?? this.config.captureQuality,
      maxCachedFrames: options.maxCachedFrames ?? this.config.maxCachedFrames,
    }
    const raw = await this.requestOps('captureDisplay', params, options.signal)
    const parsed = CaptureDisplaySchema.parse(raw)
    const buffer = Buffer.from(parsed.data, 'base64')
    return {
      displayId: DisplayId(parsed.displayId),
      mimeType: parsed.mimeType,
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
      pixelWidth: parsed.pixelWidth,
      pixelHeight: parsed.pixelHeight,
      scaleFactor: parsed.scaleFactor,
      bounds: { x: parsed.bounds.x, y: parsed.bounds.y, width: parsed.bounds.width, height: parsed.bounds.height },
      excludedWindowCount: parsed.excludedWindowCount,
      capturedAt: parsed.capturedAt,
    }
  }

  async cropLastFrame(
    displayId: DisplayId | undefined,
    rect: CropRect,
    options: CropFrameOptions = {},
  ): Promise<EncodedCrop> {
    const params: Record<string, JsonValue> = {
      ...(displayId === undefined ? {} : { displayId: String(displayId) }),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      coordinateSpace: rect.coordinateSpace ?? 'pixels',
      format: options.format ?? this.config.captureFormat,
      quality: options.quality ?? this.config.captureQuality,
    }
    const raw = await this.requestOps('cropLastFrame', params, options.signal)
    const parsed = CropLastFrameSchema.parse(raw)
    const buffer = Buffer.from(parsed.data, 'base64')
    return {
      displayId: DisplayId(parsed.displayId),
      mimeType: parsed.mimeType,
      dataBase64: parsed.data,
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
      pixelWidth: parsed.pixelWidth,
      pixelHeight: parsed.pixelHeight,
      scaleFactor: parsed.scaleFactor,
      cropRect: parsed.cropRect,
    }
  }

  async inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection> {
    const inspected = await this.readTarget({ x, y }, displayId, signal)
    // The picture leaves Orsus out, so the target is what stands behind it.
    const target = this.isOrsusPid(inspected.app.pid) ? await this.targetBehindOrsus({ x, y }, displayId, signal) ?? inspected : inspected
    this.rememberNonOrsusApp(target)
    return target
  }

  async inspectFocusedTarget(displayId?: DisplayId, signal?: AbortSignal): Promise<HostScreenTargetInspection> {
    const inspected = await this.readTarget({}, displayId, signal)
    if (this.isOrsusPid(inspected.app.pid)) return await this.focusBehindOrsus(inspected, displayId, signal)
    this.rememberNonOrsusApp(inspected)
    return inspected
  }

  private orsusPids(): readonly number[] {
    return [...new Set([...this.resolveExcludedPids(), ...(this.config.orsusProcessPids ?? [])])]
  }

  private isOrsusPid(pid: number | undefined): boolean {
    return pid !== undefined && this.orsusPids().includes(pid)
  }

  private rememberNonOrsusApp(inspected: HostScreenTargetInspection): void {
    const pid = inspected.app.pid
    if (pid === undefined || this.isOrsusPid(pid)) return
    this.lastNonOrsusTarget = {
      pid,
      ...(inspected.app.bundleId === undefined ? {} : { bundleId: inspected.app.bundleId }),
    }
  }

  /** The window behind Orsus, at a point or in front of all others; `undefined` when only Orsus is there. */
  private async targetBehindOrsus(
    point: Record<string, JsonValue>,
    displayId: DisplayId | undefined,
    signal: AbortSignal | undefined,
  ): Promise<HostScreenTargetInspection | undefined> {
    const behind = await this.readTarget({ ...point, excludedPids: [...this.orsusPids()] }, displayId, signal)
    return behind.app.pid === undefined || this.isOrsusPid(behind.app.pid) ? undefined : behind
  }

  /** Bring an application in front; `false` when it ended or refused. */
  private async activateApp(pid: number, signal: AbortSignal | undefined): Promise<boolean> {
    try {
      const app = GetAppSchema.parse(await this.requestOps('getApp', { selector: String(pid) }, signal))
      if (app.pid !== pid || this.isOrsusPid(app.pid)) return false
      await this.requestOps('activate', { appHandle: app.appHandle }, signal)
      return true
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof HostScreenDriverError && error.code === 'HELPER_CRASHED') throw error
      return false
    }
  }

  private async stepOrsusAside(isClear: () => Promise<boolean>, signal: AbortSignal | undefined): Promise<boolean> {
    return await clearOrsusAway({
      request: this.requestStepAside,
      isClear,
      waitMs: this.config.windowProtectionWaitMs,
      sleep: this.sleep,
      signal: signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal]),
    })
  }

  /**
   * Move Orsus off the points of a pointer action, so that the window in the picture receives it.
   * @returns whether accessibility still reports an Orsus window there; its elements must not be pressed then.
   */
  private async keepOffOrsus(
    points: readonly { readonly x: number; readonly y: number }[],
    displayId: DisplayId | undefined,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const covered = async (): Promise<{ readonly x: number; readonly y: number } | undefined> => {
      for (const point of points) {
        if (this.isOrsusPid((await this.readTarget({ ...point }, displayId, signal)).app.pid)) return point
      }
      return undefined
    }
    const point = await covered()
    if (point === undefined) return false
    const behind = await this.targetBehindOrsus({ ...point }, displayId, signal)
    if (behind === undefined) {
      return !await this.stepOrsusAside(async () => await covered() === undefined, signal)
    }
    this.rememberNonOrsusApp(behind)
    if (behind.app.pid !== undefined && await this.activateApp(behind.app.pid, signal) && await covered() === undefined) return false
    return !await this.stepOrsusAside(async () => await covered() === undefined, signal)
  }

  /**
   * Return the keyboard from Orsus to the application the agent works in, or to the one behind Orsus.
   * @param focused - Orsus's own focused element, which takes the input when no other application is there.
   */
  private async focusBehindOrsus(
    focused: HostScreenTargetInspection,
    displayId: DisplayId | undefined,
    signal: AbortSignal | undefined,
  ): Promise<HostScreenTargetInspection> {
    const behind = this.lastNonOrsusTarget === undefined ? await this.targetBehindOrsus({}, displayId, signal) : undefined
    if (behind !== undefined) this.rememberNonOrsusApp(behind)
    const remembered = this.lastNonOrsusTarget
    if (remembered === undefined) return focused
    if (!await this.activateApp(remembered.pid, signal)) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window closed or changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    let restored = await this.readTarget({}, displayId, signal)
    if (this.isOrsusPid(restored.app.pid)) {
      await this.stepOrsusAside(async () => {
        restored = await this.readTarget({}, displayId, signal)
        return !this.isOrsusPid(restored.app.pid)
      }, signal)
    }
    if (
      this.isOrsusPid(restored.app.pid)
      || (restored.app.pid !== undefined && restored.app.pid !== remembered.pid)
      || (remembered.bundleId !== undefined && restored.app.bundleId !== undefined && restored.app.bundleId !== remembered.bundleId)
    ) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    return restored
  }

  private async readTarget(
    point: Record<string, JsonValue>,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection> {
    const params = { ...point, ...(displayId === undefined ? {} : { displayId: String(displayId) }) }
    const raw = await this.requestOps('inspectDisplayTarget', params, signal)
    const parsed = InspectTargetSchema.parse(raw)
    return {
      app: {
        ...(parsed.app.pid === undefined ? {} : { pid: parsed.app.pid }),
        ...(parsed.app.bundleId === undefined ? {} : { bundleId: parsed.app.bundleId }),
        ...(parsed.app.name === undefined ? {} : { name: parsed.app.name }),
        ...(parsed.app.executablePath === undefined ? {} : { executablePath: parsed.app.executablePath }),
        ...(displayId === undefined ? {} : { displayId: String(displayId) }),
      },
      ...(parsed.role === null ? {} : { role: parsed.role }),
      ...(parsed.subrole === null ? {} : { subrole: parsed.subrole }),
      ...(parsed.title === null ? {} : { title: parsed.title }),
      ...(parsed.identifier === null ? {} : { identifier: parsed.identifier }),
      ...(parsed.bounds === null ? {} : { bounds: parsed.bounds }),
      isSecureField: parsed.isSecureField,
    }
  }

  async dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
    _options?: DriverDispatchOptions,
  ): Promise<DriverInputReceipt> {
    const needsKeyboardFocus = action.kind === 'typeText'
      || action.kind === 'pressKey'
      || (action.kind === 'setValue' && (action.x === undefined || action.y === undefined))
    if (needsKeyboardFocus) {
      const focused = await this.readTarget({}, displayId, signal)
      if (this.isOrsusPid(focused.app.pid)) {
        await this.focusBehindOrsus(focused, displayId, signal)
      } else {
        this.rememberNonOrsusApp(focused)
      }
    }
    const points = pointsOf(action)
    // Accessibility can keep reporting a window that lets the pointer through; a delivered click goes to the one below.
    const skipAccessibility = points.length > 0 && await this.keepOffOrsus(points, displayId, signal)
    const preferredTier = skipAccessibility && (action.preferredTier === undefined || action.preferredTier === 1) ? 2 : action.preferredTier
    const base: Record<string, JsonValue> = {
      ...(displayId === undefined ? {} : { displayId: String(displayId) }),
      action: action.kind,
      syntheticEventTag: this.config.syntheticEventTag,
      ...(preferredTier === undefined ? {} : { preferredTier }),
    }
    let params: Record<string, JsonValue>
    switch (action.kind) {
      case 'click':
        params = {
          ...base,
          x: action.x,
          y: action.y,
          ...(action.mouseButton === undefined ? {} : { mouseButton: action.mouseButton }),
          ...(action.clickCount === undefined ? {} : { clickCount: action.clickCount }),
          ...(action.modifiers === undefined ? {} : { modifiers: [...action.modifiers] }),
        }
        break
      case 'drag':
        params = {
          ...base,
          fromX: action.fromX,
          fromY: action.fromY,
          toX: action.toX,
          toY: action.toY,
          durationMs: action.durationMs ?? this.config.dragDurationMs,
          steps: action.steps ?? this.config.dragSteps,
          ...(action.mouseButton === undefined ? {} : { mouseButton: action.mouseButton }),
          ...(action.modifiers === undefined ? {} : { modifiers: [...action.modifiers] }),
        }
        break
      case 'scroll':
        params = {
          ...base,
          x: action.x,
          y: action.y,
          deltaLinesX: action.deltaLinesX,
          deltaLinesY: action.deltaLinesY,
        }
        break
      case 'hover':
        params = { ...base, x: action.x, y: action.y }
        break
      case 'typeText':
        params = { ...base, text: action.text }
        break
      case 'pressKey':
        params = {
          ...base,
          key: action.key,
          ...(action.modifiers === undefined ? {} : { modifiers: [...action.modifiers] }),
        }
        break
      case 'setValue':
        params = {
          ...base,
          value: action.value,
          ...(action.x === undefined ? {} : { x: action.x }),
          ...(action.y === undefined ? {} : { y: action.y }),
        }
        break
    }
    const raw = await this.requestOps('dispatchDisplayInput', params, signal)
    return DispatchReceiptSchema.parse(raw)
  }

  async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    const raw = await this.requestOps('releaseHeldInputs', {
      syntheticEventTag: this.config.syntheticEventTag,
    }, signal)
    return ReleaseHeldSchema.parse(raw)
  }

  async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
    const missingSince = this.permissionMissingSince
    if (missingSince !== undefined && this.clock.now().getTime() - missingSince >= this.config.displayPollIntervalMs) {
      this.permissionMissingSince = undefined
      await this.releaseClients()
    }
    const raw = await this.requestOps('checkScreenPermissions', {}, signal)
    const permissions = PermissionsSchema.parse(raw)
    if (permissions.screenRecording && permissions.accessibility) this.permissionMissingSince = undefined
    else this.permissionMissingSince ??= this.clock.now().getTime()
    return permissions
  }

  /** Disconnect from the helper; it exits with its last client, and the next request starts or joins a new one. */
  private async releaseClients(): Promise<void> {
    await this.opsQueue
    const ops = this.opsClient
    this.opsClient = undefined
    if (ops !== undefined) await ops.dispose().catch(() => {})
    const monitor = this.monitorClient
    this.monitorClient = undefined
    this.monitorRunning = false
    this.monitorDenied = false
    if (monitor !== undefined) await monitor.dispose().catch(() => {})
  }

  subscribePersonInput(handler: PersonInputHandler): () => void {
    const first = this.personListeners.size === 0
    this.personListeners.add(handler)
    if (first) {
      this.monitorDenied = false
      this.stopMonitorTimer()
      this.ensureMonitorLoop()
    }
    return () => {
      if (!this.personListeners.delete(handler) || this.personListeners.size !== 0) return
      this.maybeStopMonitorLoop()
    }
  }

  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void {
    this.displayChangeListeners.add(handler)
    return () => {
      this.displayChangeListeners.delete(handler)
      this.maybeStopMonitorLoop()
    }
  }

  async restart(signal?: AbortSignal): Promise<void> {
    this.permissionMissingSince = undefined
    await this.releaseClients()
    await this.checkPermissions(signal)
    if (this.personListeners.size > 0 || this.displayChangeListeners.size > 0) {
      this.ensureMonitorLoop()
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort()
    this.stopMonitorTimer()
    await Promise.allSettled([this.monitorPollingInFlight, this.opsQueue])
    this.personListeners.clear()
    this.displayChangeListeners.clear()
    const ops = this.opsClient
    const monitor = this.monitorClient
    this.opsClient = undefined
    this.monitorClient = undefined
    this.monitorRunning = false
    if (monitor !== undefined && !monitor.disposed) {
      await monitor.request('stopPersonMonitor', {}, AbortSignal.timeout(this.config.graceMs)).catch(() => {})
    }
    await Promise.allSettled([ops?.dispose(), monitor?.dispose()])
  }

  private ensureMonitorLoop(): void {
    if (this.disposed || this.monitorPollTimer !== undefined || this.monitorPollingInFlight !== undefined) return
    const active = this.personListeners.size > 0 && !this.monitorDenied
    if (this.personListeners.size === 0 && !this.monitorRunning) return
    this.monitorPollTimer = this.clock.setTimeout(() => {
      this.monitorPollTimer = undefined
      this.pollMonitor()
    }, active || this.monitorRunning ? this.config.monitorPollIntervalMs : this.config.displayPollIntervalMs)
  }

  private maybeStopMonitorLoop(): void {
    if (this.personListeners.size > 0) return
    this.stopMonitorTimer()
    if (this.monitorRunning && !this.disposed && this.monitorPollingInFlight === undefined) {
      this.pollMonitor()
    } else {
      this.ensureMonitorLoop()
    }
  }

  private stopMonitorTimer(): void {
    if (this.monitorPollTimer !== undefined) {
      this.clock.clearTimeout(this.monitorPollTimer)
      this.monitorPollTimer = undefined
    }
  }

  private pollMonitor(): void {
    this.monitorPollingInFlight = this.pollMonitorOnce().catch((error: unknown) => {
      if (this.disposed) return
      if (error instanceof NativeError && error.code === 'PERMISSION_DENIED') this.monitorDenied = true
      this.log?.('[host-screen.monitor] poll error: ' + (error instanceof Error ? error.message : String(error)))
    }).finally(() => {
      this.monitorPollingInFlight = undefined
      this.ensureMonitorLoop()
    })
  }

  private async pollMonitorOnce(): Promise<void> {
    if (this.monitorClient === undefined || this.monitorClient.disposed) {
      this.monitorClient = await this.openClient(this.lifetime.signal)
      this.monitorRunning = false
    }
    const client = this.monitorClient
    if (this.personListeners.size === 0 && !this.monitorRunning) return
    if (this.personListeners.size === 0) {
      await client.request('stopPersonMonitor', {}, this.lifetime.signal)
      this.monitorRunning = false
      return
    }
    if (this.personListeners.size > 0 && !this.monitorRunning && !this.monitorDenied) {
      await client.request('startPersonMonitor', { syntheticEventTag: this.config.syntheticEventTag }, this.lifetime.signal)
      if (this.monitorClient !== client) return
      this.monitorRunning = true
    }
    const raw = await client.request('pollPersonEvents', { maxEvents: 256 }, this.lifetime.signal)
    if (this.monitorClient !== client) return
    const polled = PollPersonEventsSchema.parse(raw)
    this.monitorRunning = polled.running
    for (const event of polled.events) this.emitPersonInput(toPersonInput(event))
    if (this.lastReconfigurationCount === undefined) {
      this.lastReconfigurationCount = polled.reconfigurationCount
    } else if (polled.reconfigurationCount !== this.lastReconfigurationCount) {
      const reconfigRaw = await client.request('getDisplayReconfigurationCount', {}, this.lifetime.signal)
      if (this.monitorClient !== client) return
      const reconfig = ReconfigurationSchema.parse(reconfigRaw)
      this.lastReconfigurationCount = reconfig.count
      this.emitDisplayChange({
        count: reconfig.count,
        displays: reconfig.displays.map(toDisplayInfo),
        changedAt: reconfig.lastChangedAt ?? this.clock.now().getTime(),
      })
    }
  }

  private emitPersonInput(event: PersonInput): void {
    for (const listener of [...this.personListeners]) {
      try {
        listener(event)
      } catch (error) {
        this.log?.(`[host-screen.monitor] person listener error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private emitDisplayChange(event: DisplayChangeEvent): void {
    for (const listener of [...this.displayChangeListeners]) {
      try {
        listener(event)
      } catch (error) {
        this.log?.(`[host-screen.monitor] display change listener error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
