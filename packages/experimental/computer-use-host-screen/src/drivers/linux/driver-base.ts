/**
 * State and operations common to the X11 and Wayland {@link HostScreenDriver}s: disposal lifetime,
 * overlay hide-capture-restore, the frame cache, held-input release, and display-change delivery.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/driver-base
 */

import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import type { DisplayId, DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type { ResolvedConfig } from '../../config.ts'
import { HostScreenFrameCache } from '../../encode.ts'
import {
  HostScreenDriverError,
  type CropFrameOptions,
  type CropRect,
  type DisplayChangeEvent,
  type DisplayChangeHandler,
  type DriverCaptureOptions,
  type DriverCaptureResult,
  type EncodedCrop,
  type HostScreenTargetInspection,
  type ReleasedHeldInputs,
} from '../../types.ts'
import { addExcludedPidsFromEnvironment } from '../excluded-pids.ts'
import { abortableSleep, clearOrsusAway, type OrsusWindowOptions, type RequestOrsusStepAside } from '../step-aside.ts'
import { describeLinuxSessionNotice, type LinuxDegradedNotice } from './session-type.ts'
import {
  encodeAndCacheCapturedFrame,
  findDisplayUnderPointer,
  normalizeTargetInspection,
  notifyListenersSafely,
  resolveOverlayHideBudgetMs,
  withHiddenOverlays,
  type LinuxOverlayVisibilityController,
  type LinuxRawCapturedFrame,
  type OverlayHideTiming,
} from './shared.ts'

/** Overlay, clock, and diagnostic overrides accepted by both Linux drivers. */
export interface LinuxDriverTuningOptions extends OrsusWindowOptions {
  /** Desktop-shell hook hiding and restoring Orsus overlays around each capture frame. */
  readonly overlayVisibilityController?: LinuxOverlayVisibilityController | undefined
  /** Hide-to-restore duration warning threshold in milliseconds (default `20` ms). */
  readonly overlayHideBudgetMs?: number | undefined
  /** Optional monotonic millisecond clock used for overlay hide-duration measurement (defaults to `performance.now`). */
  readonly monotonicNowMs?: (() => number) | undefined
  /** Optional epoch millisecond clock used for frame and display-change timestamps (defaults to `Date.now`). */
  readonly epochNowMs?: (() => number) | undefined
  /** Optional callback receiving hide-to-restore timing diagnostics after every capture with an overlay controller. */
  readonly onOverlayHideTiming?: ((timing: OverlayHideTiming) => void) | undefined
}

/** Base of the Linux host-screen drivers; each display protocol supplies sessions and input delivery. */
export abstract class LinuxScreenDriverBase<
  Protocol extends 'x11' | 'wayland' = 'x11' | 'wayland',
  Target extends Parameters<typeof normalizeTargetInspection>[0] = Parameters<typeof normalizeTargetInspection>[0],
> {
  /** Operating system served by this driver. */
  readonly platform = 'linux' as const
  /** Display protocol served by this driver. */
  readonly sessionType: Protocol
  /** Capability notice of the display protocol, with the limitations of a degraded one. */
  readonly degradedNotice: LinuxDegradedNotice
  protected readonly config: ResolvedConfig
  protected readonly log: ((message: string) => void) | undefined
  protected readonly frameCache: HostScreenFrameCache
  protected readonly lifetime = new AbortController()
  protected readonly displayChangeListeners = new Set<DisplayChangeHandler>()
  protected readonly heldButtons = new Set<CuaMouseButton>()
  protected readonly heldModifiers = new Set<number>()
  protected disposed = false

  private readonly overlayController: LinuxOverlayVisibilityController | undefined
  private readonly overlayHideBudgetMs: number
  private readonly monotonicNowMs: () => number
  private readonly epochNowMs: () => number
  private readonly onOverlayHideTiming: ((timing: OverlayHideTiming) => void) | undefined
  private readonly resolveExcludedPids: (() => readonly number[]) | undefined
  private readonly requestStepAside: RequestOrsusStepAside | undefined
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private reconfigurationCount = 0
  private unsubDisplaySource: (() => void) | undefined
  private _lastOverlayHideTiming: OverlayHideTiming | undefined

  constructor(sessionType: Protocol, config: ResolvedConfig, options: LinuxDriverTuningOptions) {
    this.sessionType = sessionType
    this.degradedNotice = describeLinuxSessionNotice(sessionType)
    this.config = config
    this.overlayController = options.overlayVisibilityController
    this.overlayHideBudgetMs = resolveOverlayHideBudgetMs(options.overlayHideBudgetMs)
    this.monotonicNowMs = options.monotonicNowMs ?? (() => performance.now())
    this.epochNowMs = options.epochNowMs ?? (() => Date.now())
    this.onOverlayHideTiming = options.onOverlayHideTiming
    this.resolveExcludedPids = options.resolveExcludedPids
    this.requestStepAside = options.requestStepAside
    this.sleep = options.sleep ?? ((ms, signal) => abortableSleep(systemClock, ms, signal))
    this.log = options.log
    this.frameCache = new HostScreenFrameCache(
      config.maxCachedFrames,
      config.captureFormat,
      config.captureQuality,
    )
  }

  /** Display protocol named in the disposed-driver error. */
  protected abstract readonly protocolName: 'X11' | 'Wayland'

  /** Native backend of the display protocol; the base uses its hit testing. */
  protected abstract readonly backend: {
    inspectTargetAt(
      x: number,
      y: number,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<Target>
  }

  /**
   * List the connected displays.
   * @param signal - cancels the request.
   * @returns the displays in the order the display protocol reports them.
   */
  abstract listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>

  /** Global pointer position; `undefined` when the protocol does not expose it to clients. */
  protected abstract readPointerPosition(signal: AbortSignal): Promise<Parameters<typeof findDisplayUnderPointer>[1]>

  protected abstract resolveDisplayAsync(displayId: DisplayId | undefined, signal: AbortSignal): Promise<DisplayInfo>

  /** Hide-to-restore duration measurement recorded for the most recent display capture, if any. */
  get lastOverlayHideTiming(): OverlayHideTiming | undefined {
    return this._lastOverlayHideTiming
  }

  /**
   * Find the display holding the pointer.
   * @param signal - cancels the request.
   * @returns the display, or `undefined` when the protocol hides the pointer position.
   */
  async displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined> {
    const combined = this.requireActiveSignal(signal)
    const [displays, pointer] = await Promise.all([this.listDisplays(combined), this.readPointerPosition(combined)])
    combined.throwIfAborted()
    return findDisplayUnderPointer(displays, pointer)
  }

  /**
   * Name the application window at a position.
   * @param x - horizontal position on the display.
   * @param y - vertical position on the display.
   * @param displayId - display to look at; the default display when absent.
   * @param signal - cancels the request.
   * @returns the window and application found there.
   */
  async inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection> {
    const combined = this.requireActiveSignal(signal)
    const display = await this.resolveDisplayAsync(displayId, combined)
    const raw = await this.backend.inspectTargetAt(x, y, display, combined)
    combined.throwIfAborted()
    return this.describeInspectedTarget(raw, display.id)
  }

  /**
   * Turn the backend result of {@link inspectTarget} into the reported inspection.
   * @param raw - target found by the backend.
   * @param displayId - display that was inspected.
   * @returns the inspection given to the caller.
   */
  protected describeInspectedTarget(raw: Target, displayId: DisplayId): HostScreenTargetInspection {
    return normalizeTargetInspection(raw, displayId)
  }

  /**
   * Ask Orsus to make room when it stands at the target, and look again.
   * @param target - what is there now.
   * @param inspect - looks at the same place again.
   * @param signal - cancels the wait.
   * @returns the target behind Orsus, or `target` when Orsus stays there.
   */
  protected async targetWithoutOrsus(
    target: Target,
    inspect: () => Promise<Target | undefined>,
    signal: AbortSignal,
  ): Promise<Target> {
    if (!this.isOrsusPid(target.app.pid)) return target
    let current = target
    await clearOrsusAway({
      request: this.requestStepAside,
      isClear: async () => {
        current = await inspect() ?? current
        signal.throwIfAborted()
        return !this.isOrsusPid(current.app.pid)
      },
      waitMs: this.config.windowProtectionWaitMs,
      sleep: this.sleep,
      signal,
    })
    return current
  }

  /**
   * Look at the target of an action and ask Orsus to make room when it stands there.
   * @param inspect - looks at the target.
   * @param signal - cancels the look and the wait.
   * @returns the target behind Orsus, or Orsus itself when it stays there.
   */
  protected async inspectWithoutOrsus(inspect: () => Promise<Target>, signal: AbortSignal): Promise<Target> {
    const target = await inspect()
    signal.throwIfAborted()
    return await this.targetWithoutOrsus(target, inspect, signal)
  }

  protected isOrsusPid(pid: number | undefined): boolean {
    if (pid === undefined) return false
    const pids = new Set<number>([
      process.pid,
      ...(this.config.orsusProcessPids ?? []),
      ...(this.resolveExcludedPids?.() ?? []),
    ])
    addExcludedPidsFromEnvironment(pids)
    return pids.has(pid)
  }

  protected requireActiveSignal(signal?: AbortSignal): AbortSignal {
    if (this.disposed) {
      throw new HostScreenDriverError('HELPER_CRASHED', `Linux ${this.protocolName} host-screen driver has been disposed.`)
    }
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    combined.throwIfAborted()
    return combined
  }

  /** Run one frame grab with the Orsus overlays hidden, restoring them whether or not it succeeds. */
  protected async captureWithoutOverlays(
    displayId: DisplayId,
    signal: AbortSignal,
    capture: () => Promise<LinuxRawCapturedFrame>,
  ): Promise<{ readonly value: LinuxRawCapturedFrame; readonly hiddenWindowCount: number }> {
    const captured = await withHiddenOverlays({
      controller: this.overlayController,
      displayId,
      budgetMs: this.overlayHideBudgetMs,
      nowMs: this.monotonicNowMs,
      signal,
      onTiming: this.onOverlayHideTiming,
      log: this.log,
      capture,
    })
    this._lastOverlayHideTiming = captured.timing
    return captured
  }

  /** Encode a grabbed frame and keep it for later crops. */
  protected async encodeCapture(
    display: DisplayInfo,
    captured: { readonly value: LinuxRawCapturedFrame; readonly hiddenWindowCount: number },
    options: DriverCaptureOptions,
    signal: AbortSignal,
  ): Promise<DriverCaptureResult> {
    return await encodeAndCacheCapturedFrame({
      display,
      raw: captured.value,
      options: { ...options, signal },
      config: this.config,
      frameCache: this.frameCache,
      excludedWindowCount: captured.hiddenWindowCount,
      nowEpochMs: this.epochNowMs,
    })
  }

  /**
   * Cut a region out of the last frame captured from a display.
   * @param displayId - display the frame came from; the most recent frame when absent.
   * @param rect - region to cut.
   * @param options - encoding choices and cancellation.
   * @returns the encoded region.
   */
  async cropLastFrame(
    displayId: DisplayId | undefined,
    rect: CropRect,
    options: CropFrameOptions = {},
  ): Promise<EncodedCrop> {
    const signal = this.requireActiveSignal(options.signal)
    this.requireCaptureGrant()
    const key = displayId === undefined ? '' : String(displayId)
    return await this.frameCache.crop(key, rect, { ...options, signal })
  }

  /** Throw when the grant under which the cached frames were captured has been withdrawn; X11 capture needs no grant. */
  protected requireCaptureGrant(): void {}

  /**
   * Release every button and modifier the driver still holds.
   * @param signal - cancels the request.
   * @returns the inputs that were released.
   */
  async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    return await this.releaseTrackedInputs(this.requireActiveSignal(signal))
  }

  /** Release every held button and modifier through the display protocol. */
  protected abstract releaseTrackedInputs(signal: AbortSignal): Promise<ReleasedHeldInputs>

  /** Release held buttons, then held modifiers; an input stays tracked until its release succeeds. */
  protected async releaseHeld(
    releaseButton: (button: CuaMouseButton) => Promise<void>,
    releaseKeysym: (keysym: number) => Promise<void>,
  ): Promise<ReleasedHeldInputs> {
    const buttons = [...this.heldButtons].sort()
    const modifiers = [...this.heldModifiers].sort((a, b) => a - b)
    const releasedButtons: string[] = []
    const releasedModifiers: number[] = []
    for (const button of buttons) {
      await releaseButton(button)
      this.heldButtons.delete(button)
      releasedButtons.push(button)
    }
    for (const keysym of modifiers) {
      await releaseKeysym(keysym)
      this.heldModifiers.delete(keysym)
      releasedModifiers.push(keysym)
    }
    return { releasedButtons, releasedModifiers }
  }

  /**
   * Add a display-change subscriber; the native source is attached while at least one subscriber remains.
   * @param handler - receives each change.
   * @returns a function that removes the subscriber.
   */
  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void {
    if (this.disposed) {
      return () => {}
    }
    this.displayChangeListeners.add(handler)
    this.unsubDisplaySource ??= this.attachDisplaySource()
    let removed = false
    return () => {
      if (removed) return
      removed = true
      this.displayChangeListeners.delete(handler)
      if (this.displayChangeListeners.size === 0) this.detachDisplaySource()
    }
  }

  /** Subscribe to native display changes; returns the disposer, or `undefined` when the protocol reports none. */
  protected abstract attachDisplaySource(): (() => void) | undefined

  protected detachDisplaySource(): void {
    const unsub = this.unsubDisplaySource
    if (unsub === undefined) return
    this.unsubDisplaySource = undefined
    unsub()
  }

  /** Deliver a changed display layout to subscribers with a running reconfiguration count. */
  protected emitDisplayChange(displays: readonly DisplayInfo[], source: string): void {
    this.reconfigurationCount += 1
    const event: DisplayChangeEvent = {
      count: this.reconfigurationCount,
      displays: [...displays],
      changedAt: this.epochNowMs(),
    }
    notifyListenersSafely(this.displayChangeListeners, event, source, this.log)
  }
}
