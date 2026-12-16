/**
 * Windows `HostScreenDriver` (CU-4):
 * - Windows 10 2004 (build 19041+) verification for `WDA_EXCLUDEFROMCAPTURE` Orsus window exclusion
 *   with automatic restoration of `WDA_NONE` on disposal when previously unset.
 * - Full-resolution DXGI Desktop Duplication / Windows.Graphics.Capture framing with per-monitor DPI
 *   scaling (`GetDpiForMonitor` / 96.0) cached in `HostScreenFrameCache` for zero-recapture crops.
 * - 3-tier input dispatch: Tier 1 UI Automation (`InvokePattern` / `ValuePattern`), Tier 2 targeted
 *   `PostMessageW`, Tier 3 `SendInput` stamped with `dwExtraInfo = BigInt(config.syntheticEventTag)`
 *   plus tracked held mouse buttons and modifier virtual-key codes for `releaseHeldInputs()`.
 * - Pre-dispatch UIA `IsPassword` / `PasswordBox` refusal (`SECURE_FIELD_REFUSED`) and UIPI
 *   elevated-window detection (`PERMISSION_DENIED` / `UIPI_ELEVATED_TARGET`).
 * - `WH_MOUSE_LL` / `WH_KEYBOARD_LL` person-input monitoring filtering self-injected tagged events,
 *   and `WM_DISPLAYCHANGE` / `WM_DPICHANGED` display topology notifications.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/windows
 */

import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import type { DisplayBounds, DisplayId, DisplayInfo, PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import sharp from 'sharp'
import type { ResolvedConfig } from '../../config.ts'
import { encodeImageBuffer, HostScreenFrameCache, mimeTypeForFormat, type EncodedBufferResult } from '../../encode.ts'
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
} from '../../types.ts'
import {
  assessWindowsElevation,
  assertWindowsCaptureExclusionSupported,
  createLiveWin32Backend,
  hwndKey,
  isSyntheticLowLevelHookEvent,
  isWindowsCaptureExclusionSupported,
  isWindowsSecureField,
  keyNameToWin32VirtualKey,
  monitorToDisplayInfo,
  modifierToWin32VirtualKey,
  packWin32ClientPoint,
  WDA_EXCLUDEFROMCAPTURE,
  WDA_NONE,
  WIN32_DEFAULT_DPI,
  WIN32_INPUT_TYPES,
  WIN32_KEYEVENTF,
  WIN32_MESSAGES,
  WIN32_MOUSEEVENTF,
  WIN32_VIRTUAL_KEYS,
  win32VirtualKeyToKeyName,
  type KoffiLoader,
  type Win32KeyboardInputRecord,
  type Win32MouseInputRecord,
  type Win32PostMessage,
  type Win32SendInputRecord,
  type WindowsBuildInfo,
  type WindowsCapturedFrame,
  type WindowsDisplayNotification,
  type WindowsElevationAssessment,
  type WindowsHwnd,
  type WindowsLowLevelHookEvent,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsUiaElementInfo,
} from './win32-backend.ts'

export {
  assessWindowsElevation,
  assertWindowsCaptureExclusionSupported,
  createLiveWin32Backend,
  encodeWin32SendInputBuffer,
  hwndKey,
  isSyntheticLowLevelHookEvent,
  isWindowsCaptureExclusionSupported,
  isWindowsSecureField,
  keyNameToWin32VirtualKey,
  LLKHF_INJECTED,
  LLKHF_LOWER_IL_INJECTED,
  LLMHF_INJECTED,
  LLMHF_LOWER_IL_INJECTED,
  MIN_WIN10_EXCLUDE_CAPTURE_BUILD,
  modifierToWin32VirtualKey,
  monitorToDisplayInfo,
  packWin32ClientPoint,
  parseWindowsBuildFromRelease,
  UIA_IS_PASSWORD_PROPERTY_ID,
  WDA_EXCLUDEFROMCAPTURE,
  WDA_NONE,
  WIN32_DEFAULT_DPI,
  WIN32_INPUT_TYPES,
  WIN32_INTEGRITY_LEVELS,
  WIN32_KEYEVENTF,
  WIN32_MESSAGES,
  WIN32_MOUSEEVENTF,
  WIN32_VIRTUAL_KEYS,
  win32VirtualKeyToKeyName,
  type KoffiLibrary,
  type KoffiLoader,
  type KoffiModule,
  type LiveWin32BackendOptions,
  type Win32KeyboardInputRecord,
  type Win32MouseInputRecord,
  type Win32PostMessage,
  type Win32SendInputRecord,
  type WindowsBuildInfo,
  type WindowsCapturedFrame,
  type WindowsDisplayNotification,
  type WindowsElevationAssessment,
  type WindowsHwnd,
  type WindowsLowLevelHookEvent,
  type WindowsLowLevelKeyboardHookEvent,
  type WindowsLowLevelMouseHookEvent,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsTokenElevation,
  type WindowsUiaElementInfo,
  type WindowsWindowRecord,
} from './win32-backend.ts'

const SYNTHETIC_TAG_PATTERN = /^0x[0-9a-fA-F]{1,16}$/
const WIN32_ABSOLUTE_MAX = 65535
const VK_A = 0x41

/** Static capabilities supported by the Windows native host-screen driver on Windows 10 2004+ (build 19041+). */
export const WINDOWS_HOST_SCREEN_CAPABILITIES: HostScreenCapabilities = Object.freeze({
  platform: 'windows',
  fullDisplay: true,
  supportsCaptureExclusion: true,
  supportsSyntheticEventTagging: true,
  supportsPersonInputMonitor: true,
  supportsSecureFieldDetection: true,
  supportsNativeCrop: true,
  supportedTiers: [1, 2, 3] as const,
})

/** Optional explicit dependencies and overrides accepted by {@link createWindowsHostScreenDriver}. */
export interface WindowsHostScreenDriverOptions {
  /** Native Win32/UIA/WGC backend override; omitted creates the live `win32` backend. */
  readonly backend?: WindowsNativeBackend | undefined
  /** Platform override forwarded to {@link createLiveWin32Backend} when `backend` is omitted. */
  readonly platform?: NodeJS.Platform | undefined
  /** OS release string override forwarded to {@link createLiveWin32Backend} when `backend` is omitted. */
  readonly osRelease?: string | undefined
  /** Custom `koffi` dynamic loader forwarded to {@link createLiveWin32Backend}. */
  readonly loadKoffi?: KoffiLoader | undefined
  /** Optional clock for timestamps and pacing delays (defaults to `systemClock`). */
  readonly clock?: Clock | undefined
  /** Optional dynamic provider returning current Orsus Electron process tree PIDs to exclude from capture. */
  readonly resolveExcludedPids?: (() => readonly number[]) | undefined
  /** Optional dynamic provider returning explicit Orsus main, bar, and overlay HWNDs to exclude from capture. */
  readonly resolveOrsusHwnds?: (() => readonly WindowsHwnd[]) | undefined
  /** Optional custom abortable sleep used for drag/typing pacing in deterministic tests. */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined
  /** Optional diagnostic log sink (never receives captured frame bytes). */
  readonly log?: ((message: string) => void) | undefined
}

interface TrackedExcludedWindow {
  readonly hwnd: WindowsHwnd
  readonly previousAffinity: number
}

function resolveDefaultOrsusPids(config: ResolvedConfig): readonly number[] {
  if (config.orsusProcessPids !== undefined) {
    return config.orsusProcessPids
  }
  const pids = new Set<number>([process.pid])
  const fromEnv = process.env.ORSUS_EXCLUDED_PIDS
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    for (const part of fromEnv.split(',')) {
      const parsed = Number.parseInt(part.trim(), 10)
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2 ** 31 - 1) {
        pids.add(parsed)
      }
    }
  }
  return [...pids]
}

