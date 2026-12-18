/**
 * Deterministic in-memory `HostScreenDriver` for keyless tests, CI, and latency diagnostics.
 * Simulates multi-display layered rendering with Orsus PID exclusion, 3-tier dispatch,
 * `kCGEventSourceUserData` synthetic-tag filtering, `AXSecureTextField` refusal,
 * helper crashes/restarts, and display reconfigurations.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/fake-driver
 */

import { Buffer } from 'node:buffer'
import { DisplayId, type DisplayBounds, type DisplayInfo, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import sharp from 'sharp'
import { encodeImageBuffer } from './encode.ts'
import {
  HostScreenDriverError,
  type CropFrameOptions,
  type CropRect,
  type DisplayChangeEvent,
  type DisplayChangeHandler,
  type DriverCaptureOptions,
  type DriverCaptureResult,
  type DriverInputAction,
  type DriverInputReceipt,
  type EncodedCrop,
  type HostScreenCapabilities,
  type HostScreenDriver,
  type HostScreenImageFormat,
  type HostScreenPermissions,
  type HostScreenTargetInspection,
  type PersonInputHandler,
  type ReleasedHeldInputs,
} from './types.ts'

/** Solid-colored window rectangle composited by {@link FakeHostScreenDriver.captureDisplay}. */
export interface FakeWindowLayer {
  /** Synthetic window identifier. */
  readonly windowId: number
  /** Owning process identifier checked against `excludedPids`. */
  readonly ownerPid: number
  /** Display on which this window appears. */
  readonly displayId: DisplayId
  /** Window bounds in display-local logical points. */
  readonly rect: DisplayBounds
  /** RGB fill color (`0`..`255`) drawn when not excluded. */
  readonly color: { readonly r: number; readonly g: number; readonly b: number }
}

/** Simulated UI control returned by {@link FakeHostScreenDriver.inspectTarget}. */
export interface FakeInspectTarget {
  /** Optional display restriction; omitted matches any display. */
  readonly displayId?: DisplayId | undefined
  /** Hit-test bounds in display-local logical points. */
  readonly bounds: DisplayBounds
  /** Target metadata reported by `inspectTarget`. */
  readonly inspection: HostScreenTargetInspection
  /** Whether Tier 1 Accessibility (`AXPress`/`AXValue`) succeeds for this control. */
  readonly supportsTier1AX?: boolean | undefined
  /** Whether Tier 2 per-process (`PIDEventPoster`) delivery succeeds for this control. */
  readonly supportsTier2PID?: boolean | undefined
}

/** Recorded input dispatch stored by {@link FakeHostScreenDriver}. */
export interface RecordedFakeInput {
  /** Target display id resolved at dispatch. */
  readonly displayId: DisplayId
  /** Dispatched input action. */
  readonly action: DriverInputAction
  /** Delivery tier executed (`1`, `2`, or `3`). */
  readonly tier: 1 | 2 | 3
}

/** Options configuring {@link FakeHostScreenDriver}. */
export interface FakeHostScreenDriverOptions {
  /** Initial displays; defaults to one 160x100 @2x primary display for fast deterministic pixel tests. */
  readonly displays?: readonly DisplayInfo[] | undefined
  /** Initial pointer position in OS global logical points. */
  readonly pointer?: { readonly x: number; readonly y: number } | undefined
  /** Initial composited window layers. */
  readonly layers?: readonly FakeWindowLayer[] | undefined
  /** Background desktop fill RGB (`0`..`255`). */
  readonly backgroundColor?: { readonly r: number; readonly g: number; readonly b: number } | undefined
  /** Initial hit-testable UI targets for `inspectTarget` and tier selection. */
  readonly targets?: readonly FakeInspectTarget[] | undefined
  /** Initial focused control checked by `typeText` / `setValue` for `AXSecureTextField`. */
  readonly focusedTarget?: HostScreenTargetInspection | undefined
  /** Synthetic 64-bit hex tag ignored by the simulated person-input monitor. */
  readonly syntheticEventTag?: string | undefined
  /** Initial OS permissions. */
  readonly permissions?: Partial<HostScreenPermissions> | undefined
  /** Optional timestamp supplier in epoch ms. */
  readonly now?: (() => number) | undefined
}

/** Static capabilities reported by {@link FakeHostScreenDriver}. */
export const FAKE_HOST_SCREEN_CAPABILITIES: HostScreenCapabilities = Object.freeze({
  platform: 'fake',
  fullDisplay: true,
  supportsCaptureExclusion: true,
  supportsSyntheticEventTagging: true,
  supportsPersonInputMonitor: true,
  supportsSecureFieldDetection: true,
  supportsNativeCrop: true,
  supportedTiers: [1, 2, 3] as const,
})

const DEFAULT_DISPLAY: DisplayInfo = {
  id: DisplayId('display-1'),
  name: 'Fake Built-in Retina Display',
  bounds: { x: 0, y: 0, width: 160, height: 100 },
  scaleFactor: 2,
  primary: true,
}

/**
 * Deterministic in-memory {@link HostScreenDriver} implementation for tests and benchmarks.
 */
export class FakeHostScreenDriver implements HostScreenDriver {
  readonly platform = 'fake' as const
  readonly capabilities = FAKE_HOST_SCREEN_CAPABILITIES

  /** Every input action dispatched before crash/refusal. */
  readonly dispatchedInputs: RecordedFakeInput[] = []
  /** Total number of `captureDisplay` calls executed (excludes zero-recapture crops). */
  captureCount = 0
  /** Total number of synthetic-tagged events filtered out by the simulated monitor. */
  ignoredSyntheticEventCount = 0
  /** Total number of `restart()` calls performed. */
  restartCount = 0

  private displays: DisplayInfo[]
  private pointer: { x: number; y: number }
  private layers: FakeWindowLayer[]
  private readonly backgroundColor: { readonly r: number; readonly g: number; readonly b: number }
  private targets: FakeInspectTarget[]
  private focusedTarget: HostScreenTargetInspection | undefined
  private readonly syntheticEventTag: string
  private permissions: HostScreenPermissions
  private readonly now: () => number
  private readonly personListeners = new Set<PersonInputHandler>()
  private readonly displayChangeListeners = new Set<DisplayChangeHandler>()
  private readonly cachedFrames = new Map<string, DriverCaptureResult>()
  private lastCachedDisplayId: DisplayId | undefined
  private reconfigurationCount = 0
  private heldButtons = new Set<string>()
  private heldModifiers = new Set<number>()
  private pendingCrashCount = 0
  private crashOnNextInputOnly = false
  private failRestart = false
  private disposed = false

  /**
   * @param options - initial displays, layers, targets, tags, and permissions.
   */
  constructor(options: FakeHostScreenDriverOptions = {}) {
    this.displays = [...(options.displays ?? [DEFAULT_DISPLAY])]
    this.pointer = options.pointer ? { ...options.pointer } : { x: 10, y: 10 }
    this.layers = [...(options.layers ?? [])]
    this.backgroundColor = options.backgroundColor ?? { r: 24, g: 48, b: 84 }
    this.targets = [...(options.targets ?? [])]
    this.focusedTarget = options.focusedTarget
    this.syntheticEventTag = (options.syntheticEventTag ?? '0x4f525355535f4355').toLowerCase()
    this.permissions = {
      screenRecording: options.permissions?.screenRecording ?? true,
      accessibility: options.permissions?.accessibility ?? true,
      listenEvent: options.permissions?.listenEvent ?? true,
      sessionLocked: options.permissions?.sessionLocked ?? false,
    }
    this.now = options.now ?? (() => Date.now())
  }

  /**
   * Replace the simulated window layers used during display capture.
   * @param layers - new window layers.
   */
  setLayers(layers: readonly FakeWindowLayer[]): void {
    this.layers = [...layers]
  }

  /**
   * Replace hit-testable inspection targets.
   * @param targets - new UI control descriptors.
   */
  setTargets(targets: readonly FakeInspectTarget[]): void {
    this.targets = [...targets]
  }

  /**
   * Set the currently focused UI element inspected prior to keyboard input.
   * @param target - focused target inspection or `undefined`.
   */
  setFocusedTarget(target: HostScreenTargetInspection | undefined): void {
    this.focusedTarget = target
  }

  /**
   * Move the simulated OS pointer used by `displayUnderPointer()`.
   * @param x - global X coordinate in logical points.
   * @param y - global Y coordinate in logical points.
   */
  setPointerPosition(x: number, y: number): void {
    this.pointer = { x, y }
  }

  /**
   * Record held buttons and modifier key codes to test `releaseHeldInputs()`.
   * @param buttons - currently held mouse buttons.
   * @param modifiers - currently held virtual modifier key codes.
   */
  setHeldInputs(buttons: readonly string[], modifiers: readonly number[]): void {
    this.heldButtons = new Set(buttons)
    this.heldModifiers = new Set(modifiers)
  }

  /**
   * Update simulated OS permission flags.
   * @param partial - permission overrides.
   */
  setPermissions(partial: Partial<HostScreenPermissions>): void {
    this.permissions = { ...this.permissions, ...partial }
  }

  /**
   * Cause the next `count` driver operations to throw `HELPER_CRASHED`.
   * @param count - number of operations that should fail with a simulated helper crash.
   * @param inputOnly - when `true`, only `dispatchInput` calls trigger the simulated crash.
   */
  scheduleHelperCrash(count = 1, inputOnly = false): void {
    this.pendingCrashCount = count
    this.crashOnNextInputOnly = inputOnly
  }

  /**
   * Configure whether `restart()` fails with `HELPER_CRASHED`.
   * @param shouldFail - `true` to reject subsequent restart attempts.
   */
  setFailRestart(shouldFail: boolean): void {
    this.failRestart = shouldFail
  }

  /**
   * Simulate a raw OS input event arriving at the listen-only event tap.
   * Events whose `userDataTag` matches `syntheticEventTag` are dropped; genuine person events are delivered.
   * @param event - pointer or keyboard event.
   * @param userDataTag - `kCGEventSourceUserData` hex tag carried by the event (`'0x0'` for real person input).
   * @returns `true` when delivered to person-input listeners; `false` when filtered out as synthetic.
   */
  emitRawMonitorEvent(event: PersonInput, userDataTag = '0x0'): boolean {
    if (userDataTag.toLowerCase() === this.syntheticEventTag) {
      this.ignoredSyntheticEventCount += 1
      return false
    }
    for (const listener of [...this.personListeners]) {
      listener(event)
    }
    return true
  }

  /**
   * Simulate display hotplug or resolution change, invalidating cached frames and notifying listeners.
   * @param nextDisplays - updated list of attached displays.
   */
  triggerDisplayChange(nextDisplays: readonly DisplayInfo[]): void {
    this.displays = [...nextDisplays]
    this.reconfigurationCount += 1
    this.cachedFrames.clear()
    this.lastCachedDisplayId = undefined
    const event: DisplayChangeEvent = {
      count: this.reconfigurationCount,
      displays: [...this.displays],
      changedAt: this.now(),
    }
    for (const listener of [...this.displayChangeListeners]) {
      listener(event)
    }
  }

  listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
    signal?.throwIfAborted()
    this.maybeThrowCrash(false)
    return Promise.resolve([...this.displays])
  }

  displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined> {
    signal?.throwIfAborted()
    this.maybeThrowCrash(false)
    const hit = this.displays.find(display =>
      this.pointer.x >= display.bounds.x
      && this.pointer.x < display.bounds.x + display.bounds.width
      && this.pointer.y >= display.bounds.y
      && this.pointer.y < display.bounds.y + display.bounds.height,
    )
    return Promise.resolve(hit ?? this.displays.find(d => d.primary) ?? this.displays[0])
  }

  async captureDisplay(options: DriverCaptureOptions = {}): Promise<DriverCaptureResult> {
    options.signal?.throwIfAborted()
    this.maybeThrowCrash(false)
    if (!this.permissions.screenRecording) {
      throw new HostScreenDriverError('PERMISSION_DENIED', 'Screen Recording permission is required.')
    }
    const display = this.resolveDisplay(options.displayId)
    const excluded = new Set(options.excludedPids ?? [])
    const displayLayers = this.layers.filter(layer => layer.displayId === display.id)
    const excludedCount = displayLayers.filter(layer => excluded.has(layer.ownerPid)).length
    const visibleLayers = displayLayers.filter(layer => !excluded.has(layer.ownerPid))

    const pixelWidth = Math.max(1, Math.round(display.bounds.width * display.scaleFactor))
    const pixelHeight = Math.max(1, Math.round(display.bounds.height * display.scaleFactor))
    const raw = Buffer.alloc(pixelWidth * pixelHeight * 4)
    for (let i = 0; i < raw.length; i += 4) {
      raw[i] = this.backgroundColor.r
      raw[i + 1] = this.backgroundColor.g
      raw[i + 2] = this.backgroundColor.b
      raw[i + 3] = 255
    }
    for (const layer of visibleLayers) {
      const x0 = Math.max(0, Math.floor(layer.rect.x * display.scaleFactor))
      const y0 = Math.max(0, Math.floor(layer.rect.y * display.scaleFactor))
      const x1 = Math.min(pixelWidth, Math.ceil((layer.rect.x + layer.rect.width) * display.scaleFactor))
      const y1 = Math.min(pixelHeight, Math.ceil((layer.rect.y + layer.rect.height) * display.scaleFactor))
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const offset = (py * pixelWidth + px) * 4
          raw[offset] = layer.color.r
          raw[offset + 1] = layer.color.g
          raw[offset + 2] = layer.color.b
          raw[offset + 3] = 255
        }
      }
    }
    const format: HostScreenImageFormat = options.format ?? 'png'
    const quality = options.quality ?? 82
    const pngBuffer = await sharp(raw, { raw: { width: pixelWidth, height: pixelHeight, channels: 4 } })
      .png()
      .toBuffer()
    const encoded = format === 'png'
      ? { bytes: new Uint8Array(pngBuffer.buffer, pngBuffer.byteOffset, pngBuffer.byteLength), mimeType: 'image/png' as const, width: pixelWidth, height: pixelHeight }
      : await encodeImageBuffer(pngBuffer, format, quality)

    this.captureCount += 1
    const result: DriverCaptureResult = {
      displayId: display.id,
      mimeType: encoded.mimeType,
      bytes: encoded.bytes,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
      scaleFactor: display.scaleFactor,
      bounds: { ...display.bounds },
      excludedWindowCount: excludedCount,
      capturedAt: this.now(),
    }
    this.cachedFrames.set(String(display.id), result)
    this.lastCachedDisplayId = display.id
    return result
  }

  async cropLastFrame(
    displayId: DisplayId | undefined,
    rect: CropRect,
    options: CropFrameOptions = {},
  ): Promise<EncodedCrop> {
    options.signal?.throwIfAborted()
    const targetId = displayId ?? this.lastCachedDisplayId
    const cached = targetId === undefined ? undefined : this.cachedFrames.get(String(targetId))
    if (cached === undefined) {
      throw new HostScreenDriverError('FRAME_NOT_CACHED', 'No cached frame available on FakeHostScreenDriver.')
    }
    const scale = rect.coordinateSpace === 'display-points' ? cached.scaleFactor : 1
    const left = Math.floor(rect.x * scale)
    const top = Math.floor(rect.y * scale)
    const width = Math.min(cached.pixelWidth - left, Math.ceil(rect.width * scale))
    const height = Math.min(cached.pixelHeight - top, Math.ceil(rect.height * scale))
    if (left < 0 || top < 0 || width < 1 || height < 1 || left >= cached.pixelWidth || top >= cached.pixelHeight) {
      throw new HostScreenDriverError('INVALID_ARGUMENT', 'Crop rectangle is outside cached frame bounds.')
    }
    const format: HostScreenImageFormat = options.format ?? 'png'
    const quality = options.quality ?? 82
    const cropped = await sharp(cached.bytes).extract({ left, top, width, height }).toBuffer()
    const encoded = await encodeImageBuffer(cropped, format, quality)
    return {
      displayId: cached.displayId,
      mimeType: encoded.mimeType,
      dataBase64: Buffer.from(encoded.bytes).toString('base64'),
      bytes: encoded.bytes,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
      scaleFactor: cached.scaleFactor,
      cropRect: { x: left, y: top, width: encoded.width, height: encoded.height },
    }
  }

  inspectFocusedTarget(_displayId?: DisplayId, signal?: AbortSignal): Promise<HostScreenTargetInspection | undefined> {
    signal?.throwIfAborted()
    return Promise.resolve(this.focusedTarget)
  }

  inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection> {
    signal?.throwIfAborted()
    this.maybeThrowCrash(false)
    const display = this.resolveDisplay(displayId)
    const matched = this.findTarget(x, y, display.id)
    if (matched !== undefined) {
      return Promise.resolve({
        ...matched.inspection,
        app: { ...matched.inspection.app, displayId: String(display.id) },
      })
    }
    return Promise.resolve({
      app: { displayId: String(display.id) },
      isSecureField: false,
    })
  }

  dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
  ): Promise<DriverInputReceipt> {
    signal?.throwIfAborted()
    this.maybeThrowCrash(true)
    const display = this.resolveDisplay(displayId)
    const targetPoint = 'x' in action && typeof action.x === 'number' && typeof action.y === 'number'
      ? { x: action.x, y: action.y }
      : action.kind === 'drag'
        ? { x: action.fromX, y: action.fromY }
        : undefined
    const matched = targetPoint === undefined ? undefined : this.findTarget(targetPoint.x, targetPoint.y, display.id)

    if (action.kind === 'typeText' || action.kind === 'setValue') {
      if (this.focusedTarget?.isSecureField === true || matched?.inspection.isSecureField === true) {
        return Promise.reject(new HostScreenDriverError(
          'SECURE_FIELD_REFUSED',
          'Refused input into secure text field (AXSecureTextField).',
        ))
      }
    }

    let tier: 1 | 2 | 3
    if (action.preferredTier !== undefined) {
      tier = action.preferredTier
    } else if ((action.kind === 'click' || action.kind === 'setValue') && matched?.supportsTier1AX === true) {
      tier = 1
    } else if (matched?.supportsTier2PID === true) {
      tier = 2
    } else {
      tier = 3
    }

    if (tier === 3) {
      // Simulate the synthetic-tagged event passing through the listen-only monitor and being filtered out.
      if (targetPoint !== undefined) {
        this.emitRawMonitorEvent(
          { kind: 'pointer-move', dx: 1, dy: 1, x: targetPoint.x, y: targetPoint.y },
          this.syntheticEventTag,
        )
      } else if (action.kind === 'pressKey') {
        this.emitRawMonitorEvent({ kind: 'key', key: action.key, pressed: true }, this.syntheticEventTag)
      }
    }

    this.dispatchedInputs.push({ displayId: display.id, action, tier })
    return Promise.resolve({ dispatched: true, verified: false, tier })
  }

  releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    signal?.throwIfAborted()
    const releasedButtons = [...this.heldButtons].sort()
    const releasedModifiers = [...this.heldModifiers].sort((a, b) => a - b)
    this.heldButtons.clear()
    this.heldModifiers.clear()
    return Promise.resolve({ releasedButtons, releasedModifiers })
  }

  subscribePersonInput(handler: PersonInputHandler): () => void {
    this.personListeners.add(handler)
    return () => {
      this.personListeners.delete(handler)
    }
  }

  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void {
    this.displayChangeListeners.add(handler)
    return () => {
      this.displayChangeListeners.delete(handler)
    }
  }

  checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
    signal?.throwIfAborted()
    return Promise.resolve({ ...this.permissions })
  }

  restart(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    this.restartCount += 1
    if (this.failRestart) {
      return Promise.reject(new HostScreenDriverError('HELPER_CRASHED', 'Simulated helper restart failure.'))
    }
    this.pendingCrashCount = 0
    this.crashOnNextInputOnly = false
    return Promise.resolve()
  }

  dispose(): Promise<void> {
    this.disposed = true
    this.personListeners.clear()
    this.displayChangeListeners.clear()
    this.cachedFrames.clear()
    return Promise.resolve()
  }

  private resolveDisplay(displayId: DisplayId | undefined): DisplayInfo {
    if (this.disposed) {
      throw new HostScreenDriverError('HELPER_CRASHED', 'FakeHostScreenDriver has been disposed.')
    }
    if (displayId !== undefined) {
      const found = this.displays.find(d => d.id === displayId)
      if (found === undefined) {
        throw new HostScreenDriverError('DISPLAY_NOT_FOUND', `Display "${displayId}" not found.`)
      }
      return found
    }
    const primary = this.displays.find(d => d.primary) ?? this.displays[0]
    if (primary === undefined) {
      throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'No displays are attached.')
    }
    return primary
  }

  private findTarget(x: number, y: number, displayId: DisplayId): FakeInspectTarget | undefined {
    return this.targets.find(target =>
      (target.displayId === undefined || target.displayId === displayId)
      && x >= target.bounds.x
      && x < target.bounds.x + target.bounds.width
      && y >= target.bounds.y
      && y < target.bounds.y + target.bounds.height,
    )
  }

  private maybeThrowCrash(isInput: boolean): void {
    if (this.pendingCrashCount <= 0) return
    if (this.crashOnNextInputOnly && !isInput) return
    this.pendingCrashCount -= 1
    throw new HostScreenDriverError('HELPER_CRASHED', 'Simulated native host-screen helper crash.')
  }
}
