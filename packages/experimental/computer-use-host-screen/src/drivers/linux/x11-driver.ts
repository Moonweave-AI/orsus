/**
 * Full-capability Linux X11 {@link HostScreenDriver}:
 * - RandR display enumeration (`listDisplays`, `displayUnderPointer`, `RRScreenChangeNotify`)
 * - Overlay hide-capture-restore (`<= 20 ms` budget with guaranteed `finally` restore) + `HostScreenFrameCache` zero-recapture crops
 * - 3-tier input dispatch: Tier 1 AT-SPI2 -> Tier 2 `XSendEvent` -> Tier 3 `XTest` with held-input release
 * - XInput2 `XI_Raw*` person-input monitor filtering virtual `XTEST` pointer/keyboard slave device IDs
 * - Pre-dispatch AT-SPI2 `password-text` / `ROLE_PASSWORD_TEXT` secure-field refusal
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/x11-driver
 */

import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import type { DisplayId, DisplayInfo, PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
/* jscpd:ignore-start -- The X11 and Wayland drivers implement one driver interface and import the same types. */
import type { ResolvedConfig } from '../../config.ts'
import {
  HostScreenDriverError,
  type DriverCaptureOptions,
  type DriverCaptureResult,
  type DriverDispatchOptions,
  type DriverInputAction,
  type DriverInputReceipt,
  type HostScreenCapabilities,
  type HostScreenDriver,
  type HostScreenPermissions,
  type HostScreenTargetInspection,
  type PersonInputHandler,
  type ReleasedHeldInputs,
} from '../../types.ts'
import { LinuxScreenDriverBase, type LinuxDriverTuningOptions } from './driver-base.ts'
/* jscpd:ignore-end */
import {
  assertNotSecureField,
  canAttemptAtSpiTier1,
  modifierKeysym,
  normalizeTargetInspection,
  notifyListenersSafely,
  resolveTargetDisplay,
  targetCoordinatesOf,
  X11_MODIFIER_KEYSYMS,
  type LinuxRawCapturedFrame,
} from './shared.ts'

/** Static capabilities supported by the full Linux X11 host-screen driver. */
export const X11_HOST_SCREEN_CAPABILITIES: HostScreenCapabilities = Object.freeze({
  platform: 'linux',
  fullDisplay: true,
  supportsCaptureExclusion: false,
  supportsSyntheticEventTagging: true,
  supportsPersonInputMonitor: true,
  supportsSecureFieldDetection: true,
  supportsNativeCrop: true,
  supportedTiers: [1, 2, 3] as const,
})

/** XInput2 device descriptor returned by `XIQueryDevice` (used to identify virtual XTEST slaves). */
export interface XInput2DeviceInfo {
  /** Numeric XInput2 device identifier (`deviceid` / `sourceid`). */
  readonly deviceId: number
  /** X11 device name (for example `'Virtual core XTEST pointer'` or `'Logitech USB Mouse'`). */
  readonly name: string
  /** XInput2 hierarchy role of this device. */
  readonly use: 'master-pointer' | 'master-keyboard' | 'slave-pointer' | 'slave-keyboard' | 'floating-slave'
  /** Optional explicit XTEST virtual-device flag when pre-classified by the native backend. */
  readonly isXTest?: boolean | undefined
}

/** Raw XInput2 event delivered by the X11 root monitor (`XI_Raw*` opcodes). */
export type XInput2RawEvent =
  | {
    readonly type: 'XI_RawMotion'
    /** Source XInput2 slave device ID (`sourceid`). */
    readonly deviceId: number
    /** Horizontal raw pointer delta in logical pixels. */
    readonly dx: number
    /** Vertical raw pointer delta in logical pixels. */
    readonly dy: number
    /** Optional absolute root X coordinate when available. */
    readonly x?: number | undefined
    /** Optional absolute root Y coordinate when available. */
    readonly y?: number | undefined
  }
  | {
    readonly type: 'XI_RawButtonPress' | 'XI_RawButtonRelease'
    /** Source XInput2 slave device ID (`sourceid`). */
    readonly deviceId: number
    /** X11 button number (`1` left, `2` middle, `3` right; scroll buttons `4..7` ignored as button presses). */
    readonly button: number
    /** Optional absolute root X coordinate when available. */
    readonly x?: number | undefined
    /** Optional absolute root Y coordinate when available. */
    readonly y?: number | undefined
  }
  | {
    readonly type: 'XI_RawKeyPress' | 'XI_RawKeyRelease'
    /** Source XInput2 slave device ID (`sourceid`). */
    readonly deviceId: number
    /** X11 hardware keycode. */
    readonly keycode: number
    /** Platform-neutral key identifier (for example `'Escape'`, `'a'`, `'Return'`). */
    readonly key: string
  }

/** Extended target inspection returned by {@link X11NativeBackend} including X11 window routing metadata. */
export interface X11TargetInfo extends Omit<HostScreenTargetInspection, 'windowId'> {
  /** Target X11 window identifier (`Window`) used for Tier-2 `XSendEvent` delivery when available. */
  readonly windowId?: number | undefined
  /** Optional hint indicating whether the target window is known to reject `XSendEvent`. */
  readonly acceptsXSendEvent?: boolean | undefined
  /** Optional AT-SPI2 accessible element identifier used by Tier-1 semantic actions. */
  readonly atspiElementId?: string | undefined
}

/**
 * Injectable native X11 / RandR / AT-SPI2 / XSendEvent / XTest / XInput2 backend seam
 * enabling both live Linux execution and deterministic cross-platform tests.
 */
export interface X11NativeBackend {
  /**
   * Enumerate active displays from X11 RandR.
   * @param signal - optional cancellation signal.
   * @returns list of attached displays with bounds and scale factors.
   */
  listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>
  /**
   * Query current global pointer coordinates on the X11 root window.
   * @param signal - optional cancellation signal.
   * @returns global pointer coordinates, or `undefined` when unavailable.
   */
  getPointerPosition(signal?: AbortSignal): Promise<{ readonly x: number; readonly y: number } | undefined>
  /**
   * Capture a full-resolution frame of `display` via `XShm` / `XGetImage`.
   * @param display - target display geometry.
   * @param signal - optional cancellation signal.
   * @returns full-resolution captured frame bytes and pixel dimensions.
   */
  captureDisplayFrame(display: DisplayInfo, signal?: AbortSignal): Promise<LinuxRawCapturedFrame>
  /**
   * Inspect target application, AT-SPI2 role/bounds/secure-field status, and X11 window ID at display-local `(x, y)`.
   * @param x - display-local horizontal coordinate in logical points.
   * @param y - display-local vertical coordinate in logical points.
   * @param display - target display metadata.
   * @param signal - optional cancellation signal.
   * @returns inspected target metadata and optional X11 window ID.
   */
  inspectTargetAt(x: number, y: number, display: DisplayInfo, signal?: AbortSignal): Promise<X11TargetInfo>
  /**
   * Inspect the currently focused AT-SPI2 element and owning X11 window prior to keyboard dispatch.
   * @param signal - optional cancellation signal.
   * @returns focused target metadata, or `undefined` when no element is focused.
   */
  inspectFocusedTarget(signal?: AbortSignal): Promise<X11TargetInfo | undefined>
  /**
   * Activate `windowId` when focus was temporarily on an Orsus window, verifying `expectedPid` when supplied.
   * @param windowId - X11 window identifier to activate.
   * @param expectedPid - optional expected owning process ID.
   * @param signal - optional cancellation signal.
   * @returns `true` when the window still belongs to `expectedPid` and became active.
   */
  activateWindow?(windowId: number, expectedPid?: number, signal?: AbortSignal): Promise<boolean>
  /**
   * Attempt Tier-1 AT-SPI2 semantic execution (`doAction` / `EditableText.setTextContents`) without moving the pointer.
   * @param target - inspected AT-SPI2 target metadata, if resolved.
   * @param action - input operation to execute.
   * @param display - target display metadata.
   * @param signal - optional cancellation signal.
   * @returns `true` when AT-SPI2 handled the action; `false` to fall through to Tier 2.
   */
  tryAtSpiAction(
    target: X11TargetInfo | undefined,
    action: DriverInputAction,
    display: DisplayInfo,
    signal?: AbortSignal,
  ): Promise<boolean>
  /**
   * Attempt Tier-2 `XSendEvent` delivery directly to `windowId` without moving the global pointer.
   * @param windowId - target X11 window identifier.
   * @param action - input operation to deliver.
   * @param display - target display metadata.
   * @param signal - optional cancellation signal.
   * @returns `true` when accepted by the target window; `false` to fall through to Tier 3 `XTest`.
   */
  tryXSendEvent(
    windowId: number,
    action: DriverInputAction,
    display: DisplayInfo,
    signal?: AbortSignal,
  ): Promise<boolean>
  /**
   * Move the X11 pointer via `XTestFakeMotionEvent` to root screen coordinates `(screenX, screenY)`.
   * @param screenX - X11 root horizontal coordinate.
   * @param screenY - X11 root vertical coordinate.
   * @param signal - optional cancellation signal.
   */
  xtestMotion(screenX: number, screenY: number, signal?: AbortSignal): Promise<void>
  /**
   * Press or release a mouse button via `XTestFakeButtonEvent`.
   * @param button - mouse button to actuate.
   * @param pressed - `true` for button press, `false` for release.
   * @param signal - optional cancellation signal.
   */
  xtestButton(button: CuaMouseButton, pressed: boolean, signal?: AbortSignal): Promise<void>
  /**
   * Press or release a key identified by X11 keysym via `XTestFakeKeyEvent`.
   * @param keysym - X11 keysym numeric code (for example `0xffe1` for `Shift_L`).
   * @param pressed - `true` for key down, `false` for key up.
   * @param signal - optional cancellation signal.
   */
  xtestKey(keysym: number, pressed: boolean, signal?: AbortSignal): Promise<void>
  /**
   * Press or release a named key (for example `'Return'`, `'Escape'`, `'a'`) via `XTestFakeKeyEvent`.
   * @param key - platform-neutral key identifier.
   * @param pressed - `true` for key down, `false` for key up.
   * @param signal - optional cancellation signal.
   */
  xtestKeyName(key: string, pressed: boolean, signal?: AbortSignal): Promise<void>
  /**
   * Type a UTF-8 string via XTest key synthesis.
   * @param text - text to synthesize.
   * @param signal - optional cancellation signal.
   */
  xtestTypeText(text: string, signal?: AbortSignal): Promise<void>
  /**
   * Scroll horizontally/vertically at root coordinates `(screenX, screenY)` via XTest wheel buttons (`4..7`).
   * @param screenX - X11 root horizontal coordinate.
   * @param screenY - X11 root vertical coordinate.
   * @param deltaLinesX - horizontal scroll lines (positive right, negative left).
   * @param deltaLinesY - vertical scroll lines (positive up, negative down).
   * @param signal - optional cancellation signal.
   */
  xtestScroll(
    screenX: number,
    screenY: number,
    deltaLinesX: number,
    deltaLinesY: number,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Query XInput2 devices (`XIQueryDevice`) to discover virtual XTEST pointer and keyboard slave device IDs.
   * @param signal - optional cancellation signal.
   * @returns list of XInput2 device descriptors.
   */
  queryXInput2Devices(signal?: AbortSignal): Promise<readonly XInput2DeviceInfo[]>
  /**
   * Optional synchronous cache of known XTEST virtual slave device IDs for immediate filtering on subscribe.
   * @returns known XTEST device IDs.
   */
  getXTestDeviceIds?(): readonly number[]
  /**
   * Optional synchronous predicate reporting whether `deviceId` belongs to a virtual XTEST slave device.
   * @param deviceId - XInput2 source device ID.
   * @returns `true` when `deviceId` is a virtual XTEST device.
   */
  isXTestDevice?(deviceId: number): boolean
  /**
   * Subscribe to raw XInput2 root events (`XI_RawMotion`, `XI_RawButtonPress/Release`, `XI_RawKeyPress/Release`).
   * @param handler - callback receiving each raw XInput2 event.
   * @returns idempotent unsubscribe function.
   */
  subscribeXInput2RawEvents(handler: (event: XInput2RawEvent) => void): () => void
  /**
   * Subscribe to X11 RandR `RRScreenChangeNotify` topology and resolution changes.
   * @param handler - callback receiving the updated display list.
   * @returns idempotent unsubscribe function.
   */
  subscribeRandRScreenChanges(handler: (displays: readonly DisplayInfo[]) => void): () => void
  /**
   * Check X11 display connectivity, AT-SPI2 availability, XInput2 availability, and session lock state.
   * @param signal - optional cancellation signal.
   * @returns permission and availability flags.
   */
  checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions>
  /**
   * Close all native X11 / AT-SPI2 / XInput2 connections and await child quiescence.
   * @returns completion after cleanup settles.
   */
  dispose(): Promise<void>
}

/** Explicit dependencies and tuning overrides for {@link LinuxX11HostScreenDriver}. */
export interface LinuxX11DriverOptions extends LinuxDriverTuningOptions {
  /** Native X11 backend implementation (live adapter or deterministic test fake). */
  readonly backend: X11NativeBackend
  /** Optional pre-seeded virtual XTEST slave device IDs ignored immediately by the XInput2 monitor. */
  readonly xtestDeviceIds?: readonly number[] | undefined
}

const XTEST_DEVICE_NAME_PATTERN = /\bXTEST\b/i

/**
 * Determine whether an {@link XInput2DeviceInfo} descriptor represents a virtual XTEST slave device
 * whose raw events originate from synthetic Tier-3 `XTest` calls rather than physical hardware.
 * @param device - XInput2 device descriptor returned by `XIQueryDevice`.
 * @returns `true` when `device` is an XTEST virtual pointer or keyboard slave.
 */
export function isXTestDeviceInfo(device: XInput2DeviceInfo): boolean {
  return device.isXTest === true || XTEST_DEVICE_NAME_PATTERN.test(device.name)
}

function mapX11ButtonNumber(button: number): 'left' | 'right' | 'middle' | undefined {
  if (button === 1) return 'left'
  if (button === 2) return 'middle'
  if (button === 3) return 'right'
  return undefined
}

function toX11PersonInput(event: XInput2RawEvent): PersonInput | undefined {
  switch (event.type) {
    case 'XI_RawMotion':
      return {
        kind: 'pointer-move',
        dx: event.dx,
        dy: event.dy,
        ...(event.x === undefined ? {} : { x: event.x }),
        ...(event.y === undefined ? {} : { y: event.y }),
      }
    case 'XI_RawButtonPress':
    case 'XI_RawButtonRelease': {
      const mapped = mapX11ButtonNumber(event.button)
      if (mapped === undefined) return undefined
      return {
        kind: 'pointer-button',
        button: mapped,
        pressed: event.type === 'XI_RawButtonPress',
        ...(event.x === undefined ? {} : { x: event.x }),
        ...(event.y === undefined ? {} : { y: event.y }),
      }
    }
    case 'XI_RawKeyPress':
      return {
        kind: 'key',
        key: event.key,
        pressed: true,
      }
    case 'XI_RawKeyRelease':
      return {
        kind: 'key',
        key: event.key,
        pressed: false,
      }
    default:
      return assertNever(event, 'toX11PersonInput')
  }
}

/**
 * Full-capability Linux X11 {@link HostScreenDriver} built over RandR, overlay hide-capture-restore,
 * AT-SPI2 / `XSendEvent` / `XTest` 3-tier input, and XInput2 raw monitoring with virtual XTEST filtering.
 */
export class LinuxX11HostScreenDriver extends LinuxScreenDriverBase<'x11', X11TargetInfo> implements HostScreenDriver {
  protected readonly protocolName = 'X11' as const
  readonly capabilities = X11_HOST_SCREEN_CAPABILITIES

  protected readonly backend: X11NativeBackend
  private readonly personListeners = new Set<PersonInputHandler>()
  private readonly _xtestDeviceIds = new Set<number>()
  private xtestDevicesLoaded = false
  private xtestDevicesInFlight: Promise<ReadonlySet<number>> | undefined
  private unsubXInput2: (() => void) | undefined
  private _ignoredXTestEventCount = 0
  private lastTarget: X11TargetInfo | undefined
  private lastNonOrsusTarget: X11TargetInfo | undefined

  /**
   * @param config - validated host-screen plugin configuration.
   * @param options - injected X11 native backend, overlay visibility hook, and clock/timing options.
   */
  constructor(config: ResolvedConfig, options: LinuxX11DriverOptions) {
    super('x11', config, options)
    this.backend = options.backend
    if (options.xtestDeviceIds !== undefined) {
      for (const id of options.xtestDeviceIds) {
        this._xtestDeviceIds.add(id)
      }
      this.xtestDevicesLoaded = true
    }
    const syncIds = this.backend.getXTestDeviceIds?.()
    if (syncIds !== undefined) {
      for (const id of syncIds) {
        this._xtestDeviceIds.add(id)
      }
    }
  }

  /** Known virtual XTEST pointer and keyboard slave device IDs filtered out by the XInput2 monitor. */
  get xtestDeviceIds(): ReadonlySet<number> {
    return this._xtestDeviceIds
  }

  /** Number of XInput2 raw events ignored because their source device was a virtual XTEST slave. */
  get ignoredXTestEventCount(): number {
    return this._ignoredXTestEventCount
  }

  /**
   * Check whether an XInput2 source device ID belongs to a virtual XTEST pointer or keyboard slave.
   * @param deviceId - numeric XInput2 device identifier (`sourceid`).
   * @returns `true` when events from `deviceId` must be ignored as synthetic XTest output.
   */
  isXTestDevice(deviceId: number): boolean {
    return this._xtestDeviceIds.has(deviceId) || (this.backend.isXTestDevice?.(deviceId) ?? false)
  }

  /**
   * Query `XIQueryDevice` through the X11 backend and refresh the cached set of virtual XTEST slave device IDs.
   * @param signal - optional cancellation signal.
   * @returns updated read-only set of virtual XTEST slave device IDs.
   */
  async refreshXTestDevices(signal?: AbortSignal): Promise<ReadonlySet<number>> {
    const combined = this.requireActiveSignal(signal)
    const devices = await this.backend.queryXInput2Devices(combined)
    combined.throwIfAborted()
    this._xtestDeviceIds.clear()
    for (const device of devices) {
      if (isXTestDeviceInfo(device)) {
        this._xtestDeviceIds.add(device.deviceId)
      }
    }
    const syncIds = this.backend.getXTestDeviceIds?.()
    if (syncIds !== undefined) {
      for (const id of syncIds) {
        this._xtestDeviceIds.add(id)
      }
    }
    this.xtestDevicesLoaded = true
    return this._xtestDeviceIds
  }

  async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
    const combined = this.requireActiveSignal(signal)
    return [...(await this.backend.listDisplays(combined))]
  }

  protected readPointerPosition(signal: AbortSignal): ReturnType<X11NativeBackend['getPointerPosition']> {
    return this.backend.getPointerPosition(signal)
  }

  async captureDisplay(options: DriverCaptureOptions = {}): Promise<DriverCaptureResult> {
    const combined = this.requireActiveSignal(options.signal)
    const displays = await this.backend.listDisplays(combined)
    const pointer = options.displayId === undefined ? await this.backend.getPointerPosition(combined) : undefined
    combined.throwIfAborted()
    const display = resolveTargetDisplay(displays, options.displayId, pointer)

    const captured = await this.captureWithoutOverlays(
      display.id,
      combined,
      () => this.backend.captureDisplayFrame(display, combined),
    )

    return await this.encodeCapture(display, captured, options, combined)
  }

  private toInspection(raw: X11TargetInfo, displayId: DisplayId): HostScreenTargetInspection {
    const normalized = normalizeTargetInspection(
      {
        ...raw,
        ...(raw.windowId === undefined ? {} : { windowId: raw.windowId }),
      },
      displayId,
    )
    return normalized
  }

  private rememberNonOrsusTarget(raw: X11TargetInfo | undefined): void {
    if (raw === undefined || this.isOrsusPid(raw.app.pid)) return
    if (raw.windowId === undefined && raw.app.pid === undefined) return
    this.lastNonOrsusTarget = raw
  }

  private async restoreFromOrsusFocus(signal: AbortSignal): Promise<X11TargetInfo> {
    const candidate = this.lastTarget ?? this.lastNonOrsusTarget
    if (candidate === undefined) {
      throw new HostScreenDriverError(
        'ORSUS_WINDOW',
        'Focus is on an Orsus window, which the agent never operates. Select another window first.',
      )
    }
    if (candidate.windowId === undefined || this.backend.activateWindow === undefined) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    const activated = await this.backend.activateWindow(candidate.windowId, candidate.app.pid, signal)
    signal.throwIfAborted()
    if (!activated) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window closed or changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    const refreshed = await this.backend.inspectFocusedTarget(signal)
    signal.throwIfAborted()
    if (
      refreshed === undefined
      || this.isOrsusPid(refreshed.app.pid)
      || (refreshed.windowId !== undefined && refreshed.windowId !== candidate.windowId)
      || (candidate.app.pid !== undefined && refreshed.app.pid !== undefined && refreshed.app.pid !== candidate.app.pid)
    ) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    return refreshed
  }

  /**
   * Remember a target outside Orsus and report it with its X11 window fields.
   * @param raw - target found by the backend.
   * @param displayId - display that was inspected.
   * @returns the inspection given to the caller.
   */
  protected override describeInspectedTarget(raw: X11TargetInfo, displayId: DisplayId): HostScreenTargetInspection {
    this.rememberNonOrsusTarget(raw)
    return this.toInspection(raw, displayId)
  }

  async inspectFocusedTarget(displayId?: DisplayId, signal?: AbortSignal): Promise<HostScreenTargetInspection | undefined> {
    const combined = this.requireActiveSignal(signal)
    const remembered = this.config.preserveUserFocus ? this.lastTarget : undefined
    let target = remembered?.windowId !== undefined ? remembered : await this.backend.inspectFocusedTarget(combined)
    const hasEarlierTarget = this.lastTarget !== undefined || this.lastNonOrsusTarget !== undefined
    if (target !== undefined && hasEarlierTarget && this.isOrsusPid(target.app.pid)) {
      target = await this.restoreFromOrsusFocus(combined)
    } else {
      this.rememberNonOrsusTarget(target)
    }
    if (target === undefined) return undefined
    const id = displayId ?? (await this.resolveDisplayAsync(undefined, combined)).id
    combined.throwIfAborted()
    return this.toInspection(target, id)
  }

  async dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
    _options?: DriverDispatchOptions,
  ): Promise<DriverInputReceipt> {
    const combined = this.requireActiveSignal(signal)
    const display = await this.resolveDisplayAsync(displayId, combined)

    const point = targetCoordinatesOf(action)
    let target: X11TargetInfo | undefined
    if (point !== undefined) {
      target = await this.backend.inspectTargetAt(point.x, point.y, display, combined)
      combined.throwIfAborted()
      if (this.isOrsusPid(target.app.pid)) {
        throw new HostScreenDriverError(
          'ORSUS_WINDOW',
          'This point is on an Orsus window, which the agent never operates. Work in another window.',
        )
      }
      this.rememberNonOrsusTarget(target)
    }

    const remembered = point === undefined && this.config.preserveUserFocus ? this.lastTarget : undefined
    let focused: X11TargetInfo | undefined
    let focusedQueried = false
    const readFocused = async (): Promise<X11TargetInfo | undefined> => {
      if (!focusedQueried) {
        focusedQueried = true
        focused = await this.backend.inspectFocusedTarget(combined)
        combined.throwIfAborted()
        if (focused !== undefined && this.isOrsusPid(focused.app.pid)) {
          focused = await this.restoreFromOrsusFocus(combined)
        } else {
          this.rememberNonOrsusTarget(focused)
        }
      }
      return focused
    }

    if (action.kind === 'typeText' || action.kind === 'setValue') {
      const candidate = target ?? remembered
      if (candidate !== undefined) {
        assertNotSecureField(this.toInspection(candidate, display.id), action.kind)
      } else {
        const focusTarget = await readFocused()
        if (focusTarget !== undefined) {
          assertNotSecureField(this.toInspection(focusTarget, display.id), action.kind)
        }
      }
    } else if (target === undefined && remembered === undefined && action.kind === 'pressKey') {
      await readFocused()
    }

    const rememberDestination = (): void => {
      if (target !== undefined) {
        this.rememberNonOrsusTarget(target)
        if (this.config.preserveUserFocus && (action.kind === 'click' || action.kind === 'setValue')) {
          this.lastTarget = target
        }
      }
    }
    const effectiveTarget = target ?? remembered ?? focused
    const preferredTier = action.preferredTier

    // Tier 1: AT-SPI2 semantic action without moving the global pointer.
    if ((preferredTier === undefined || preferredTier === 1) && canAttemptAtSpiTier1(action)) {
      const handledByAtSpi = await this.backend.tryAtSpiAction(effectiveTarget, action, display, combined)
      combined.throwIfAborted()
      if (handledByAtSpi) {
        rememberDestination()
        return { dispatched: true, verified: false, tier: 1 }
      }
    }

    // Tier 2: targeted XSendEvent to target X11 window without moving the global pointer.
    if (
      preferredTier !== 3
      && effectiveTarget?.windowId !== undefined
      && effectiveTarget.acceptsXSendEvent !== false
    ) {
      const handledByXSend = await this.backend.tryXSendEvent(effectiveTarget.windowId, action, display, combined)
      combined.throwIfAborted()
      if (handledByXSend) {
        rememberDestination()
        return { dispatched: true, verified: false, tier: 2 }
      }
    }

    // A background window declining targeted input must never redirect it to another application.
    if (remembered?.windowId !== undefined && (action.kind === 'typeText' || action.kind === 'pressKey')) {
      const current = await readFocused()
      const matches = current?.windowId !== undefined
        ? current.windowId === remembered.windowId
        : current?.app.pid !== undefined && current.app.pid === remembered.app.pid
      if (!matches) {
        throw new HostScreenDriverError('FOCUS_MOVED', 'The original keyboard destination is no longer focused. Select it again.')
      }
    } else if (point === undefined && action.kind === 'pressKey') {
      await readFocused()
    }
    if (action.kind === 'typeText' || (action.kind === 'setValue' && point === undefined)) {
      this.requireTextTarget(await readFocused(), display.id, action.kind)
    }

    // Tier 3: XTest global synthesis; ensure XTEST slave device IDs are loaded before posting.
    await this.ensureXTestDevicesLoaded(combined)
    combined.throwIfAborted()
    await this.dispatchXTest(display, action, combined)
    rememberDestination()
    return { dispatched: true, verified: false, tier: 3 }
  }

  subscribePersonInput(handler: PersonInputHandler): () => void {
    if (this.disposed) {
      return () => {}
    }
    this.personListeners.add(handler)
    if (this.unsubXInput2 === undefined) {
      this.seedSyncXTestDevices()
      if (!this.xtestDevicesLoaded) {
        void this.ensureXTestDevicesLoaded(this.lifetime.signal).catch((error: unknown) => {
          if (!this.disposed) {
            this.log?.(
              `[host-screen.linux.x11] failed to query XInput2 devices: ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
          }
        })
      }
      this.unsubXInput2 = this.backend.subscribeXInput2RawEvents((rawEvent) => {
        this.handleXInput2RawEvent(rawEvent)
      })
    }
    let removed = false
    return () => {
      if (removed) return
      removed = true
      this.personListeners.delete(handler)
      if (this.personListeners.size === 0 && this.unsubXInput2 !== undefined) {
        const unsub = this.unsubXInput2
        this.unsubXInput2 = undefined
        unsub()
      }
    }
  }

  protected attachDisplaySource(): () => void {
    return this.backend.subscribeRandRScreenChanges((displays) => {
      this.handleRandRChange(displays)
    })
  }

  async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
    const combined = this.requireActiveSignal(signal)
    return await this.backend.checkPermissions(combined)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort()

    if (this.unsubXInput2 !== undefined) {
      const unsub = this.unsubXInput2
      this.unsubXInput2 = undefined
      unsub()
    }
    this.detachDisplaySource()
    this.personListeners.clear()
    this.displayChangeListeners.clear()
    this.frameCache.clear()
    this.lastTarget = undefined
    this.lastNonOrsusTarget = undefined

    if (this.heldButtons.size > 0 || this.heldModifiers.size > 0) {
      try {
        await this.releaseTrackedInputs(AbortSignal.timeout(this.config.graceMs))
      } catch (error) {
        this.log?.(
          `[host-screen.linux.x11] releaseHeldInputs during dispose failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    await this.backend.dispose()
  }

  protected async resolveDisplayAsync(displayId: DisplayId | undefined, signal: AbortSignal): Promise<DisplayInfo> {
    const displays = await this.backend.listDisplays(signal)
    const pointer = displayId === undefined ? await this.backend.getPointerPosition(signal) : undefined
    signal.throwIfAborted()
    return resolveTargetDisplay(displays, displayId, pointer)
  }

  private seedSyncXTestDevices(): void {
    const syncIds = this.backend.getXTestDeviceIds?.()
    if (syncIds !== undefined) {
      for (const id of syncIds) {
        this._xtestDeviceIds.add(id)
      }
    }
  }

  private ensureXTestDevicesLoaded(signal: AbortSignal): Promise<ReadonlySet<number>> {
    if (this.xtestDevicesLoaded) {
      return Promise.resolve(this._xtestDeviceIds)
    }
    if (this.xtestDevicesInFlight !== undefined) {
      return this.xtestDevicesInFlight
    }
    const loading = this.refreshXTestDevices(signal).finally(() => {
      if (this.xtestDevicesInFlight === loading) {
        this.xtestDevicesInFlight = undefined
      }
    })
    this.xtestDevicesInFlight = loading
    return loading
  }

  private handleXInput2RawEvent(event: XInput2RawEvent): void {
    if (this.disposed) return
    if (this.isXTestDevice(event.deviceId)) {
      this._ignoredXTestEventCount += 1
      return
    }
    const personEvent = toX11PersonInput(event)
    if (personEvent === undefined) return
    notifyListenersSafely(this.personListeners, personEvent, 'linux.x11.person', this.log)
  }

  private handleRandRChange(displays: readonly DisplayInfo[]): void {
    if (this.disposed) return
    this.frameCache.clear()
    this.lastTarget = undefined
    this.lastNonOrsusTarget = undefined
    this.emitDisplayChange(displays, 'linux.x11.randr')
  }

  private requireTextTarget(target: X11TargetInfo | undefined, id: DisplayId, kind: 'typeText' | 'setValue'): void {
    if (target === undefined) {
      throw new HostScreenDriverError('TARGET_UNVERIFIED', 'Cannot verify the focused text field. Enable AT-SPI and focus an editable control.')
    }
    assertNotSecureField(this.toInspection(target, id), kind)
  }

  private async pressModifiers(modifiers: readonly CuaPointerModifier[] | undefined, signal: AbortSignal): Promise<number[]> {
    if (modifiers === undefined || modifiers.length === 0) return []
    const pressed: number[] = []
    for (const mod of modifiers) {
      signal.throwIfAborted()
      const keysym = modifierKeysym(mod)
      await this.backend.xtestKey(keysym, true, signal)
      this.heldModifiers.add(keysym)
      pressed.push(keysym)
    }
    return pressed
  }

  private async releaseModifiers(keysyms: readonly number[], signal: AbortSignal): Promise<void> {
    for (let i = keysyms.length - 1; i >= 0; i -= 1) {
      const keysym = keysyms[i]
      if (keysym === undefined) continue
      signal.throwIfAborted()
      await this.backend.xtestKey(keysym, false, signal)
      this.heldModifiers.delete(keysym)
    }
  }

  private async dispatchXTest(
    display: DisplayInfo,
    action: DriverInputAction,
    signal: AbortSignal,
  ): Promise<void> {
    const restoresPointer = this.config.preserveUserFocus
      && (action.kind === 'click' || action.kind === 'drag' || action.kind === 'scroll')
    const savedPointer = restoresPointer ? await this.backend.getPointerPosition(signal) : undefined
    const restorePointerIfNeeded = async (movedX: number, movedY: number): Promise<void> => {
      if (savedPointer === undefined || signal.aborted) return
      if (savedPointer.x === movedX && savedPointer.y === movedY) return
      await this.backend.xtestMotion(savedPointer.x, savedPointer.y, signal)
    }

    switch (action.kind) {
      case 'click': {
        const button: CuaMouseButton = action.mouseButton ?? 'left'
        const clicks = action.clickCount ?? 1
        const screenX = Math.round(display.bounds.x + action.x)
        const screenY = Math.round(display.bounds.y + action.y)
        const pressedMods = await this.pressModifiers(action.modifiers, signal)
        await this.backend.xtestMotion(screenX, screenY, signal)
        for (let i = 0; i < clicks; i += 1) {
          signal.throwIfAborted()
          await this.backend.xtestButton(button, true, signal)
          this.heldButtons.add(button)
          signal.throwIfAborted()
          await this.backend.xtestButton(button, false, signal)
          this.heldButtons.delete(button)
        }
        await this.releaseModifiers(pressedMods, signal)
        await restorePointerIfNeeded(screenX, screenY)
        return
      }
      case 'drag': {
        const button: CuaMouseButton = action.mouseButton ?? 'left'
        const steps = Math.max(1, action.steps ?? this.config.dragSteps)
        const fromX = display.bounds.x + action.fromX
        const fromY = display.bounds.y + action.fromY
        const toX = display.bounds.x + action.toX
        const toY = display.bounds.y + action.toY
        const pressedMods = await this.pressModifiers(action.modifiers, signal)
        await this.backend.xtestMotion(Math.round(fromX), Math.round(fromY), signal)
        await this.backend.xtestButton(button, true, signal)
        this.heldButtons.add(button)
        for (let step = 1; step <= steps; step += 1) {
          signal.throwIfAborted()
          const t = step / steps
          const nextX = Math.round(fromX + (toX - fromX) * t)
          const nextY = Math.round(fromY + (toY - fromY) * t)
          await this.backend.xtestMotion(nextX, nextY, signal)
        }
        signal.throwIfAborted()
        await this.backend.xtestButton(button, false, signal)
        this.heldButtons.delete(button)
        await this.releaseModifiers(pressedMods, signal)
        await restorePointerIfNeeded(Math.round(toX), Math.round(toY))
        return
      }
      case 'scroll': {
        const screenX = Math.round(display.bounds.x + action.x)
        const screenY = Math.round(display.bounds.y + action.y)
        await this.backend.xtestScroll(screenX, screenY, action.deltaLinesX, action.deltaLinesY, signal)
        await restorePointerIfNeeded(screenX, screenY)
        return
      }
      case 'hover': {
        const screenX = Math.round(display.bounds.x + action.x)
        const screenY = Math.round(display.bounds.y + action.y)
        await this.backend.xtestMotion(screenX, screenY, signal)
        return
      }
      case 'typeText': {
        await this.backend.xtestTypeText(action.text, signal)
        return
      }
      case 'pressKey': {
        const pressedMods = await this.pressModifiers(action.modifiers, signal)
        await this.backend.xtestKeyName(action.key, true, signal)
        await this.backend.xtestKeyName(action.key, false, signal)
        await this.releaseModifiers(pressedMods, signal)
        return
      }
      case 'setValue': {
        if (action.x !== undefined && action.y !== undefined) {
          const screenX = Math.round(display.bounds.x + action.x)
          const screenY = Math.round(display.bounds.y + action.y)
          await this.backend.xtestMotion(screenX, screenY, signal)
          await this.backend.xtestButton('left', true, signal)
          this.heldButtons.add('left')
          await this.backend.xtestButton('left', false, signal)
          this.heldButtons.delete('left')
          const focused = await this.backend.inspectFocusedTarget(signal)
          signal.throwIfAborted()
          this.requireTextTarget(focused, display.id, action.kind)
        }
        await this.backend.xtestKey(X11_MODIFIER_KEYSYMS.control, true, signal)
        this.heldModifiers.add(X11_MODIFIER_KEYSYMS.control)
        await this.backend.xtestKeyName('a', true, signal)
        await this.backend.xtestKeyName('a', false, signal)
        await this.backend.xtestKey(X11_MODIFIER_KEYSYMS.control, false, signal)
        this.heldModifiers.delete(X11_MODIFIER_KEYSYMS.control)
        await this.backend.xtestTypeText(action.value, signal)
        return
      }
      default:
        return assertNever(action, 'LinuxX11HostScreenDriver.dispatchXTest')
    }
  }

  protected releaseTrackedInputs(signal: AbortSignal): Promise<ReleasedHeldInputs> {
    return this.releaseHeld(
      button => this.backend.xtestButton(button, false, signal),
      keysym => this.backend.xtestKey(keysym, false, signal),
    )
  }
}