function parseSyntheticEventTag(tag: string): bigint {
  if (!SYNTHETIC_TAG_PATTERN.test(tag)) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      `Invalid syntheticEventTag "${tag}"; expected 64-bit hex literal matching /^0x[0-9a-fA-F]{1,16}$/.`,
    )
  }
  return BigInt(tag)
}

function bgraToRgba(bgra: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(bgra.byteLength)
  for (let i = 0; i + 3 < bgra.byteLength; i += 4) {
    rgba[i] = bgra[i + 2] ?? 0
    rgba[i + 1] = bgra[i + 1] ?? 0
    rgba[i + 2] = bgra[i] ?? 0
    rgba[i + 3] = bgra[i + 3] ?? 255
  }
  return rgba
}

async function encodeCapturedFrame(
  frame: WindowsCapturedFrame,
  format: HostScreenImageFormat,
  quality: number,
): Promise<EncodedBufferResult> {
  const desiredMime = mimeTypeForFormat(format)
  switch (frame.encoding) {
    case 'encoded':
      if (frame.mimeType === desiredMime) {
        return {
          bytes: frame.bytes,
          mimeType: frame.mimeType,
          width: frame.pixelWidth,
          height: frame.pixelHeight,
        }
      }
      return await encodeImageBuffer(frame.bytes, format, quality)
    case 'raw-rgba': {
      const pngBuffer = await sharp(frame.bytes, {
        raw: { width: frame.pixelWidth, height: frame.pixelHeight, channels: 4 },
      }).png().toBuffer()
      return await encodeImageBuffer(pngBuffer, format, quality)
    }
    case 'raw-bgra': {
      const rgba = bgraToRgba(frame.bytes)
      const pngBuffer = await sharp(rgba, {
        raw: { width: frame.pixelWidth, height: frame.pixelHeight, channels: 4 },
      }).png().toBuffer()
      return await encodeImageBuffer(pngBuffer, format, quality)
    }
    default:
      return assertNever(frame, 'encodeCapturedFrame')
  }
}

function mouseButtonFlags(button: CuaMouseButton): {
  readonly down: number
  readonly up: number
  readonly wmDown: number
  readonly wmUp: number
  readonly wParamDown: number
} {
  switch (button) {
    case 'left':
      return {
        down: WIN32_MOUSEEVENTF.LEFTDOWN,
        up: WIN32_MOUSEEVENTF.LEFTUP,
        wmDown: WIN32_MESSAGES.WM_LBUTTONDOWN,
        wmUp: WIN32_MESSAGES.WM_LBUTTONUP,
        wParamDown: 0x0001,
      }
    case 'right':
      return {
        down: WIN32_MOUSEEVENTF.RIGHTDOWN,
        up: WIN32_MOUSEEVENTF.RIGHTUP,
        wmDown: WIN32_MESSAGES.WM_RBUTTONDOWN,
        wmUp: WIN32_MESSAGES.WM_RBUTTONUP,
        wParamDown: 0x0002,
      }
    case 'middle':
      return {
        down: WIN32_MOUSEEVENTF.MIDDLEDOWN,
        up: WIN32_MOUSEEVENTF.MIDDLEUP,
        wmDown: WIN32_MESSAGES.WM_MBUTTONDOWN,
        wmUp: WIN32_MESSAGES.WM_MBUTTONUP,
        wParamDown: 0x0010,
      }
    default:
      return assertNever(button, 'mouseButtonFlags')
  }
}

function computeVirtualDesktopBounds(monitors: readonly WindowsMonitorInfo[]): DisplayBounds {
  const first = monitors[0]
  if (first === undefined) {
    return { x: 0, y: 0, width: 1, height: 1 }
  }
  let minX = first.pixelBounds.x
  let minY = first.pixelBounds.y
  let maxX = first.pixelBounds.x + first.pixelBounds.width
  let maxY = first.pixelBounds.y + first.pixelBounds.height
  for (let i = 1; i < monitors.length; i += 1) {
    const mon = monitors[i]
    if (mon === undefined) continue
    minX = Math.min(minX, mon.pixelBounds.x)
    minY = Math.min(minY, mon.pixelBounds.y)
    maxX = Math.max(maxX, mon.pixelBounds.x + mon.pixelBounds.width)
    maxY = Math.max(maxY, mon.pixelBounds.y + mon.pixelBounds.height)
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  }
}

function normalizeVirtualDesktopPoint(
  physX: number,
  physY: number,
  virtualBounds: DisplayBounds,
): { readonly dx: number; readonly dy: number } {
  const spanX = Math.max(1, virtualBounds.width - 1)
  const spanY = Math.max(1, virtualBounds.height - 1)
  const rawX = Math.round(((physX - virtualBounds.x) * WIN32_ABSOLUTE_MAX) / spanX)
  const rawY = Math.round(((physY - virtualBounds.y) * WIN32_ABSOLUTE_MAX) / spanY)
  return {
    dx: Math.min(WIN32_ABSOLUTE_MAX, Math.max(0, rawX)),
    dy: Math.min(WIN32_ABSOLUTE_MAX, Math.max(0, rawY)),
  }
}

function defaultAbortableSleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clock.clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    const timer = clock.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Windows native {@link HostScreenDriver} implementation coordinating `WDA_EXCLUDEFROMCAPTURE`,
 * per-monitor DPI capture and frame caching, 3-tier UIA / `PostMessageW` / tagged `SendInput`
 * dispatch, UIA `IsPassword` refusal, UIPI elevation verification, `WH_MOUSE_LL`/`WH_KEYBOARD_LL`
 * person-input filtering, and `WM_DISPLAYCHANGE`/`WM_DPICHANGED` updates.
 */
export class WindowsHostScreenDriver implements HostScreenDriver {
  readonly platform = 'windows' as const
  readonly capabilities: HostScreenCapabilities

  private readonly config: ResolvedConfig
  private readonly backend: WindowsNativeBackend
  private readonly buildInfo: WindowsBuildInfo
  private readonly syntheticTag: bigint
  private readonly clock: Clock
  private readonly resolveExcludedPids: () => readonly number[]
  private readonly resolveOrsusHwnds: (() => readonly WindowsHwnd[]) | undefined
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly log: ((message: string) => void) | undefined
  private readonly frameCache: HostScreenFrameCache
  private readonly lifetime = new AbortController()
  private readonly excludedWindows = new Map<string, TrackedExcludedWindow>()
  private readonly heldButtons = new Set<CuaMouseButton>()
  private readonly heldModifiers = new Set<number>()
  private readonly personListeners = new Set<PersonInputHandler>()
  private readonly displayChangeListeners = new Set<DisplayChangeHandler>()

  private cachedMonitors: WindowsMonitorInfo[] = []
  private lastCapturedDisplayId: DisplayId | undefined
  private lastTargetHwnd: WindowsHwnd | undefined
  private lastTargetElement: WindowsUiaElementInfo | undefined
  private lastHookPointer: { readonly x: number; readonly y: number } | undefined
  private hookUnsubscribe: (() => void) | undefined
  private displayNotificationUnsubscribe: (() => void) | undefined
  private pendingDisplayRefresh: Promise<void> | undefined
  private displayChangeCount = 0
  private ignoredSyntheticCount = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  /**
   * @param config - validated frozen host-screen configuration.
   * @param backend - live or mock {@link WindowsNativeBackend}.
   * @param options - optional clock, PID/HWND resolvers, sleep pacing, and log sink.
   */
  constructor(
    config: ResolvedConfig,
    backend: WindowsNativeBackend,
    options: Omit<WindowsHostScreenDriverOptions, 'backend' | 'platform' | 'osRelease' | 'loadKoffi'> = {},
  ) {
    this.config = config
    this.backend = backend
    this.buildInfo = backend.getWindowsBuildInfo()
    this.syntheticTag = parseSyntheticEventTag(config.syntheticEventTag)
    this.clock = options.clock ?? systemClock
    this.resolveExcludedPids = options.resolveExcludedPids ?? (() => resolveDefaultOrsusPids(config))
    this.resolveOrsusHwnds = options.resolveOrsusHwnds
    this.sleep = options.sleep ?? ((ms, sig) => defaultAbortableSleep(this.clock, ms, sig))
    this.log = options.log
    this.frameCache = new HostScreenFrameCache(
      config.maxCachedFrames,
      config.captureFormat,
      config.captureQuality,
    )
    this.capabilities = isWindowsCaptureExclusionSupported(this.buildInfo)
      ? WINDOWS_HOST_SCREEN_CAPABILITIES
      : Object.freeze({
        ...WINDOWS_HOST_SCREEN_CAPABILITIES,
        supportsCaptureExclusion: false,
      })
  }

  /** Total number of self-injected synthetic hook events ignored by the low-level monitor. */
  get ignoredSyntheticEventCount(): number {
    return this.ignoredSyntheticCount
  }

  /**
   * Return the cached Windows version and build metadata reported by the native backend.
   * @returns host {@link WindowsBuildInfo}.
   */
  getBuildInfo(): WindowsBuildInfo {
    return this.buildInfo
  }

  /**
   * Compare Orsus's process token elevation and mandatory integrity level against `targetHwnd`
   * (or the current foreground window when omitted) to check whether Windows UIPI blocks input.
   * @param targetHwnd - optional target window handle; omitted inspects `GetForegroundWindow()`.
   * @param signal - optional cancellation signal.
   * @returns structured {@link WindowsElevationAssessment}.
   */
  async assessTargetElevation(
    targetHwnd?: WindowsHwnd,
    signal?: AbortSignal,
  ): Promise<WindowsElevationAssessment> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const processToken = await this.backend.getCurrentProcessToken(combined)
    const resolvedHwnd = targetHwnd ?? (await this.backend.getForegroundWindow(combined))
    if (resolvedHwnd === undefined) {
      return {
        blockedByUipi: false,
        processElevated: processToken.elevated,
        processIntegrityLevel: processToken.integrityLevel,
        targetElevated: false,
        targetIntegrityLevel: processToken.integrityLevel,
      }
    }
    const targetToken = await this.backend.getWindowProcessToken(resolvedHwnd, combined)
    if (targetToken === undefined) {
      return {
        blockedByUipi: false,
        processElevated: processToken.elevated,
        processIntegrityLevel: processToken.integrityLevel,
        targetHwnd: resolvedHwnd,
        targetElevated: false,
        targetIntegrityLevel: processToken.integrityLevel,
      }
    }
    return assessWindowsElevation(processToken, targetToken, resolvedHwnd)
  }

  async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const monitors = await this.refreshMonitors(combined)
    return monitors.map(monitorToDisplayInfo)
  }

  async displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const monitors = await this.refreshMonitors(combined)
    if (monitors.length === 0) return undefined
    const cursor = await this.backend.getCursorPosition(combined)
    if (cursor !== undefined) {
      const hit = monitors.find(mon =>
        cursor.x >= mon.pixelBounds.x
        && cursor.x < mon.pixelBounds.x + mon.pixelBounds.width
        && cursor.y >= mon.pixelBounds.y
        && cursor.y < mon.pixelBounds.y + mon.pixelBounds.height,
      )
      if (hit !== undefined) return monitorToDisplayInfo(hit)
    }
    const fallback = monitors.find(mon => mon.primary) ?? monitors[0]
    return fallback === undefined ? undefined : monitorToDisplayInfo(fallback)
  }

  async captureDisplay(options: DriverCaptureOptions = {}): Promise<DriverCaptureResult> {
    const combined = this.combineSignal(options.signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    assertWindowsCaptureExclusionSupported(this.buildInfo)

    const monitor = await this.resolveMonitor(options.displayId, combined)
    const excludedWindowCount = await this.applyCaptureExclusion(options.excludedPids, combined)
    const captured = await this.backend.captureMonitorFrame(monitor.hmonitor, combined)
    combined.throwIfAborted()

    const displayInfo = monitorToDisplayInfo(monitor)
    const format = options.format ?? this.config.captureFormat
    const quality = options.quality ?? this.config.captureQuality
    const encoded = await encodeCapturedFrame(captured, format, quality)
    combined.throwIfAborted()

    const capturedAt = captured.capturedAt ?? this.clock.now().getTime()
    this.frameCache.put({
      displayId: displayInfo.id,
      bytes: encoded.bytes,
      mimeType: encoded.mimeType,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
      scaleFactor: displayInfo.scaleFactor,
      bounds: displayInfo.bounds,
      capturedAt,
    })
    this.lastCapturedDisplayId = displayInfo.id

    return {
      displayId: displayInfo.id,
      mimeType: encoded.mimeType,
      bytes: encoded.bytes,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
      scaleFactor: displayInfo.scaleFactor,
      bounds: { ...displayInfo.bounds },
      excludedWindowCount,
      capturedAt,
    }
  }

  async cropLastFrame(
    displayId: DisplayId | undefined,
    rect: CropRect,
    options: CropFrameOptions = {},
  ): Promise<EncodedCrop> {
    const combined = this.combineSignal(options.signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const key = displayId !== undefined
      ? String(displayId)
      : this.lastCapturedDisplayId !== undefined
        ? String(this.lastCapturedDisplayId)
        : ''
    return await this.frameCache.crop(key, rect, {
      ...(options.format === undefined ? {} : { format: options.format }),
      ...(options.quality === undefined ? {} : { quality: options.quality }),
      signal: combined,
    })
  }

  async inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const monitor = await this.resolveMonitor(displayId, combined)
    const { physX, physY, scaleFactor, scaleY } = this.logicalToPhysicalPoint(monitor, x, y)
    const element = await this.backend.inspectElementAtPoint(physX, physY, combined)
    if (element !== undefined) {
      this.lastTargetElement = element
      if (element.hwnd !== undefined) this.lastTargetHwnd = element.hwnd
    }
    return this.buildTargetInspection(monitor, element, scaleFactor, scaleY)
  }

  async dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
  ): Promise<DriverInputReceipt> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()

    const monitor = await this.resolveMonitor(displayId, combined)
    const targetPoint = this.resolveActionPhysicalPoint(monitor, action)
    let focusedElement: WindowsUiaElementInfo | undefined
    let focusedQueried = false
    const readFocusedElement = async (): Promise<WindowsUiaElementInfo | undefined> => {
      if (!focusedQueried) {
        focusedQueried = true
        focusedElement = await this.backend.getFocusedElement(combined)
      }
      return focusedElement
    }

    let targetElement: WindowsUiaElementInfo | undefined
    if (targetPoint !== undefined) {
      targetElement = await this.backend.inspectElementAtPoint(targetPoint.x, targetPoint.y, combined)
    } else {
      targetElement = (this.config.preserveUserFocus ? this.lastTargetElement : undefined) ?? await readFocusedElement()
    }

    // Pre-dispatch secure-field check: refuse password/credential fields before any Tier 1/2/3 delivery.
    if (action.kind === 'typeText' || action.kind === 'setValue') {
      const secureCandidate = targetElement ?? await readFocusedElement()
      if (isWindowsSecureField(secureCandidate)) {
        throw new HostScreenDriverError(
          'SECURE_FIELD_REFUSED',
          'Refused input into a Windows password/secure field (UIA IsPassword / PasswordBox). Enter credentials directly.',
        )
      }
    }

    // Resolve target HWND without stealing the person's active foreground window when the agent has a remembered background window.
    let targetHwnd: WindowsHwnd | undefined
    if (targetPoint !== undefined) {
      targetHwnd = targetElement?.hwnd ?? await this.backend.windowFromPoint(targetPoint.x, targetPoint.y, combined)
      if (targetHwnd === undefined) {
        targetHwnd = await this.backend.getForegroundWindow(combined)
      }
    } else {
      const rememberedHwnd = this.config.preserveUserFocus ? this.lastTargetHwnd : undefined
      targetHwnd = targetElement?.hwnd ?? rememberedHwnd ?? await this.backend.getForegroundWindow(combined)
    }
    const elevation = await this.assessTargetElevation(targetHwnd, combined)
    if (elevation.blockedByUipi) {
      throw new HostScreenDriverError(
        'PERMISSION_DENIED',
        `UIPI_ELEVATED_TARGET: ${elevation.reason ?? 'Target window is elevated; please take over this step directly.'}`,
      )
    }
    if (targetPoint !== undefined && this.config.preserveUserFocus) {
      if (targetElement !== undefined) {
        this.lastTargetElement = targetElement
      }
      if (targetHwnd !== undefined) {
        this.lastTargetHwnd = targetHwnd
      }
    }

    const preferredTier = action.preferredTier

    // Tier 1: UI Automation InvokePattern / TogglePattern / ValuePattern (no pointer move).
    if (preferredTier === undefined || preferredTier === 1) {
      const handledTier1 = await this.tryDispatchTier1(action, targetPoint, targetElement, combined)
      if (handledTier1) {
        return { dispatched: true, verified: false, tier: 1 }
      }
    }

    // Tier 2: Targeted PostMessageW to target HWND (no pointer move).
    if ((preferredTier === undefined || preferredTier === 1 || preferredTier === 2) && targetHwnd !== undefined) {
      const handledTier2 = await this.tryDispatchTier2(monitor, action, targetHwnd, targetPoint, combined)
      if (handledTier2) {
        return { dispatched: true, verified: false, tier: 2 }
      }
    }

    // Before Tier-3 global SendInput fallback, also guard against typing into a focused secure field.
    if (action.kind === 'typeText' || action.kind === 'setValue') {
      if (isWindowsSecureField(await readFocusedElement())) {
        throw new HostScreenDriverError(
          'SECURE_FIELD_REFUSED',
          'Refused input into a Windows password/secure field (UIA IsPassword / PasswordBox). Enter credentials directly.',
        )
      }
    }

    // Tier 3: Tagged SendInput stamped with dwExtraInfo = syntheticTag.
    await this.dispatchTier3(monitor, action, targetPoint, combined)
    return { dispatched: true, verified: false, tier: 3 }
  }

  async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    const combined = this.combineSignal(signal)
    combined.throwIfAborted()
    return await this.releaseHeldInputsInternal(combined)
  }

  subscribePersonInput(handler: PersonInputHandler): () => void {
    this.personListeners.add(handler)
    this.ensureLowLevelHooks()
    return () => {
      this.personListeners.delete(handler)
      this.maybeReleaseLowLevelHooks()
    }
  }

  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void {
    this.displayChangeListeners.add(handler)
    this.ensureDisplayNotifications()
    return () => {
      this.displayChangeListeners.delete(handler)
      this.maybeReleaseDisplayNotifications()
    }
  }

  async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    const sessionLocked = await this.backend.isSessionLocked(combined)
    const captureSupported = isWindowsCaptureExclusionSupported(this.buildInfo)
    return {
      screenRecording: captureSupported,
      accessibility: true,
      listenEvent: true,
      sessionLocked,
    }
  }

  async restart(signal?: AbortSignal): Promise<void> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    this.frameCache.clear()
    this.lastCapturedDisplayId = undefined
    this.lastTargetHwnd = undefined
    this.lastTargetElement = undefined
    this.excludedWindows.clear()
    await this.backend.reset?.(combined)
    await this.refreshMonitors(combined)
    if (this.personListeners.size > 0 && this.hookUnsubscribe === undefined) {
      this.ensureLowLevelHooks()
    }
    if (this.displayChangeListeners.size > 0 && this.displayNotificationUnsubscribe === undefined) {
      this.ensureDisplayNotifications()
    }
  }

  dispose(): Promise<void> {
    this.disposePromise ??= this.disposeInternal()
    return this.disposePromise
  }

  private async disposeInternal(): Promise<void> {
    this.disposed = true
    this.lifetime.abort()

    const unsubHook = this.hookUnsubscribe
    this.hookUnsubscribe = undefined
    unsubHook?.()

    const unsubDisplay = this.displayNotificationUnsubscribe
    this.displayNotificationUnsubscribe = undefined
    unsubDisplay?.()

    this.personListeners.clear()
    this.displayChangeListeners.clear()

    if (this.pendingDisplayRefresh !== undefined) {
      await this.pendingDisplayRefresh.catch(() => {})
      this.pendingDisplayRefresh = undefined
    }

    // Best-effort release of any held synthetic inputs on teardown.
    if (this.heldButtons.size > 0 || this.heldModifiers.size > 0) {
      try {
        await this.releaseHeldInputsInternal(undefined)
      } catch (error) {
        this.log?.(`[host-screen.windows] failed releasing held inputs during dispose: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // Restore WDA_NONE on all Orsus HWNDs whose prior affinity was unset (WDA_NONE).
    const restoreTargets = [...this.excludedWindows.values()]
    this.excludedWindows.clear()
    for (const entry of restoreTargets) {
      if (entry.previousAffinity === WDA_NONE) {
        try {
          await this.backend.setWindowDisplayAffinity(entry.hwnd, WDA_NONE)
        } catch (error) {
          this.log?.(`[host-screen.windows] failed restoring WDA_NONE for ${hwndKey(entry.hwnd)}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }

    this.frameCache.clear()
    this.lastCapturedDisplayId = undefined
    this.lastTargetHwnd = undefined
    this.lastTargetElement = undefined
    this.lastHookPointer = undefined
    await this.backend.dispose?.()
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new HostScreenDriverError('HELPER_CRASHED', 'Windows host-screen driver has been disposed.')
    }
  }

  private combineSignal(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
  }

  private async refreshMonitors(signal: AbortSignal): Promise<readonly WindowsMonitorInfo[]> {
    const monitors = await this.backend.enumerateMonitors(signal)
    this.cachedMonitors = [...monitors]
    return this.cachedMonitors
  }

  private async resolveMonitor(displayId: DisplayId | undefined, signal: AbortSignal): Promise<WindowsMonitorInfo> {
    const monitors = this.cachedMonitors.length > 0
      ? this.cachedMonitors
      : await this.refreshMonitors(signal)
    if (displayId !== undefined) {
      const matched = monitors.find(mon => mon.id === displayId)
      if (matched !== undefined) return matched
      const refreshed = await this.refreshMonitors(signal)
      const matchedAfterRefresh = refreshed.find(mon => mon.id === displayId)
      if (matchedAfterRefresh !== undefined) return matchedAfterRefresh
      throw new HostScreenDriverError('DISPLAY_NOT_FOUND', `Windows display "${displayId}" not found.`)
    }
    const primary = monitors.find(mon => mon.primary) ?? monitors[0]
    if (primary === undefined) {
      throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'No active Windows displays are attached.')
    }
    return primary
  }

  private logicalToPhysicalPoint(
    monitor: WindowsMonitorInfo,
    logicalX: number,
    logicalY: number,
  ): { readonly physX: number; readonly physY: number; readonly scaleFactor: number; readonly scaleY: number } {
    const scaleFactor = monitor.dpiX / WIN32_DEFAULT_DPI
    const scaleY = monitor.dpiY / WIN32_DEFAULT_DPI
    return {
      physX: Math.round(monitor.pixelBounds.x + logicalX * scaleFactor),
      physY: Math.round(monitor.pixelBounds.y + logicalY * scaleY),
      scaleFactor,
      scaleY,
    }
  }

  private physicalToLogicalPoint(physX: number, physY: number): { readonly x: number; readonly y: number } {
    const monitor = this.cachedMonitors.find(mon =>
      physX >= mon.pixelBounds.x
      && physX < mon.pixelBounds.x + mon.pixelBounds.width
      && physY >= mon.pixelBounds.y
      && physY < mon.pixelBounds.y + mon.pixelBounds.height,
    ) ?? this.cachedMonitors.find(mon => mon.primary) ?? this.cachedMonitors[0]
    if (monitor === undefined) {
      return { x: physX, y: physY }
    }
    const scaleX = monitor.dpiX / WIN32_DEFAULT_DPI
    const scaleY = monitor.dpiY / WIN32_DEFAULT_DPI
    return {
      x: (physX - monitor.pixelBounds.x) / scaleX,
      y: (physY - monitor.pixelBounds.y) / scaleY,
    }
  }

  private buildTargetInspection(
    monitor: WindowsMonitorInfo,
    element: WindowsUiaElementInfo | undefined,
    scaleX: number,
    scaleY: number,
  ): HostScreenTargetInspection {
    if (element === undefined) {
      return {
        app: { displayId: String(monitor.id) },
        isSecureField: false,
      }
    }
    const logicalBounds: DisplayBounds | undefined = element.pixelBounds === undefined
      ? undefined
      : {
        x: (element.pixelBounds.x - monitor.pixelBounds.x) / scaleX,
        y: (element.pixelBounds.y - monitor.pixelBounds.y) / scaleY,
        width: element.pixelBounds.width / scaleX,
        height: element.pixelBounds.height / scaleY,
      }
    return {
      app: {
        displayId: String(monitor.id),
        ...(element.pid === undefined ? {} : { pid: element.pid }),
        ...(element.processName === undefined ? {} : { name: element.processName }),
        ...(element.executablePath === undefined ? {} : { executablePath: element.executablePath }),
      },
      ...(element.controlType === undefined ? {} : { role: element.controlType }),
      ...(element.className === undefined ? {} : { subrole: element.className }),
      ...(element.name === undefined ? {} : { title: element.name }),
      ...(element.automationId === undefined ? {} : { identifier: element.automationId }),
      ...(logicalBounds === undefined ? {} : { bounds: logicalBounds }),
      isSecureField: isWindowsSecureField(element),
    }
  }

  private async applyCaptureExclusion(
    explicitPids: readonly number[] | undefined,
    signal: AbortSignal,
  ): Promise<number> {
    const pids = explicitPids ?? this.resolveExcludedPids()
    const windowsFromPids = pids.length > 0
      ? await this.backend.listWindowsForPids(pids, signal)
      : []
    const extraHwnds = this.resolveOrsusHwnds?.() ?? []

    const uniqueTargets = new Map<string, { readonly hwnd: WindowsHwnd; readonly priorAffinity?: number | undefined }>()
    for (const win of windowsFromPids) {
      uniqueTargets.set(hwndKey(win.hwnd), { hwnd: win.hwnd, priorAffinity: win.displayAffinity })
    }
    for (const hwnd of extraHwnds) {
      const key = hwndKey(hwnd)
      if (!uniqueTargets.has(key)) {
        uniqueTargets.set(key, { hwnd })
      }
    }

    for (const [key, target] of uniqueTargets) {
      if (this.excludedWindows.has(key)) continue
      const previousAffinity = target.priorAffinity ?? (await this.backend.getWindowDisplayAffinity(target.hwnd, signal))
      const applied = await this.backend.setWindowDisplayAffinity(target.hwnd, WDA_EXCLUDEFROMCAPTURE, signal)
      if (!applied) {
        throw new HostScreenDriverError(
          'DISPLAY_UNAVAILABLE',
          `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) failed for Orsus window ${key}; refusing to capture exposed Orsus UI.`,
        )
      }
      this.excludedWindows.set(key, { hwnd: target.hwnd, previousAffinity })
    }
    return uniqueTargets.size
  }

  private resolveActionPhysicalPoint(
    monitor: WindowsMonitorInfo,
    action: DriverInputAction,
  ): { readonly x: number; readonly y: number } | undefined {
    switch (action.kind) {
      case 'click':
      case 'scroll':
      case 'hover': {
        const pt = this.logicalToPhysicalPoint(monitor, action.x, action.y)
        return { x: pt.physX, y: pt.physY }
      }
      case 'drag': {
        const pt = this.logicalToPhysicalPoint(monitor, action.fromX, action.fromY)
        return { x: pt.physX, y: pt.physY }
      }
      case 'setValue': {
        if (action.x === undefined || action.y === undefined) return undefined
        const pt = this.logicalToPhysicalPoint(monitor, action.x, action.y)
        return { x: pt.physX, y: pt.physY }
      }
      case 'typeText':
      case 'pressKey':
        return undefined
      default:
        return assertNever(action, 'WindowsHostScreenDriver.resolveActionPhysicalPoint')
    }
  }

  private async tryDispatchTier1(
    action: DriverInputAction,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    targetElement: WindowsUiaElementInfo | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (action.kind === 'click' && targetPoint !== undefined) {
      const button = action.mouseButton ?? 'left'
      const clickCount = action.clickCount ?? 1
      const hasModifiers = (action.modifiers?.length ?? 0) > 0
      const canInvoke = targetElement?.supportsInvokePattern === true || targetElement?.supportsTogglePattern === true
      if (button === 'left' && clickCount === 1 && !hasModifiers && canInvoke) {
        return await this.backend.uiaInvokeAtPoint(targetPoint.x, targetPoint.y, signal)
      }
      return false
    }
    if (action.kind === 'setValue' && targetElement?.supportsValuePattern === true) {
      return await this.backend.uiaSetValue(targetPoint, action.value, signal)
    }
    return false
  }

  private async tryDispatchTier2(
    monitor: WindowsMonitorInfo,
    action: DriverInputAction,
    hwnd: WindowsHwnd,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    switch (action.kind) {
      case 'click': {
        if (targetPoint === undefined) return false
        let modFlags = 0
        for (const mod of action.modifiers ?? []) {
          if (mod === 'control') modFlags |= 0x0008 // MK_CONTROL
          else if (mod === 'shift') modFlags |= 0x0004 // MK_SHIFT
          else return false
        }
        const client = await this.backend.screenToClient(hwnd, targetPoint.x, targetPoint.y, signal)
        if (client === undefined) return false
        const lParam = packWin32ClientPoint(client.x, client.y)
        const button = mouseButtonFlags(action.mouseButton ?? 'left')
        const clicks = action.clickCount ?? 1
        const packets: Win32PostMessage[] = [{ msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: modFlags, lParam }]
        for (let i = 0; i < clicks; i += 1) {
          packets.push({ msg: button.wmDown, wParam: button.wParamDown | modFlags, lParam })
          packets.push({ msg: button.wmUp, wParam: modFlags, lParam })
        }
        return await this.backend.postWindowMessages(hwnd, packets, signal)
      }
      case 'drag': {
        if ((action.modifiers?.length ?? 0) > 0 || targetPoint === undefined) return false
        const toPhys = this.logicalToPhysicalPoint(monitor, action.toX, action.toY)
        const startClient = await this.backend.screenToClient(hwnd, targetPoint.x, targetPoint.y, signal)
        const endClient = await this.backend.screenToClient(hwnd, toPhys.physX, toPhys.physY, signal)
        if (startClient === undefined || endClient === undefined) return false
        const startLParam = packWin32ClientPoint(startClient.x, startClient.y)
        const endLParam = packWin32ClientPoint(endClient.x, endClient.y)
        const button = mouseButtonFlags(action.mouseButton ?? 'left')
        const packets: Win32PostMessage[] = [
          { msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 0, lParam: startLParam },
          { msg: button.wmDown, wParam: button.wParamDown, lParam: startLParam },
          { msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: button.wParamDown, lParam: endLParam },
          { msg: button.wmUp, wParam: 0, lParam: endLParam },
        ]
        return await this.backend.postWindowMessages(hwnd, packets, signal)
      }
      case 'scroll': {
        if (targetPoint === undefined) return false
        const lParam = packWin32ClientPoint(targetPoint.x, targetPoint.y)
        const packets: Win32PostMessage[] = []
        if (action.deltaLinesY !== 0) {
          const wheelDelta = ((action.deltaLinesY * WIN32_MESSAGES.WHEEL_DELTA) & 0xffff) << 16
          packets.push({ msg: WIN32_MESSAGES.WM_MOUSEWHEEL, wParam: wheelDelta >>> 0, lParam })
        }
        if (action.deltaLinesX !== 0) {
          const wheelDelta = ((action.deltaLinesX * WIN32_MESSAGES.WHEEL_DELTA) & 0xffff) << 16
          packets.push({ msg: WIN32_MESSAGES.WM_MOUSEHWHEEL, wParam: wheelDelta >>> 0, lParam })
        }
        if (packets.length === 0) return false
        return await this.backend.postWindowMessages(hwnd, packets, signal)
      }
      case 'hover': {
        if (targetPoint === undefined) return false
        const client = await this.backend.screenToClient(hwnd, targetPoint.x, targetPoint.y, signal)
        if (client === undefined) return false
        const lParam = packWin32ClientPoint(client.x, client.y)
        return await this.backend.postWindowMessages(hwnd, [
          { msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 0, lParam },
        ], signal)
      }
      case 'typeText': {
        if (action.text.length === 0) return true
        const packets: Win32PostMessage[] = []
        for (let i = 0; i < action.text.length; i += 1) {
          packets.push({ msg: WIN32_MESSAGES.WM_CHAR, wParam: action.text.charCodeAt(i), lParam: 0 })
        }
        return await this.backend.postWindowMessages(hwnd, packets, signal)
      }
      case 'pressKey': {
        if ((action.modifiers?.length ?? 0) > 0) return false
        const vk = keyNameToWin32VirtualKey(action.key)
        if (vk === undefined) return false
        return await this.backend.postWindowMessages(hwnd, [
          { msg: WIN32_MESSAGES.WM_KEYDOWN, wParam: vk, lParam: 0 },
          { msg: WIN32_MESSAGES.WM_KEYUP, wParam: vk, lParam: 0 },
        ], signal)
      }
      case 'setValue':
        return false
      default:
        return assertNever(action, 'WindowsHostScreenDriver.tryDispatchTier2')
    }
  }

  private makeAbsoluteMouseRecord(
    physX: number,
    physY: number,
    extraFlags: number,
    mouseData = 0,
  ): Win32MouseInputRecord {
    const virtualBounds = computeVirtualDesktopBounds(this.cachedMonitors)
    const { dx, dy } = normalizeVirtualDesktopPoint(physX, physY, virtualBounds)
    return {
      type: WIN32_INPUT_TYPES.INPUT_MOUSE,
      dx,
      dy,
      mouseData,
      dwFlags: WIN32_MOUSEEVENTF.MOVE | WIN32_MOUSEEVENTF.ABSOLUTE | WIN32_MOUSEEVENTF.VIRTUALDESK | extraFlags,
      time: 0,
      dwExtraInfo: this.syntheticTag,
      screenX: physX,
      screenY: physY,
    }
  }

  private makeKeyVkRecord(vk: number, keyUp: boolean): Win32KeyboardInputRecord {
    return {
      type: WIN32_INPUT_TYPES.INPUT_KEYBOARD,
      wVk: vk,
      wScan: 0,
      dwFlags: keyUp ? WIN32_KEYEVENTF.KEYUP : 0,
      time: 0,
      dwExtraInfo: this.syntheticTag,
    }
  }

  private makeUnicodeKeyRecords(text: string): Win32KeyboardInputRecord[] {
    const records: Win32KeyboardInputRecord[] = []
    for (let i = 0; i < text.length; i += 1) {
      const codeUnit = text.charCodeAt(i)
      records.push({
        type: WIN32_INPUT_TYPES.INPUT_KEYBOARD,
        wVk: 0,
        wScan: codeUnit,
        dwFlags: WIN32_KEYEVENTF.UNICODE,
        time: 0,
        dwExtraInfo: this.syntheticTag,
      })
      records.push({
        type: WIN32_INPUT_TYPES.INPUT_KEYBOARD,
        wVk: 0,
        wScan: codeUnit,
        dwFlags: WIN32_KEYEVENTF.UNICODE | WIN32_KEYEVENTF.KEYUP,
        time: 0,
        dwExtraInfo: this.syntheticTag,
      })
    }
    return records
  }

  private resolveModifierVks(modifiers: readonly CuaPointerModifier[] | undefined): number[] {
    if (modifiers === undefined || modifiers.length === 0) return []
    const vks: number[] = []
    for (const mod of modifiers) {
      const vk = modifierToWin32VirtualKey(mod)
      if (vk !== undefined && !vks.includes(vk)) {
        vks.push(vk)
      }
    }
    return vks
  }

  private async pressModifierVks(vks: readonly number[], signal: AbortSignal): Promise<void> {
    if (vks.length === 0) return
    const records: Win32KeyboardInputRecord[] = []
    for (const vk of vks) {
      this.heldModifiers.add(vk)
      records.push(this.makeKeyVkRecord(vk, false))
    }
    await this.backend.sendInputs(records, signal)
  }

  private async releaseModifierVks(vks: readonly number[], signal: AbortSignal): Promise<void> {
    if (vks.length === 0) return
    const records: Win32KeyboardInputRecord[] = []
    for (let i = vks.length - 1; i >= 0; i -= 1) {
      const vk = vks[i]
      if (vk !== undefined) {
        records.push(this.makeKeyVkRecord(vk, true))
      }
    }
    await this.backend.sendInputs(records, signal)
    for (const vk of vks) {
      this.heldModifiers.delete(vk)
    }
  }

  private async sendUnicodeText(text: string, signal: AbortSignal): Promise<void> {
    if (text.length === 0) return
    const intervalMs = this.config.textEventIntervalMs
    if (intervalMs <= 0 || text.length === 1) {
      await this.backend.sendInputs(this.makeUnicodeKeyRecords(text), signal)
      return
    }
    for (let i = 0; i < text.length; i += 1) {
      signal.throwIfAborted()
      const ch = text[i]
      if (ch !== undefined) {
        await this.backend.sendInputs(this.makeUnicodeKeyRecords(ch), signal)
      }
      if (i + 1 < text.length) {
        await this.sleep(intervalMs, signal)
      }
    }
  }

  private async dispatchTier3(
    monitor: WindowsMonitorInfo,
    action: DriverInputAction,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const shouldRestoreCursor = this.config.preserveUserFocus
      && (action.kind === 'click' || action.kind === 'drag' || action.kind === 'scroll')
    const savedCursor = shouldRestoreCursor ? await this.backend.getCursorPosition(signal) : undefined
    const restoreCursorIfNeeded = async (movedTo: { readonly x: number; readonly y: number }): Promise<void> => {
      if (savedCursor === undefined || signal.aborted) return
      if (savedCursor.x === movedTo.x && savedCursor.y === movedTo.y) return
      await this.backend.sendInputs([this.makeAbsoluteMouseRecord(savedCursor.x, savedCursor.y, 0)], signal)
    }

    switch (action.kind) {
      case 'click': {
        const pt = targetPoint ?? (() => {
          const converted = this.logicalToPhysicalPoint(monitor, action.x, action.y)
          return { x: converted.physX, y: converted.physY }
        })()
        const button = action.mouseButton ?? 'left'
        const flags = mouseButtonFlags(button)
        const clicks = action.clickCount ?? 1
        const modVks = this.resolveModifierVks(action.modifiers)

        await this.pressModifierVks(modVks, signal)
        for (let i = 0; i < clicks; i += 1) {
          signal.throwIfAborted()
          this.heldButtons.add(button)
          await this.backend.sendInputs([this.makeAbsoluteMouseRecord(pt.x, pt.y, flags.down)], signal)
          await this.backend.sendInputs([this.makeAbsoluteMouseRecord(pt.x, pt.y, flags.up)], signal)
          this.heldButtons.delete(button)
        }
        await this.releaseModifierVks(modVks, signal)
        await restoreCursorIfNeeded(pt)
        return
      }
      case 'drag': {
        const fromPt = targetPoint ?? (() => {
          const converted = this.logicalToPhysicalPoint(monitor, action.fromX, action.fromY)
          return { x: converted.physX, y: converted.physY }
        })()
        const toConverted = this.logicalToPhysicalPoint(monitor, action.toX, action.toY)
        const toPt = { x: toConverted.physX, y: toConverted.physY }
        const button = action.mouseButton ?? 'left'
        const flags = mouseButtonFlags(button)
        const steps = Math.max(1, action.steps ?? this.config.dragSteps)
        const durationMs = action.durationMs ?? this.config.dragDurationMs
        const stepDelayMs = steps > 1 ? durationMs / steps : 0
        const modVks = this.resolveModifierVks(action.modifiers)

        await this.pressModifierVks(modVks, signal)
        this.heldButtons.add(button)
        await this.backend.sendInputs([this.makeAbsoluteMouseRecord(fromPt.x, fromPt.y, flags.down)], signal)

        for (let step = 1; step <= steps; step += 1) {
          signal.throwIfAborted()
          const ratio = step / steps
          const stepX = Math.round(fromPt.x + (toPt.x - fromPt.x) * ratio)
          const stepY = Math.round(fromPt.y + (toPt.y - fromPt.y) * ratio)
          if (stepDelayMs > 0) {
            await this.sleep(stepDelayMs, signal)
          }
          await this.backend.sendInputs([this.makeAbsoluteMouseRecord(stepX, stepY, 0)], signal)
        }

        await this.backend.sendInputs([this.makeAbsoluteMouseRecord(toPt.x, toPt.y, flags.up)], signal)
        this.heldButtons.delete(button)
        await this.releaseModifierVks(modVks, signal)
        await restoreCursorIfNeeded(toPt)
        return
      }
      case 'scroll': {
        const pt = targetPoint ?? (() => {
          const converted = this.logicalToPhysicalPoint(monitor, action.x, action.y)
          return { x: converted.physX, y: converted.physY }
        })()
        const records: Win32MouseInputRecord[] = [this.makeAbsoluteMouseRecord(pt.x, pt.y, 0)]
        if (action.deltaLinesY !== 0) {
          records.push({
            type: WIN32_INPUT_TYPES.INPUT_MOUSE,
            dx: 0,
            dy: 0,
            mouseData: action.deltaLinesY * WIN32_MESSAGES.WHEEL_DELTA,
            dwFlags: WIN32_MOUSEEVENTF.WHEEL,
            time: 0,
            dwExtraInfo: this.syntheticTag,
            screenX: pt.x,
            screenY: pt.y,
          })
        }
        if (action.deltaLinesX !== 0) {
          records.push({
            type: WIN32_INPUT_TYPES.INPUT_MOUSE,
            dx: 0,
            dy: 0,
            mouseData: action.deltaLinesX * WIN32_MESSAGES.WHEEL_DELTA,
            dwFlags: WIN32_MOUSEEVENTF.HWHEEL,
            time: 0,
            dwExtraInfo: this.syntheticTag,
            screenX: pt.x,
            screenY: pt.y,
          })
        }
        await this.backend.sendInputs(records, signal)
        await restoreCursorIfNeeded(pt)
        return
      }
      case 'hover': {
        const pt = targetPoint ?? (() => {
          const converted = this.logicalToPhysicalPoint(monitor, action.x, action.y)
          return { x: converted.physX, y: converted.physY }
        })()
        await this.backend.sendInputs([this.makeAbsoluteMouseRecord(pt.x, pt.y, 0)], signal)
        return
      }
      case 'typeText': {
        await this.sendUnicodeText(action.text, signal)
        return
      }
      case 'pressKey': {
        const modVks = this.resolveModifierVks(action.modifiers)
        const vk = keyNameToWin32VirtualKey(action.key)
        await this.pressModifierVks(modVks, signal)
        if (vk !== undefined) {
          await this.backend.sendInputs([
            this.makeKeyVkRecord(vk, false),
            this.makeKeyVkRecord(vk, true),
          ], signal)
        } else {
          await this.sendUnicodeText(action.key, signal)
        }
        await this.releaseModifierVks(modVks, signal)
        return
      }
      case 'setValue': {
        if (targetPoint !== undefined) {
          const flags = mouseButtonFlags('left')
          this.heldButtons.add('left')
          await this.backend.sendInputs([this.makeAbsoluteMouseRecord(targetPoint.x, targetPoint.y, flags.down)], signal)
          await this.backend.sendInputs([this.makeAbsoluteMouseRecord(targetPoint.x, targetPoint.y, flags.up)], signal)
          this.heldButtons.delete('left')
        }
        // Select all (Ctrl+A) and replace with tagged Unicode input.
        await this.pressModifierVks([WIN32_VIRTUAL_KEYS.VK_CONTROL], signal)
        await this.backend.sendInputs([
          this.makeKeyVkRecord(VK_A, false),
          this.makeKeyVkRecord(VK_A, true),
        ], signal)
        await this.releaseModifierVks([WIN32_VIRTUAL_KEYS.VK_CONTROL], signal)
        if (action.value.length === 0) {
          await this.backend.sendInputs([
            this.makeKeyVkRecord(WIN32_VIRTUAL_KEYS.VK_BACK, false),
            this.makeKeyVkRecord(WIN32_VIRTUAL_KEYS.VK_BACK, true),
          ], signal)
        } else {
          await this.sendUnicodeText(action.value, signal)
        }
        return
      }
      default:
        return assertNever(action, 'WindowsHostScreenDriver.dispatchTier3')
    }
  }

  private async releaseHeldInputsInternal(signal: AbortSignal | undefined): Promise<ReleasedHeldInputs> {
    const buttons = [...this.heldButtons]
    const modifiers = [...this.heldModifiers]
    if (buttons.length === 0 && modifiers.length === 0) {
      return { releasedButtons: [], releasedModifiers: [] }
    }
    const records: Win32SendInputRecord[] = []
    for (const button of buttons) {
      const flags = mouseButtonFlags(button)
      records.push({
        type: WIN32_INPUT_TYPES.INPUT_MOUSE,
        dx: 0,
        dy: 0,
        mouseData: 0,
        dwFlags: flags.up,
        time: 0,
        dwExtraInfo: this.syntheticTag,
      })
    }
    for (let i = modifiers.length - 1; i >= 0; i -= 1) {
      const vk = modifiers[i]
      if (vk !== undefined) {
        records.push(this.makeKeyVkRecord(vk, true))
      }
    }
    await this.backend.sendInputs(records, signal)
    this.heldButtons.clear()
    this.heldModifiers.clear()
    return {
      releasedButtons: [...buttons].sort(),
      releasedModifiers: [...modifiers].sort((a, b) => a - b),
    }
  }

  private ensureLowLevelHooks(): void {
    if (this.disposed || this.hookUnsubscribe !== undefined) return
    this.hookUnsubscribe = this.backend.subscribeLowLevelInputHooks((event) => {
      this.handleLowLevelHookEvent(event)
    })
  }

  private maybeReleaseLowLevelHooks(): void {
    if (this.personListeners.size > 0 || this.hookUnsubscribe === undefined) return
    const unsub = this.hookUnsubscribe
    this.hookUnsubscribe = undefined
    this.lastHookPointer = undefined
    unsub()
  }

  private handleLowLevelHookEvent(event: WindowsLowLevelHookEvent): void {
    if (this.disposed) return
    if (isSyntheticLowLevelHookEvent(event, this.syntheticTag)) {
      this.ignoredSyntheticCount += 1
      return
    }
    const personEvent = this.translateHookEvent(event)
    if (personEvent === undefined) return
    for (const listener of [...this.personListeners]) {
      try {
        listener(personEvent)
      } catch (error) {
        this.log?.(`[host-screen.windows] person listener error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private translateHookEvent(event: WindowsLowLevelHookEvent): PersonInput | undefined {
    switch (event.kind) {
      case 'mouse': {
        const logical = this.physicalToLogicalPoint(event.x, event.y)
        switch (event.message) {
          case WIN32_MESSAGES.WM_MOUSEMOVE: {
            const dx = event.dx ?? (this.lastHookPointer === undefined ? 0 : logical.x - this.lastHookPointer.x)
            const dy = event.dy ?? (this.lastHookPointer === undefined ? 0 : logical.y - this.lastHookPointer.y)
            this.lastHookPointer = logical
            return { kind: 'pointer-move', dx, dy, x: logical.x, y: logical.y }
          }
          case WIN32_MESSAGES.WM_LBUTTONDOWN:
            return { kind: 'pointer-button', button: 'left', pressed: true, x: logical.x, y: logical.y }
          case WIN32_MESSAGES.WM_LBUTTONUP:
            return { kind: 'pointer-button', button: 'left', pressed: false, x: logical.x, y: logical.y }
          case WIN32_MESSAGES.WM_RBUTTONDOWN:
            return { kind: 'pointer-button', button: 'right', pressed: true, x: logical.x, y: logical.y }
          case WIN32_MESSAGES.WM_RBUTTONUP:
            return { kind: 'pointer-button', button: 'right', pressed: false, x: logical.x, y: logical.y }
          case WIN32_MESSAGES.WM_MBUTTONDOWN:
            return { kind: 'pointer-button', button: 'middle', pressed: true, x: logical.x, y: logical.y }
          case WIN32_MESSAGES.WM_MBUTTONUP:
            return { kind: 'pointer-button', button: 'middle', pressed: false, x: logical.x, y: logical.y }
          default:
            return undefined
        }
      }
      case 'keyboard': {
        switch (event.message) {
          case WIN32_MESSAGES.WM_KEYDOWN:
          case WIN32_MESSAGES.WM_SYSKEYDOWN:
            return { kind: 'key', key: win32VirtualKeyToKeyName(event.vkCode), pressed: true }
          case WIN32_MESSAGES.WM_KEYUP:
          case WIN32_MESSAGES.WM_SYSKEYUP:
            return { kind: 'key', key: win32VirtualKeyToKeyName(event.vkCode), pressed: false }
          default:
            return undefined
        }
      }
      default:
        return assertNever(event, 'WindowsHostScreenDriver.translateHookEvent')
    }
  }

  private ensureDisplayNotifications(): void {
    if (this.disposed || this.displayNotificationUnsubscribe !== undefined) return
    this.displayNotificationUnsubscribe = this.backend.subscribeDisplayNotifications((notification) => {
      this.handleDisplayNotification(notification)
    })
  }

  private maybeReleaseDisplayNotifications(): void {
    if (this.displayChangeListeners.size > 0 || this.displayNotificationUnsubscribe === undefined) return
    const unsub = this.displayNotificationUnsubscribe
    this.displayNotificationUnsubscribe = undefined
    unsub()
  }

  private handleDisplayNotification(notification: WindowsDisplayNotification): void {
    if (this.disposed) return
    this.displayChangeCount += 1
    const count = this.displayChangeCount
    const changedAt = notification.changedAt ?? this.clock.now().getTime()
    this.frameCache.clear()
    this.lastCapturedDisplayId = undefined

    if (notification.monitors !== undefined) {
      this.cachedMonitors = [...notification.monitors]
      const displays = this.cachedMonitors.map(monitorToDisplayInfo)
      this.emitDisplayChange({ count, displays, changedAt })
      return
    }

    const refresh = (async () => {
      try {
        const monitors = await this.refreshMonitors(this.lifetime.signal)
        if (this.disposed) return
        this.emitDisplayChange({
          count,
          displays: monitors.map(monitorToDisplayInfo),
          changedAt,
        })
      } catch (error) {
        if (!this.disposed) {
          this.log?.(`[host-screen.windows] display refresh failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    })()
    this.pendingDisplayRefresh = refresh
  }

  private emitDisplayChange(event: DisplayChangeEvent): void {
    for (const listener of [...this.displayChangeListeners]) {
      try {
        listener(event)
      } catch (error) {
        this.log?.(`[host-screen.windows] display change listener error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}

/**
 * Create the Windows {@link HostScreenDriver}.
 * Uses `options.backend` when injected (cross-platform tests), or binds the live Win32 backend
 * on `win32` (raising `'HOST_SCREEN_DRIVER_UNIMPLEMENTED'` on non-Windows hosts without a backend override).
 * @param config - validated frozen host-screen configuration.
 * @param options - optional native backend, platform, OS release, clock, and PID/HWND overrides.
 * @returns configured {@link WindowsHostScreenDriver}.
 */
export function createWindowsHostScreenDriver(
  config: ResolvedConfig,
  options: WindowsHostScreenDriverOptions = {},
): WindowsHostScreenDriver {
  const backend = options.backend ?? createLiveWin32Backend({
    platform: options.platform,
    osRelease: options.osRelease,
    loadKoffi: options.loadKoffi,
  })
  return new WindowsHostScreenDriver(config, backend, options)
}
