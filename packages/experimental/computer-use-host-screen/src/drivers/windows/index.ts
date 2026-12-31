/**
 * Windows `HostScreenDriver` (CU-4):
 * - Windows 10 2004 (build 19041+) verification for `WDA_EXCLUDEFROMCAPTURE` Orsus window exclusion
 *   with automatic restoration of `WDA_NONE` on disposal when previously unset.
 * - Full-resolution on-demand Windows desktop capture with per-monitor DPI
 *   scaling (`GetDpiForMonitor` / 96.0) cached in `HostScreenFrameCache` for zero-recapture crops.
 * - 3-tier input dispatch: Tier 1 UI Automation (`InvokePattern` / `ValuePattern`), Tier 2 targeted
 *   `PostMessageW`, Tier 3 `SendInput` stamped with `dwExtraInfo = BigInt(config.syntheticEventTag)`
 *   plus tracked held mouse buttons and modifier virtual-key codes for `releaseHeldInputs()`.
 * - Pre-dispatch UIA `IsPassword` / `PasswordBox` refusal (`SECURE_FIELD_REFUSED`) and UIPI
 *   elevated-window detection (`TARGET_ELEVATED` / `UIPI_ELEVATED_TARGET`). Windows has no
 *   capture or input permission, so no Windows state raises `PERMISSION_DENIED`.
 * - Activity and display change subscriptions for takeover and cached frame invalidation.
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
  type DriverDispatchOptions,
  type DriverWindowText,
  type DriverInputAction,
  type DriverInputReceipt,
  type EncodedCrop,
  type HostScreenCapabilities,
  type HostScreenDriver,
  type HostScreenErrorCode,
  type HostScreenImageFormat,
  type HostScreenPermissions,
  type HostScreenProblem,
  type HostScreenTargetInspection,
  type PersonInputHandler,
  type ReleasedHeldInputs,
} from '../../types.ts'
import { abortableSleep, clearOrsusAway, STEP_ASIDE_POLL_MS, type RequestOrsusStepAside } from '../step-aside.ts'
import {
  assessWindowsElevation,
  assertWindowsCaptureExclusionSupported,
  createLiveWin32Backend,
  hwndKey,
  isSyntheticLowLevelHookEvent,
  isWindowsCaptureExclusionSupported,
  isWindowsSecureField,
  keyNameToWin32VirtualKey,
  MIN_WIN10_EXCLUDE_CAPTURE_BUILD,
  monitorToDisplayInfo,
  modifierToWin32VirtualKey,
  packWin32ClientPoint,
  WDA_EXCLUDEFROMCAPTURE,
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
  type WindowsLowLevelKeyboardHookEvent,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsScreenWindow,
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
  type WindowsScreenWindow,
  type WindowsTokenElevation,
  type WindowsUiaElementInfo,
  type WindowsWindowRecord,
} from './win32-backend.ts'

const WINDOWS_PROBLEMS = {
  locked: 'The Windows desktop is not available: the screen is locked, a User Account Control prompt is open, or the remote session is disconnected. Unlock or reconnect, then check again.',
  noDisplay: 'Windows reported no usable display. Connect or wake a monitor, or reconnect the remote desktop session, then check again.',
  unsupported: `Screen capture needs Windows 10 version 2004 (build ${MIN_WIN10_EXCLUDE_CAPTURE_BUILD}) or later. Update Windows.`,
  noAdapter: 'The Windows screen helper is incomplete in this installation. Reinstall Orsus.',
  noAutomation: 'Windows UI Automation did not start, so controls cannot be inspected and typing is refused. Restart Orsus, and check whether security software blocks it.',
  noActivity: 'Windows did not report keyboard and mouse activity, so Orsus cannot notice when you take over. Restart Orsus.',
} as const

/** Neutral gray painted over Orsus windows that the system could not leave out of a picture. */
const MASK_VALUE = 0x80
const SYNTHETIC_TAG_PATTERN = /^0x[0-9a-fA-F]{1,16}$/
const WIN32_ABSOLUTE_MAX = 65535
const VK_A = 0x41
/** A virtual key without a meaning. Sending it lets this process ask for the foreground. */
const VK_UNASSIGNED = 0xe8
const FOREGROUND_CHECKS = 5
/** Controls that act on posted messages. Other programs ignore them, so they get real input. */
const POSTED_MESSAGE_CLASSES = new RegExp([
  '^(?:button|edit|combobox|comboboxex32|listbox|syslistview32|systreeview32|systabcontrol32|#32770',
  '|richedit20w|richedit50w|richeditd2dpt|windowsforms10\\..*)$',
].join(''), 'iu')
const NO_CHANGE_NOTE = 'The window shows no change after this action.'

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
  /** Native Win32/UIA/GDI backend override; omitted creates the live `win32` backend. */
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
  /**
   * Ask the process that owns the Orsus windows to leave them out of captures. Windows lets only the owner of a window
   * do that. `bar` and `all` also ask it to move out of the way of an action.
   */
  readonly requestWindowProtection?: RequestOrsusStepAside | undefined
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
  const pids = new Set<number>([process.pid, ...(config.orsusProcessPids ?? [])])
  const fromEnv = process.env.ORSUS_EXCLUDED_PIDS
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    for (const part of fromEnv.split(',')) {
      const parsed = Number(part.trim())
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
    case 'raw-rgba':
    case 'raw-bgra': {
      const rgba = frame.encoding === 'raw-bgra' ? bgraToRgba(frame.bytes) : frame.bytes
      const pipeline = sharp(rgba, { raw: { width: frame.pixelWidth, height: frame.pixelHeight, channels: 4 } })
      const encoded = format === 'png' ? pipeline.png() : pipeline.toFormat(format, { quality })
      const { data, info } = await encoded.toBuffer({ resolveWithObject: true })
      return { bytes: data, mimeType: desiredMime, width: info.width, height: info.height }
    }
    default:
      return assertNever(frame, 'encodeCapturedFrame')
  }
}

function intersect(a: DisplayBounds, b: DisplayBounds): DisplayBounds | undefined {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}

/** The parts of `rect` that `cover` does not hide. */
function subtract(rect: DisplayBounds, cover: DisplayBounds): DisplayBounds[] {
  const hidden = intersect(rect, cover)
  if (hidden === undefined) return [rect]
  const bottom = hidden.y + hidden.height
  const right = hidden.x + hidden.width
  return [
    { x: rect.x, y: rect.y, width: rect.width, height: hidden.y - rect.y },
    { x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom },
    { x: rect.x, y: hidden.y, width: hidden.x - rect.x, height: hidden.height },
    { x: right, y: hidden.y, width: rect.x + rect.width - right, height: hidden.height },
  ].filter(part => part.width > 0 && part.height > 0)
}

/** Paint frame-local rectangles over a captured frame. */
async function maskFrame(frame: WindowsCapturedFrame, rects: readonly DisplayBounds[]): Promise<WindowsCapturedFrame> {
  if (rects.length === 0) return frame
  if (frame.encoding === 'encoded') {
    const fill = { r: MASK_VALUE, g: MASK_VALUE, b: MASK_VALUE }
    const bytes = await sharp(frame.bytes).composite(rects.map(rect => ({
      input: { create: { width: rect.width, height: rect.height, channels: 3, background: fill } },
      left: rect.x,
      top: rect.y,
    }))).png().toBuffer()
    return { ...frame, bytes, mimeType: 'image/png' }
  }
  const bytes = new Uint8Array(frame.bytes)
  for (const rect of rects) {
    for (let row = rect.y; row < rect.y + rect.height; row += 1) {
      const start = (row * frame.pixelWidth + rect.x) * 4
      bytes.fill(MASK_VALUE, start, start + rect.width * 4)
      for (let alpha = start + 3; alpha < start + rect.width * 4; alpha += 4) bytes[alpha] = 255
    }
  }
  return { ...frame, bytes }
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
  private readonly requestWindowProtection: WindowsHostScreenDriverOptions['requestWindowProtection']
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
  private lastTargetPid: number | undefined
  private lastTargetPoint: { x: number; y: number } | undefined
  private lastNonOrsusTarget: {
    readonly hwnd: WindowsHwnd
    readonly pid: number
    readonly wasListed: boolean
  } | undefined
  private lastPointInspection: {
    readonly monitorId: DisplayId
    readonly physX: number
    readonly physY: number
    readonly displayChangeCount: number
    readonly element: WindowsUiaElementInfo | undefined
  } | undefined
  private _lastObserveMs: number | undefined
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
    this.sleep = options.sleep ?? ((ms, sig) => abortableSleep(this.clock, ms, sig))
    this.log = options.log
    this.requestWindowProtection = options.requestWindowProtection
    this.frameCache = new HostScreenFrameCache(
      config.maxCachedFrames,
      config.captureFormat,
      config.captureQuality,
    )
    this.capabilities = backend.fullDisplayAvailable === false
      ? Object.freeze({
        ...WINDOWS_HOST_SCREEN_CAPABILITIES,
        fullDisplay: false,
        supportsCaptureExclusion: false,
        supportsPersonInputMonitor: false,
        supportsSecureFieldDetection: false,
        supportsNativeCrop: false,
        supportedTiers: [],
      })
      : isWindowsCaptureExclusionSupported(this.buildInfo)
        ? WINDOWS_HOST_SCREEN_CAPABILITIES
        : Object.freeze({ ...WINDOWS_HOST_SCREEN_CAPABILITIES, supportsCaptureExclusion: false, fullDisplay: false })
  }

  /** Total number of self-injected synthetic hook events ignored by the low-level monitor. */
  get ignoredSyntheticEventCount(): number {
    return this.ignoredSyntheticCount
  }

  /** Post-input window observation elapsed duration in milliseconds for the most recent `dispatchInput` call. */
  get lastObserveMs(): number | undefined {
    return this._lastObserveMs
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
        blockedByUipi: true,
        blocker: 'no-window',
        reason: 'There is no active window to receive the input. Select the target again or take over directly.',
        processElevated: processToken.elevated,
        processIntegrityLevel: processToken.integrityLevel,
        targetElevated: false,
        targetIntegrityLevel: processToken.integrityLevel,
      }
    }
    const targetToken = await this.backend.getWindowProcessToken(resolvedHwnd, combined)
    if (targetToken === undefined) {
      return {
        blockedByUipi: true,
        blocker: 'unverified',
        reason: 'The window owner cannot be verified. The window may have closed. Take a new screenshot or take over directly.',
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

    await this.requireActiveDesktop(combined)
    // Monitor handles go stale after sleep, a display change or a remote connection.
    await this.refreshMonitors(combined)
    const monitor = await this.resolveMonitor(options.displayId, combined)
    const pids = this.orsusPids(options.excludedPids)
    const protection = await this.protectOrsusWindows(pids, combined)
    const excludedWindowCount = protection.excludedWindowCount
    const layoutRevision = this.displayChangeCount
    // Read before and after: a window that moves while the picture is taken is covered at both places.
    const before = await this.exposedRegions(pids, monitor, combined, protection)
    const picture = await this.backend.captureMonitorFrame(monitor.hmonitor, combined)
    combined.throwIfAborted()
    const captured = await maskFrame(picture, [...before, ...await this.exposedRegions(pids, monitor, combined)].flatMap((region) => {
      const inside = intersect(
        { x: region.x - monitor.pixelBounds.x, y: region.y - monitor.pixelBounds.y, width: region.width, height: region.height },
        { x: 0, y: 0, width: picture.pixelWidth, height: picture.pixelHeight },
      )
      return inside === undefined ? [] : [inside]
    }))

    const displayInfo = monitorToDisplayInfo(monitor)
    const format = options.format ?? this.config.captureFormat
    const quality = options.quality ?? this.config.captureQuality
    const encoded = await encodeCapturedFrame(captured, format, quality)
    combined.throwIfAborted()

    if (layoutRevision !== this.displayChangeCount) {
      throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'The display layout changed during capture. Request a new screenshot.')
    }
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
    const pids = this.orsusPids(this.config.orsusProcessPids)
    const windows = await this.screenWindows(combined)
    let element = await this.backend.inspectElementAtPoint(physX, physY, combined)
    const hitOrsus = (element?.pid !== undefined && pids.has(element.pid))
      || this.isOrsusAtInList({ x: physX, y: physY }, windows, pids)
    if (hitOrsus) {
      const underlying = this.underlyingNonOrsusWindowFromList({ x: physX, y: physY }, windows, pids)
      if (underlying !== undefined) {
        await this.requestFront(underlying.hwnd, combined)
        const refreshed = await this.backend.inspectElementAtPoint(physX, physY, combined)
        if (refreshed !== undefined && (refreshed.pid === undefined || !pids.has(refreshed.pid))) {
          element = refreshed
        } else {
          await this.rememberNonOrsusTarget(underlying.hwnd, underlying.pid, combined, windows)
          this.lastPointInspection = undefined
          return {
            app: {
              displayId: String(monitor.id),
              pid: underlying.pid,
            },
            windowId: hwndKey(underlying.hwnd),
            isSecureField: false,
          }
        }
      }
    }
    if (element?.hwnd !== undefined && element.pid !== undefined && !pids.has(element.pid)) {
      await this.rememberNonOrsusTarget(element.hwnd, element.pid, combined, windows)
    }
    this.lastPointInspection = {
      monitorId: monitor.id,
      physX,
      physY,
      displayChangeCount: this.displayChangeCount,
      element,
    }
    return this.buildTargetInspection(monitor, element, scaleFactor, scaleY)
  }

  private async rememberNonOrsusTarget(
    hwnd: WindowsHwnd,
    pid: number,
    signal: AbortSignal,
    windows?: readonly WindowsScreenWindow[],
  ): Promise<void> {
    const pids = this.orsusPids(this.config.orsusProcessPids)
    if (pids.has(pid)) return
    const root = (await this.rootOf(hwnd, signal)) ?? hwnd
    const orsusHwnds = this.resolveOrsusHwnds?.() ?? []
    if (orsusHwnds.some(h => hwndKey(h) === hwndKey(root) || hwndKey(h) === hwndKey(hwnd))) return
    const list = windows ?? await this.screenWindows(signal)
    const wasListed = list.some(window => hwndKey(window.hwnd) === hwndKey(root))
    this.lastNonOrsusTarget = { hwnd: root, pid, wasListed }
  }

  private async restoreRememberedTargetFromOrsusFocus(
    remembered: { readonly hwnd: WindowsHwnd; readonly pid: number; readonly wasListed: boolean },
    pids: ReadonlySet<number>,
    signal: AbortSignal,
  ): Promise<WindowsUiaElementInfo> {
    const token = await this.backend.getWindowProcessToken(remembered.hwnd, signal)
    if (token === undefined || token.pid !== remembered.pid || pids.has(token.pid)) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window closed or changed while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    const windows = await this.screenWindows(signal)
    const listed = windows.find(window => hwndKey(window.hwnd) === hwndKey(remembered.hwnd))
    if ((remembered.wasListed && listed === undefined) || (listed !== undefined && (listed.minimized || listed.cloaked))) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'The intended window closed or minimized while Orsus had focus. Take a new screenshot and select the target again.',
      )
    }
    await this.requestFront(remembered.hwnd, signal)
    if (!await this.isInFront(remembered.hwnd, signal)) {
      await clearOrsusAway({
        request: this.requestWindowProtection,
        isClear: async () => await this.isInFront(remembered.hwnd, signal),
        waitMs: this.config.windowProtectionWaitMs,
        sleep: this.sleep,
        signal,
      })
      if (!await this.isInFront(remembered.hwnd, signal)) await this.requestFront(remembered.hwnd, signal)
    }
    if (!await this.isInFront(remembered.hwnd, signal)) {
      throw new HostScreenDriverError(
        'WINDOW_CHANGED',
        'Windows did not return focus from the Orsus bar to the target window. Click the target window once, then try again.',
      )
    }
    const refreshed = await this.backend.getFocusedElement(signal)
    if (refreshed !== undefined && (refreshed.pid === undefined || !pids.has(refreshed.pid))) {
      if (refreshed.pid !== undefined && refreshed.pid !== remembered.pid) {
        throw new HostScreenDriverError(
          'WINDOW_CHANGED',
          'The intended window changed while Orsus had focus. Take a new screenshot and select the target again.',
        )
      }
      return refreshed
    }
    return {
      hwnd: remembered.hwnd,
      pid: remembered.pid,
      isPassword: false,
    }
  }

  /** The window the person sees first behind Orsus, which is the one a key press of the agent is meant for. */
  private async frontWindowBehindOrsus(
    pids: ReadonlySet<number>,
    signal: AbortSignal,
  ): Promise<{ readonly hwnd: WindowsHwnd; readonly pid: number; readonly wasListed: boolean } | undefined> {
    const window = (await this.screenWindows(signal)).find(candidate => !candidate.minimized && !candidate.cloaked
      && !candidate.clickThrough && candidate.toolWindow !== true && !this.isOrsusWindow(candidate, pids))
    return window === undefined ? undefined : { hwnd: window.hwnd, pid: window.pid, wasListed: true }
  }

  private async inputTarget(signal: AbortSignal): Promise<WindowsUiaElementInfo | undefined> {
    const pids = this.orsusPids(this.config.orsusProcessPids)
    const orsusHwndKeys = new Set((this.resolveOrsusHwnds?.() ?? []).map(hwndKey))
    const focus = await this.backend.getFocusedElement(signal)
    const foreground = await this.backend.getForegroundWindow(signal)
    const foregroundRoot = foreground === undefined ? undefined : await this.rootOf(foreground, signal)
    const isOrsusWindow = (hwnd: Parameters<typeof hwndKey>[0] | undefined): boolean =>
      hwnd !== undefined && orsusHwndKeys.has(hwndKey(hwnd))
    let focusOnOrsus = (focus?.pid !== undefined && pids.has(focus.pid))
      || isOrsusWindow(focus?.hwnd) || isOrsusWindow(foreground) || isOrsusWindow(foregroundRoot)
    let foregroundTokenPid: number | undefined
    if (!focusOnOrsus && focus === undefined && foreground !== undefined) {
      const fgToken = await this.backend.getWindowProcessToken(foreground, signal)
      foregroundTokenPid = fgToken?.pid
      if (foregroundTokenPid !== undefined && pids.has(foregroundTokenPid)) {
        focusOnOrsus = true
      }
    }
    if (focusOnOrsus) {
      const remembered = this.lastTargetHwnd !== undefined && this.lastTargetPid !== undefined
        ? {
          hwnd: (await this.rootOf(this.lastTargetHwnd, signal)) ?? this.lastTargetHwnd,
          pid: this.lastTargetPid,
          wasListed: this.lastNonOrsusTarget !== undefined
            && hwndKey(this.lastNonOrsusTarget.hwnd) === hwndKey((await this.rootOf(this.lastTargetHwnd, signal)) ?? this.lastTargetHwnd)
            ? this.lastNonOrsusTarget.wasListed
            : false,
        }
        : this.lastNonOrsusTarget
      if (remembered !== undefined) return await this.restoreRememberedTargetFromOrsusFocus(remembered, pids, signal)
      const behind = await this.frontWindowBehindOrsus(pids, signal)
      if (behind !== undefined) {
        try {
          return await this.restoreRememberedTargetFromOrsusFocus(behind, pids, signal)
        } catch (error) {
          // The agent never chose this window, so one that does not come forward leaves the input where it is.
          if (!(error instanceof HostScreenDriverError) || error.code !== 'WINDOW_CHANGED') throw error
        }
      }
      if (focus !== undefined) return focus
      if (foreground !== undefined && foregroundTokenPid !== undefined) {
        return { hwnd: foreground, pid: foregroundTokenPid, isPassword: false }
      }
      return undefined
    }
    if (focus?.hwnd !== undefined && focus.pid !== undefined && !pids.has(focus.pid) && this.lastNonOrsusTarget === undefined) {
      await this.rememberNonOrsusTarget(focus.hwnd, focus.pid, signal)
    }
    const previous = this.lastTargetPoint
    if (!this.config.preserveUserFocus || !previous || !this.lastTargetHwnd) return focus
    if (focus?.hwnd !== undefined && hwndKey(focus.hwnd) === hwndKey(this.lastTargetHwnd)) return focus
    if (foreground && hwndKey(foreground) === hwndKey(this.lastTargetHwnd)) return focus
    const candidate = await this.backend.inspectElementAtPoint(previous.x, previous.y, signal)
    if (!candidate?.hwnd || hwndKey(candidate.hwnd) !== hwndKey(this.lastTargetHwnd)
      || !this.lastTargetPid || candidate.pid !== this.lastTargetPid) {
      throw new HostScreenDriverError('WINDOW_CHANGED', 'The intended window changed. Take a new screenshot and select the target again.')
    }
    return candidate
  }

  async inspectFocusedTarget(
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection | undefined> {
    this.assertNotDisposed()
    const combined = this.combineSignal(signal)
    combined.throwIfAborted()
    const element = await this.inputTarget(combined)
    if (!element) return undefined
    const monitor = await this.resolveMonitor(displayId, combined)
    return this.buildTargetInspection(monitor, element, monitor.dpiX / WIN32_DEFAULT_DPI, monitor.dpiY / WIN32_DEFAULT_DPI)
  }

  async dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
    options?: DriverDispatchOptions,
  ): Promise<DriverInputReceipt> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    this._lastObserveMs = 0

    await this.requireActiveDesktop(combined)
    const monitor = await this.resolveMonitor(displayId, combined)
    const targetPoint = this.resolveActionPhysicalPoint(monitor, action)
    let movedOffOrsus = false
    if (targetPoint !== undefined) {
      const end = action.kind === 'drag' ? this.logicalToPhysicalPoint(monitor, action.toX, action.toY) : undefined
      movedOffOrsus = await this.keepOffOrsus(
        end === undefined ? [targetPoint] : [targetPoint, { x: end.physX, y: end.physY }],
        combined,
      )
    }
    const cachedInspection = this.lastPointInspection
    this.lastPointInspection = undefined
    const canReusePointInspection = targetPoint !== undefined
      && !movedOffOrsus
      && options?.preInspected === true
      && cachedInspection !== undefined
      && cachedInspection.monitorId === monitor.id
      && cachedInspection.physX === targetPoint.x
      && cachedInspection.physY === targetPoint.y
      && cachedInspection.displayChangeCount === this.displayChangeCount
    const targetElement = targetPoint
      ? (canReusePointInspection
        ? cachedInspection.element
        : await this.backend.inspectElementAtPoint(targetPoint.x, targetPoint.y, combined))
      : await this.inputTarget(combined)
    const keyboard = action.kind === 'typeText' || action.kind === 'setValue' || action.kind === 'pressKey'
    if (keyboard && (!targetElement || isWindowsSecureField(targetElement))) {
      throw new HostScreenDriverError(
        'SECURE_FIELD_REFUSED',
        'Windows cannot confirm an unprotected target. Select the input again or enter credentials directly.',
      )
    }

    // Resolve target HWND without stealing the person's active foreground window when the agent has a remembered background window.
    let targetHwnd: WindowsHwnd | undefined
    if (targetPoint !== undefined) {
      targetHwnd = targetElement?.hwnd ?? await this.backend.windowFromPoint(targetPoint.x, targetPoint.y, combined)
      if (targetHwnd === undefined) {
        throw new HostScreenDriverError('NO_WINDOW_AT_TARGET', 'There is no window at this point. Take a new screenshot and select a visible target.')
      }
    } else {
      const rememberedHwnd = this.config.preserveUserFocus ? this.lastTargetHwnd : undefined
      targetHwnd = targetElement?.hwnd ?? rememberedHwnd ?? await this.backend.getForegroundWindow(combined)
    }
    const elevation = await this.assessTargetElevation(targetHwnd, combined)
    if (elevation.blockedByUipi) {
      const reason = elevation.reason ?? 'Target window is elevated; please take over this step directly.'
      switch (elevation.blocker) {
        case 'no-window':
          throw new HostScreenDriverError('NO_WINDOW_AT_TARGET', reason)
        case 'unverified':
          throw new HostScreenDriverError('TARGET_UNVERIFIED', reason)
        default:
          throw new HostScreenDriverError('TARGET_ELEVATED', `UIPI_ELEVATED_TARGET: ${reason}`)
      }
    }
    if (keyboard && targetElement?.hwnd && (!targetElement.pid || targetElement.pid !== elevation.targetPid)) {
      throw new HostScreenDriverError('TARGET_UNVERIFIED', 'Windows could not verify which program owns the keyboard target. Input stays refused. Select it again or type there yourself.')
    }
    const delivered = (tier: 1 | 2 | 3): DriverInputReceipt => {
      if (targetPoint && this.config.preserveUserFocus && (action.kind === 'click' || action.kind === 'setValue')) {
        this.lastTargetPid = targetElement?.pid ?? elevation.targetPid
        this.lastTargetPoint = targetPoint
        this.lastTargetHwnd = targetHwnd
      }
      return { dispatched: true, verified: false, tier }
    }

    const preferredTier = action.preferredTier
    const shown = targetPoint === undefined ? undefined : await this.backend.windowFromPoint(targetPoint.x, targetPoint.y, combined)
    const wanted = await this.rootOf(shown ?? targetHwnd, combined)
    const posts = preferredTier !== 3 && targetHwnd !== undefined && (!keyboard || targetElement?.hwnd !== undefined)
      && POSTED_MESSAGE_CLASSES.test(await this.backend.getWindowClassName(targetHwnd, combined) ?? '')
    const windowsBefore = action.kind === 'hover' ? [] : await this.screenWindows(combined)
    const watched = windowsBefore.find(window => wanted !== undefined && hwndKey(window.hwnd) === hwndKey(wanted))
    const resolvedTargetPid = targetElement?.pid ?? elevation.targetPid
    const recordDelivered = (tier: 1 | 2 | 3): DriverInputReceipt => {
      const receipt = delivered(tier)
      const rootHwnd = wanted ?? targetHwnd
      if (rootHwnd !== undefined && resolvedTargetPid !== undefined && action.kind !== 'hover') {
        const wasListed = windowsBefore.some(window => hwndKey(window.hwnd) === hwndKey(rootHwnd))
        this.lastNonOrsusTarget = { hwnd: rootHwnd, pid: resolvedTargetPid, wasListed }
      }
      return receipt
    }
    const finishWith = async (
      tier: 1 | 2 | 3,
      checkChanged: (() => Promise<boolean | undefined>) | undefined,
    ): Promise<DriverInputReceipt> => {
      const receipt = recordDelivered(tier)
      return await checkChanged?.() === false ? { ...receipt, note: NO_CHANGE_NOTE } : receipt
    }

    const willAttemptTier1 = (preferredTier === undefined || preferredTier === 1)
      && this.canAttemptTier1(action, targetPoint, targetElement)
    const willAttemptTier2 = posts && targetHwnd !== undefined

    // Tier 1: UI Automation InvokePattern / TogglePattern / ValuePattern (no pointer move).
    if (action.kind === 'setValue' && !targetPoint && willAttemptTier1) {
      await this.takeFront(wanted, [], combined, true)
      await this.assertKeyboardFocus(targetElement, combined)
    }
    const nonFrontingChanged = willAttemptTier1 || willAttemptTier2
      ? await this.watchWindow(monitor, watched, windowsBefore, combined)
      : undefined
    if (willAttemptTier1) {
      const handledTier1 = await this.tryDispatchTier1(action, targetPoint, targetElement, combined)
      if (handledTier1) {
        return await finishWith(1, nonFrontingChanged)
      }
    }

    // Tier 2: PostMessageW to a control that acts on posted messages (no pointer move).
    if (willAttemptTier2 && targetHwnd !== undefined) {
      const handledTier2 = await this.tryDispatchTier2(monitor, action, targetHwnd, targetPoint, combined)
      if (handledTier2) {
        return await finishWith(2, nonFrontingChanged)
      }
    }

    // Tier 3: real input goes to whatever is in front, so the wanted window has to be there first.
    const previous = await this.backend.getForegroundWindow(combined)
    let frontedChangedStack = false
    if (action.kind !== 'hover') {
      if (action.kind === 'setValue' && !targetPoint && willAttemptTier1) {
        // Already fronted before Tier 1 setValue attempt.
      } else {
        const end = action.kind === 'drag' ? this.logicalToPhysicalPoint(monitor, action.toX, action.toY) : undefined
        const points = targetPoint === undefined ? [] : [targetPoint, ...(end === undefined ? [] : [{ x: end.physX, y: end.physY }])]
        frontedChangedStack = await this.takeFront(wanted, points, combined, targetPoint !== undefined)
      }
    }
    if (keyboard && !targetPoint && (action.kind !== 'setValue' || !willAttemptTier1)) {
      await this.assertKeyboardFocus(targetElement, combined)
    }

    const tier3Windows = action.kind === 'hover'
      ? []
      : (frontedChangedStack ? await this.screenWindows(combined) : windowsBefore)
    const tier3Watched = tier3Windows.find(window => wanted !== undefined && hwndKey(window.hwnd) === hwndKey(wanted))
    const tier3Changed = nonFrontingChanged !== undefined && !frontedChangedStack
      ? nonFrontingChanged
      : await this.watchWindow(monitor, tier3Watched, tier3Windows, combined)

    await this.dispatchTier3(monitor, action, targetPoint, targetElement, combined)
    const receipt = await finishWith(3, tier3Changed)
    if (action.kind !== 'hover') await this.giveFrontBack(previous, watched ?? tier3Watched, windowsBefore, combined)
    return receipt
  }

  private async rootOf(hwnd: WindowsHwnd | undefined, signal: AbortSignal): Promise<WindowsHwnd | undefined> {
    return hwnd === undefined ? undefined : await this.backend.getRootWindow(hwnd, signal)
  }

  private async isInFront(wanted: WindowsHwnd, signal: AbortSignal): Promise<boolean> {
    const front = await this.rootOf(await this.backend.getForegroundWindow(signal), signal)
    return front !== undefined && hwndKey(front) === hwndKey(wanted)
  }

  private async requestFront(hwnd: WindowsHwnd, signal: AbortSignal): Promise<void> {
    await this.sendChecked([this.makeKeyVkRecord(VK_UNASSIGNED, true)], signal)
    await this.backend.setForegroundWindow(hwnd, signal)
    for (let check = 0; check < FOREGROUND_CHECKS && !await this.isInFront(hwnd, signal); check += 1) {
      await this.sleep(STEP_ASIDE_POLL_MS, signal)
    }
  }

  /**
   * Bring `wanted` to the front before real input, then check what the first of `points` shows. Without a point the
   * window has to be in front; with one it is enough that the point shows it, because a real click reaches it then.
   */
  private async takeFront(
    wanted: WindowsHwnd | undefined,
    points: readonly { readonly x: number; readonly y: number }[],
    signal: AbortSignal,
    orsusAlreadyCleared = false,
  ): Promise<boolean> {
    if (wanted === undefined) return false
    const [point] = points
    let changedStack = false
    if (!await this.isInFront(wanted, signal)) {
      // A menu or list of the program in front closes when its program is activated again.
      const front = await this.backend.getForegroundWindow(signal)
      const sameProgram = point !== undefined && front !== undefined
        && (await this.backend.getWindowProcessToken(front, signal))?.pid
          === (await this.backend.getWindowProcessToken(wanted, signal))?.pid
      if (!sameProgram) {
        await this.requestFront(wanted, signal)
        changedStack = true
      }
    }
    if (point === undefined) {
      if (await this.isInFront(wanted, signal)) return changedStack
      throw new HostScreenDriverError('FOCUS_MOVED', 'Windows did not let Orsus bring this window to the front, so nothing was typed. Ask the person to click the window once, then try again.')
    }
    if (changedStack || !orsusAlreadyCleared) {
      if (await this.keepOffOrsus(points, signal)) changedStack = true
    }
    const hit = await this.rootOf(await this.backend.windowFromPoint(point.x, point.y, signal), signal)
    if (hit === undefined || hwndKey(hit) !== hwndKey(wanted)) {
      throw new HostScreenDriverError('WINDOW_CHANGED', 'Another window is at this point now and Windows did not bring the wanted one to the front, so nothing was sent. Take a new screenshot.')
    }
    return changedStack
  }

  /** Put the person's window back in front, unless that would hide what the action did. */
  private async giveFrontBack(
    previous: WindowsHwnd | undefined,
    target: WindowsScreenWindow | undefined,
    windowsBefore: readonly WindowsScreenWindow[],
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.config.preserveUserFocus || previous === undefined || target === undefined) return
    const root = await this.backend.getRootWindow(previous, signal)
    if (hwndKey(root) === hwndKey(target.hwnd) || await this.isInFront(root, signal)) return
    const windows = await this.screenWindows(signal)
    const before = new Set(windowsBefore.map(window => hwndKey(window.hwnd)))
    const person = windows.find(window => hwndKey(window.hwnd) === hwndKey(root))
    if (person === undefined || person.minimized || windows.some(window => !before.has(hwndKey(window.hwnd)))
      || intersect(person.bounds, target.bounds) !== undefined) return
    await this.requestFront(root, signal)
  }

  /** The pixels of `bounds` on `monitor`; uses region capture when supported and falls back to row slicing. */
  private async pixelsOf(monitor: WindowsMonitorInfo, bounds: DisplayBounds, signal: AbortSignal): Promise<Buffer> {
    const area = intersect(bounds, monitor.pixelBounds)
    if (area === undefined) return Buffer.alloc(0)
    const frame = await this.backend.captureMonitorFrame(monitor.hmonitor, signal, area)
    if (frame.encoding === 'encoded') return Buffer.from(frame.bytes)
    if (frame.pixelWidth === area.width && frame.pixelHeight === area.height) {
      return Buffer.from(frame.bytes.buffer, frame.bytes.byteOffset, frame.bytes.byteLength)
    }
    const rows: Uint8Array[] = []
    const left = (area.x - monitor.pixelBounds.x) * 4
    for (let row = area.y - monitor.pixelBounds.y; row < area.y - monitor.pixelBounds.y + area.height; row += 1) {
      const start = row * frame.pixelWidth * 4 + left
      rows.push(frame.bytes.subarray(start, start + area.width * 4))
    }
    return Buffer.concat(rows)
  }

  /**
   * Remember how `target` looks now and sample through `windowChangeCheckpointsMs` up to `windowChangeWaitMs`.
   * Ends early as soon as a sample differs from the baseline and matches the immediately preceding sample.
   * @returns a check, run after the action, for whether it or the non-Orsus window geometry changed; `undefined` when unknown.
   */
  private async watchWindow(
    monitor: WindowsMonitorInfo,
    target: WindowsScreenWindow | undefined,
    windowsBefore: readonly WindowsScreenWindow[],
    signal: AbortSignal,
  ): Promise<(() => Promise<boolean | undefined>) | undefined> {
    const cap = this.config.windowChangeWaitMs
    if (target === undefined || cap === 0) return undefined
    const pids = this.orsusPids(this.config.orsusProcessPids)
    const look = async (): Promise<Buffer | undefined> => {
      try {
        return await this.pixelsOf(monitor, target.bounds, signal)
      } catch (error) {
        signal.throwIfAborted()
        this.log?.(`[host-screen.windows] the window could not be compared: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    }
    const listOf = (windows: readonly WindowsScreenWindow[]): string =>
      windows
        .filter(window => !window.minimized && !window.cloaked && !this.isOrsusWindow(window, pids))
        .map(window => `${hwndKey(window.hwnd)}:${window.bounds.x},${window.bounds.y},${window.bounds.width},${window.bounds.height}`)
        .sort()
        .join(' ')
    const baseList = listOf(windowsBefore)
    const before = await look()
    if (before === undefined) return undefined
    const checkpoints = [
      ...this.config.windowChangeCheckpointsMs.filter(ms => ms > 0 && ms < cap),
      cap,
    ]
    return async () => {
      const startedAt = this.clock.now().getTime()
      let scheduledElapsed = 0
      let previousSample: { readonly list: string; readonly pixels: Buffer } | undefined
      let lastDiffers: boolean | undefined
      for (let i = 0; i < checkpoints.length; i += 1) {
        const point = checkpoints[i]
        if (point === undefined) continue
        const actualElapsed = Math.max(0, this.clock.now().getTime() - startedAt)
        const effectiveElapsed = Math.max(scheduledElapsed, actualElapsed)
        const waitMs = Math.max(0, point - effectiveElapsed)
        if (waitMs > 0) {
          await this.sleep(waitMs, signal)
        }
        scheduledElapsed = Math.max(point, this.clock.now().getTime() - startedAt)
        const currentList = listOf(await this.screenWindows(signal))
        const currentPixels = await look()
        if (currentPixels === undefined) {
          this._lastObserveMs = Math.max(scheduledElapsed, this.clock.now().getTime() - startedAt)
          return currentList !== baseList ? true : undefined
        }
        const differs = currentList !== baseList || !before.equals(currentPixels)
        const settled = differs
          && previousSample !== undefined
          && previousSample.list === currentList
          && previousSample.pixels.equals(currentPixels)
        previousSample = { list: currentList, pixels: currentPixels }
        lastDiffers = differs
        if (settled) {
          this._lastObserveMs = Math.max(scheduledElapsed, this.clock.now().getTime() - startedAt)
          return true
        }
      }
      this._lastObserveMs = Math.max(scheduledElapsed, this.clock.now().getTime() - startedAt)
      return lastDiffers
    }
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
    // Windows grants no capture or input permission: a false flag here always comes with its cause.
    const stopped = (sessionLocked: boolean | null, code: HostScreenErrorCode, message: string): HostScreenPermissions => ({
      screenRecording: false,
      accessibility: false,
      listenEvent: false,
      sessionLocked,
      problem: { code, message, stopsCapture: true },
    })
    const captureSupported = isWindowsCaptureExclusionSupported(this.buildInfo)
    if (!captureSupported) return stopped(null, 'CAPTURE_UNSUPPORTED', WINDOWS_PROBLEMS.unsupported)
    if (this.backend.fullDisplayAvailable === false) return stopped(null, 'HELPER_UNAVAILABLE', WINDOWS_PROBLEMS.noAdapter)
    const sessionLocked = await this.backend.isSessionLocked(combined)
    if (sessionLocked === true) return stopped(true, 'SCREEN_LOCKED', WINDOWS_PROBLEMS.locked)
    const access = await this.backend.probeAccess?.(combined)
    const screenRecording = access?.screenRecording ?? true
    const accessibility = access?.accessibility ?? true
    const listenEvent = access?.listenEvent ?? true
    const problem: HostScreenProblem | undefined = !screenRecording
      ? {
        code: 'DISPLAY_UNAVAILABLE',
        message: access?.displayFailure === undefined ? WINDOWS_PROBLEMS.noDisplay : `${WINDOWS_PROBLEMS.noDisplay} (${access.displayFailure})`,
        stopsCapture: true,
      }
      : !accessibility
        ? { code: 'HELPER_UNAVAILABLE', message: WINDOWS_PROBLEMS.noAutomation, stopsCapture: false }
        : !listenEvent
          ? { code: 'HELPER_UNAVAILABLE', message: WINDOWS_PROBLEMS.noActivity, stopsCapture: false }
          : undefined
    return { screenRecording, accessibility, listenEvent, sessionLocked, ...(problem === undefined ? {} : { problem }) }
  }

  async restart(signal?: AbortSignal): Promise<void> {
    const combined = this.combineSignal(signal)
    this.assertNotDisposed()
    combined.throwIfAborted()
    this.frameCache.clear()
    this.lastCapturedDisplayId = undefined
    this.lastTargetHwnd = undefined
    this.lastTargetPid = undefined
    this.lastTargetPoint = undefined
    this.lastNonOrsusTarget = undefined
    this.lastPointInspection = undefined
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

    // Restore only windows whose display affinity this driver changed.
    const restoreTargets = [...this.excludedWindows.values()]
    this.excludedWindows.clear()
    for (const entry of restoreTargets) {
      if (entry.previousAffinity !== WDA_EXCLUDEFROMCAPTURE) {
        try {
          const restored = await this.backend.setWindowDisplayAffinity(entry.hwnd, entry.previousAffinity)
          if (!restored) this.log?.('[host-screen.windows] Windows rejected restoring the display affinity for ' + hwndKey(entry.hwnd))
        } catch (error) {
          this.log?.(`[host-screen.windows] failed restoring display affinity for ${hwndKey(entry.hwnd)}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }

    this.frameCache.clear()
    this.lastCapturedDisplayId = undefined
    this.lastTargetHwnd = undefined
    this.lastTargetPid = undefined
    this.lastTargetPoint = undefined
    this.lastNonOrsusTarget = undefined
    this.lastPointInspection = undefined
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
      ...(element.hwnd === undefined ? {} : { windowId: hwndKey(element.hwnd) }),
      ...(element.controlType === undefined ? {} : { role: element.controlType }),
      ...(element.className === undefined ? {} : { subrole: element.className }),
      ...(element.name === undefined ? {} : { title: element.name }),
      ...(element.automationId === undefined ? {} : { identifier: element.automationId }),
      ...(logicalBounds === undefined ? {} : { bounds: logicalBounds }),
      isSecureField: isWindowsSecureField(element),
    }
  }

  private orsusPids(explicit: readonly number[] | undefined): ReadonlySet<number> {
    return new Set([...this.resolveExcludedPids(), ...(explicit ?? [])])
  }

  /** All visible top-level windows, front first; empty when Windows does not list them. */
  private async screenWindows(signal: AbortSignal): Promise<readonly WindowsScreenWindow[]> {
    try {
      return await this.backend.listWindows(signal)
    } catch (error) {
      signal.throwIfAborted()
      this.log?.(`[host-screen.windows] the window list could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  private isOrsusWindow(window: WindowsScreenWindow, pids: ReadonlySet<number>): boolean {
    return pids.has(window.pid)
      || (this.resolveOrsusHwnds?.() ?? []).some(hwnd => hwndKey(hwnd) === hwndKey(window.hwnd))
  }

  private async affinityOf(hwnd: WindowsHwnd, signal: AbortSignal): Promise<number> {
    try {
      return await this.backend.getWindowDisplayAffinity(hwnd, signal)
    } catch (error) {
      signal.throwIfAborted()
      this.log?.(`[host-screen.windows] display affinity of ${hwndKey(hwnd)} could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return 0
    }
  }

  /** Orsus windows that would appear in a picture, reusing cached affinities within one snapshot. */
  private async exposedWindows(
    windows: readonly WindowsScreenWindow[],
    pids: ReadonlySet<number>,
    signal: AbortSignal,
    affinities = new Map<string, number>(),
  ): Promise<WindowsScreenWindow[]> {
    const exposed: WindowsScreenWindow[] = []
    for (const window of windows) {
      if (window.minimized || window.cloaked || !this.isOrsusWindow(window, pids)) continue
      const key = hwndKey(window.hwnd)
      let affinity = affinities.get(key)
      if (affinity === undefined) {
        affinity = await this.affinityOf(window.hwnd, signal)
        affinities.set(key, affinity)
      }
      if (affinity !== WDA_EXCLUDEFROMCAPTURE) exposed.push(window)
    }
    return exposed
  }

  /**
   * Leave Orsus windows out of the next picture: directly for windows of this process, otherwise through their owner.
   * @returns excluded window count and the latest window/affinity snapshot for pre-capture masking.
   */
  private async protectOrsusWindows(
    pids: ReadonlySet<number>,
    signal: AbortSignal,
  ): Promise<{
    readonly excludedWindowCount: number
    readonly windows: readonly WindowsScreenWindow[]
    readonly affinities: Map<string, number>
  }> {
    let windows = await this.screenWindows(signal)
    let affinities = new Map<string, number>()
    const exposed = await this.exposedWindows(windows, pids, signal, affinities)
    let refused = 0
    for (const window of exposed) {
      const key = hwndKey(window.hwnd)
      const previousAffinity = affinities.get(key) ?? await this.affinityOf(window.hwnd, signal)
      if (await this.backend.setWindowDisplayAffinity(window.hwnd, WDA_EXCLUDEFROMCAPTURE, signal)) {
        this.excludedWindows.set(key, { hwnd: window.hwnd, previousAffinity })
        affinities.set(key, WDA_EXCLUDEFROMCAPTURE)
      } else {
        refused += 1
      }
    }
    if (refused > 0 && this.requestWindowProtection !== undefined) {
      await this.requestWindowProtection('none', signal)
      for (let waited = 0; waited < this.config.windowProtectionWaitMs; waited += STEP_ASIDE_POLL_MS) {
        windows = await this.screenWindows(signal)
        affinities = new Map<string, number>()
        if ((await this.exposedWindows(windows, pids, signal, affinities)).length === 0) break
        await this.sleep(STEP_ASIDE_POLL_MS, signal)
      }
    }
    return {
      excludedWindowCount: windows.filter(window => this.isOrsusWindow(window, pids)).length,
      windows,
      affinities,
    }
  }

  /** Where on `monitor` an unprotected Orsus window is really visible, in virtual-desktop pixels. */
  private async exposedRegions(
    pids: ReadonlySet<number>,
    monitor: WindowsMonitorInfo,
    signal: AbortSignal,
    snapshot?: {
      readonly windows: readonly WindowsScreenWindow[]
      readonly affinities: Map<string, number>
    },
  ): Promise<DisplayBounds[]> {
    const windows = snapshot?.windows ?? await this.screenWindows(signal)
    const affinities = snapshot?.affinities ?? new Map<string, number>()
    const exposed = new Set(await this.exposedWindows(windows, pids, signal, affinities))
    const regions: DisplayBounds[] = []
    for (const [index, window] of windows.entries()) {
      // A click-through window is an overlay drawn over other programs; painting its frame would hide them all.
      if (!exposed.has(window) || window.clickThrough) continue
      const onMonitor = intersect(window.bounds, monitor.pixelBounds)
      let visible = onMonitor === undefined ? [] : [onMonitor]
      for (const above of windows.slice(0, index)) {
        if (above.minimized || above.cloaked || above.seeThrough) continue
        if (!visible.some(part => intersect(part, above.bounds) !== undefined)) continue
        const aboveKey = hwndKey(above.hwnd)
        let aboveAffinity = affinities.get(aboveKey)
        if (aboveAffinity === undefined) {
          aboveAffinity = await this.affinityOf(above.hwnd, signal)
          affinities.set(aboveKey, aboveAffinity)
        }
        // A window left out of the capture hides nothing in the picture.
        if (aboveAffinity === WDA_EXCLUDEFROMCAPTURE) continue
        visible = visible.flatMap(part => subtract(part, above.bounds))
      }
      regions.push(...visible)
    }
    return regions
  }

  private isOrsusAtInList(
    point: { readonly x: number; readonly y: number },
    windows: readonly WindowsScreenWindow[],
    pids: ReadonlySet<number>,
  ): boolean {
    const hit = windows.find(window => !window.minimized && !window.cloaked && !window.clickThrough
      && intersect(window.bounds, { x: point.x, y: point.y, width: 1, height: 1 }) !== undefined)
    return hit !== undefined && this.isOrsusWindow(hit, pids)
  }

  private underlyingNonOrsusWindowFromList(
    point: { readonly x: number; readonly y: number },
    windows: readonly WindowsScreenWindow[],
    pids: ReadonlySet<number>,
  ): WindowsScreenWindow | undefined {
    return windows.find(window =>
      !window.minimized
      && !window.cloaked
      && !window.clickThrough
      && !this.isOrsusWindow(window, pids)
      && intersect(window.bounds, { x: point.x, y: point.y, width: 1, height: 1 }) !== undefined,
    )
  }

  /**
   * Let the action reach the window that the picture showed: raise it above Orsus, then ask Orsus to make room.
   * An Orsus window that stays there takes the input like any other window.
   * @returns whether the window order changed.
   */
  private async keepOffOrsus(
    points: readonly { readonly x: number; readonly y: number }[],
    signal: AbortSignal,
  ): Promise<boolean> {
    const pids = this.orsusPids(this.config.orsusProcessPids)
    const checkPoints = async (): Promise<{ readonly onOrsus: boolean; readonly windows: readonly WindowsScreenWindow[] }> => {
      const windows = await this.screenWindows(signal)
      const onOrsus = points.some(point => this.isOrsusAtInList(point, windows, pids))
      return { onOrsus, windows }
    }
    const initial = await checkPoints()
    if (!initial.onOrsus) return false
    const first = points[0]
    if (first !== undefined) {
      const underlying = this.underlyingNonOrsusWindowFromList(first, initial.windows, pids)
      if (underlying !== undefined) {
        await this.requestFront(underlying.hwnd, signal)
        if (!(await checkPoints()).onOrsus) return true
      }
    }
    await clearOrsusAway({
      request: this.requestWindowProtection,
      isClear: async () => !(await checkPoints()).onOrsus,
      waitMs: this.config.windowProtectionWaitMs,
      sleep: this.sleep,
      signal,
    })
    return true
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

  private canAttemptTier1(
    action: DriverInputAction,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    targetElement: WindowsUiaElementInfo | undefined,
  ): boolean {
    if (action.kind === 'click' && targetPoint !== undefined) {
      const button = action.mouseButton ?? 'left'
      const clickCount = action.clickCount ?? 1
      const hasModifiers = (action.modifiers?.length ?? 0) > 0
      const canInvoke = targetElement?.supportsInvokePattern === true || targetElement?.supportsTogglePattern === true
      return button === 'left' && clickCount === 1 && !hasModifiers && canInvoke
    }
    if (action.kind === 'setValue' && targetElement?.supportsValuePattern === true) {
      return true
    }
    return false
  }

  private async tryDispatchTier1(
    action: DriverInputAction,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    targetElement: WindowsUiaElementInfo | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!this.canAttemptTier1(action, targetPoint, targetElement)) return false
    if (action.kind === 'click' && targetPoint !== undefined) {
      return await this.backend.uiaInvokeAtPoint(targetPoint.x, targetPoint.y, signal)
    }
    if (action.kind === 'setValue') {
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
        // Wheel messages carry screen coordinates; the conversion only tells whether posting can reach this window.
        if (targetPoint === undefined
          || await this.backend.screenToClient(hwnd, targetPoint.x, targetPoint.y, signal) === undefined) return false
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

  /** The frontmost window that is not Orsus's own, as text. */
  async readFrontWindow(signal?: AbortSignal): Promise<DriverWindowText | undefined> {
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    await this.requireActiveDesktop(combined)
    await this.refreshMonitors(combined)
    const pids = this.orsusPids(this.config.orsusProcessPids)
    const windows = await this.screenWindows(combined)
    const front = await this.backend.getForegroundWindow(combined)
    const usable = windows.filter(window => !window.minimized && !window.cloaked && !this.isOrsusWindow(window, pids))
    const target = usable.find(window => front !== undefined && hwndKey(window.hwnd) === hwndKey(front))
      ?? usable.find(window => window.toolWindow !== true) ?? usable[0]
    if (target === undefined) return undefined
    const centerX = target.bounds.x + target.bounds.width / 2
    const centerY = target.bounds.y + target.bounds.height / 2
    const monitor = this.cachedMonitors.find(({ pixelBounds: area }) => centerX >= area.x && centerX < area.x + area.width
      && centerY >= area.y && centerY < area.y + area.height) ?? await this.resolveMonitor(undefined, combined)
    const scale = monitor.dpiX / 96
    const nodes = await this.backend.readWindowTree(target.hwnd, combined)
    return {
      displayId: monitor.id,
      elements: nodes.map(node => ({
        role: node.role,
        name: node.name,
        x: Math.round((node.pixelBounds.x - monitor.pixelBounds.x) / scale),
        y: Math.round((node.pixelBounds.y - monitor.pixelBounds.y) / scale),
        width: Math.round(node.pixelBounds.width / scale),
        height: Math.round(node.pixelBounds.height / scale),
      })),
    }
  }

  private async requireActiveDesktop(signal: AbortSignal): Promise<void> {
    const locked = await this.backend.isSessionLocked(signal)
    if (locked === true) throw new HostScreenDriverError('SCREEN_LOCKED', WINDOWS_PROBLEMS.locked)
  }

  private async assertKeyboardFocus(expected: WindowsUiaElementInfo | undefined, signal: AbortSignal): Promise<void> {
    const focus = await this.backend.getFocusedElement(signal)
    if (!focus || isWindowsSecureField(focus)) {
      throw new HostScreenDriverError('SECURE_FIELD_REFUSED', 'Windows cannot confirm an unprotected focused input.')
    }
    if (!expected?.pid || expected.pid !== focus.pid
      || (expected.hwnd && focus.hwnd && hwndKey(expected.hwnd) !== hwndKey(focus.hwnd))) {
      throw new HostScreenDriverError('FOCUS_MOVED', 'Keyboard focus moved. Select the intended input again.')
    }
  }

  private async sendChecked(records: readonly Win32SendInputRecord[], signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const sent = await this.backend.sendInputs(records, signal)
    if (sent !== records.length) {
      throw new HostScreenDriverError(
        'INPUT_PARTIAL',
        'Windows accepted ' + String(sent) + ' of ' + String(records.length) + ' input events. Check the window before repeating it; security software or a window running as administrator can block input.',
      )
    }
  }

  private async pressModifierVks(vks: readonly number[], signal: AbortSignal): Promise<void> {
    if (vks.length === 0) return
    const records: Win32KeyboardInputRecord[] = []
    for (const vk of vks) {
      this.heldModifiers.add(vk)
      records.push(this.makeKeyVkRecord(vk, false))
    }
    await this.sendChecked(records, signal)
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
    await this.sendChecked(records, signal)
    for (const vk of vks) {
      this.heldModifiers.delete(vk)
    }
  }

  private splitTextChunks(text: string): string[] {
    const maxUnits = this.config.textChunkSize
    if (text.length <= maxUnits) return [text]
    const chunks: string[] = []
    let offset = 0
    while (offset < text.length) {
      let end = Math.min(text.length, offset + maxUnits)
      if (end < text.length) {
        const lead = text.charCodeAt(end - 1)
        const trail = text.charCodeAt(end)
        if (lead >= 0xd800 && lead <= 0xdbff && trail >= 0xdc00 && trail <= 0xdfff) {
          end = end - 1 > offset ? end - 1 : Math.min(text.length, end + 1)
        }
      }
      chunks.push(text.slice(offset, end))
      offset = end
    }
    return chunks
  }

  private async sendUnicodeText(text: string, signal: AbortSignal): Promise<void> {
    if (text.length === 0) return
    const chunks = this.splitTextChunks(text)
    const intervalMs = this.config.textEventIntervalMs
    for (let i = 0; i < chunks.length; i += 1) {
      signal.throwIfAborted()
      const chunk = chunks[i]
      if (chunk !== undefined && chunk.length > 0) {
        await this.sendChecked(this.makeUnicodeKeyRecords(chunk), signal)
      }
      if (intervalMs > 0 && i + 1 < chunks.length) {
        await this.sleep(intervalMs, signal)
      }
    }
  }

  private async dispatchTier3(
    monitor: WindowsMonitorInfo,
    action: DriverInputAction,
    targetPoint: { readonly x: number; readonly y: number } | undefined,
    targetElement: WindowsUiaElementInfo | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const shouldRestoreCursor = this.config.preserveUserFocus
      && (action.kind === 'click' || action.kind === 'drag' || action.kind === 'scroll')
    const savedCursor = shouldRestoreCursor ? await this.backend.getCursorPosition(signal) : undefined
    const restoreCursorIfNeeded = async (movedTo: { readonly x: number; readonly y: number }): Promise<void> => {
      if (savedCursor === undefined || signal.aborted) return
      if (savedCursor.x === movedTo.x && savedCursor.y === movedTo.y) return
      await this.sendChecked([this.makeAbsoluteMouseRecord(savedCursor.x, savedCursor.y, 0)], signal)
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
          await this.sendChecked([this.makeAbsoluteMouseRecord(pt.x, pt.y, flags.down)], signal)
          await this.sendChecked([this.makeAbsoluteMouseRecord(pt.x, pt.y, flags.up)], signal)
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
        await this.sendChecked([this.makeAbsoluteMouseRecord(fromPt.x, fromPt.y, flags.down)], signal)

        for (let step = 1; step <= steps; step += 1) {
          signal.throwIfAborted()
          const ratio = step / steps
          const stepX = Math.round(fromPt.x + (toPt.x - fromPt.x) * ratio)
          const stepY = Math.round(fromPt.y + (toPt.y - fromPt.y) * ratio)
          if (stepDelayMs > 0) {
            await this.sleep(stepDelayMs, signal)
          }
          await this.sendChecked([this.makeAbsoluteMouseRecord(stepX, stepY, 0)], signal)
        }

        await this.sendChecked([this.makeAbsoluteMouseRecord(toPt.x, toPt.y, flags.up)], signal)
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
        await this.sendChecked(records, signal)
        await restoreCursorIfNeeded(pt)
        return
      }
      case 'hover': {
        const pt = targetPoint ?? (() => {
          const converted = this.logicalToPhysicalPoint(monitor, action.x, action.y)
          return { x: converted.physX, y: converted.physY }
        })()
        await this.sendChecked([this.makeAbsoluteMouseRecord(pt.x, pt.y, 0)], signal)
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
          await this.sendChecked([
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
          await this.sendChecked([this.makeAbsoluteMouseRecord(targetPoint.x, targetPoint.y, flags.down)], signal)
          await this.sendChecked([this.makeAbsoluteMouseRecord(targetPoint.x, targetPoint.y, flags.up)], signal)
          this.heldButtons.delete('left')
        }
        await this.assertKeyboardFocus(targetElement, signal)
        // Select all (Ctrl+A) and replace with tagged Unicode input.
        await this.pressModifierVks([WIN32_VIRTUAL_KEYS.VK_CONTROL], signal)
        await this.sendChecked([
          this.makeKeyVkRecord(VK_A, false),
          this.makeKeyVkRecord(VK_A, true),
        ], signal)
        await this.releaseModifierVks([WIN32_VIRTUAL_KEYS.VK_CONTROL], signal)
        if (action.value.length === 0) {
          await this.sendChecked([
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
    await this.sendChecked(records, signal)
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
    this.lastTargetHwnd = undefined
    this.lastTargetPid = undefined
    this.lastTargetPoint = undefined
    this.lastHookPointer = undefined
    unsub()
  }

  private handleLowLevelHookEvent(event: WindowsLowLevelHookEvent): void {
    if (this.disposed) return
    if (isSyntheticLowLevelHookEvent(event, this.syntheticTag)) {
      this.ignoredSyntheticCount += 1
      return
    }
    if (event.kind === 'keyboard' && event.vkCode === 0) {
      void this.forwardActivityHookIfPerson(event)
      return
    }
    this.emitTranslatedHookEvent(event)
  }

  private async forwardActivityHookIfPerson(event: WindowsLowLevelKeyboardHookEvent): Promise<void> {
    let suppress = false
    try {
      const signal = this.lifetime.signal
      const pids = this.orsusPids(this.config.orsusProcessPids)
      const [cursor, foreground, windows] = await Promise.all([
        this.backend.getCursorPosition(signal),
        this.backend.getForegroundWindow(signal),
        this.backend.listWindows(signal),
      ])
      if (cursor !== undefined && windows.length > 0 && this.isOrsusAtInList(cursor, windows, pids)) {
        if (foreground !== undefined) {
          const root = await this.rootOf(foreground, signal)
          const orsusHwnds = this.resolveOrsusHwnds?.() ?? []
          const fgWindow = windows.find(window =>
            hwndKey(window.hwnd) === hwndKey(foreground)
            || (root !== undefined && hwndKey(window.hwnd) === hwndKey(root)),
          )
          const fgToken = fgWindow !== undefined ? undefined : await this.backend.getWindowProcessToken(foreground, signal)
          const fgIsOrsus = (fgWindow !== undefined && this.isOrsusWindow(fgWindow, pids))
            || (fgToken !== undefined && pids.has(fgToken.pid))
            || orsusHwnds.some(h => hwndKey(h) === hwndKey(foreground) || (root !== undefined && hwndKey(h) === hwndKey(root)))
          suppress = fgIsOrsus || event.mouseButtonDown === true
        } else if (event.mouseButtonDown === true) {
          suppress = true
        }
      }
    } catch (_error) {
      // Fail-safe: when cursor or foreground ownership cannot be verified, treat activity as person takeover.
      suppress = false
    }
    if (suppress || this.disposed) return
    this.emitTranslatedHookEvent(event)
  }

  private emitTranslatedHookEvent(event: WindowsLowLevelHookEvent): void {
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
            const fromLogical = event.fromX !== undefined && event.fromY !== undefined
              ? this.physicalToLogicalPoint(event.fromX, event.fromY)
              : undefined
            if (
              fromLogical === undefined
              && event.dx === undefined
              && event.dy === undefined
              && this.lastHookPointer !== undefined
            ) {
              const distance = Math.hypot(logical.x - this.lastHookPointer.x, logical.y - this.lastHookPointer.y)
              if (distance <= this.config.pointerNoisePx) {
                return undefined
              }
            }
            const baseline = fromLogical ?? this.lastHookPointer
            const dx = event.dx ?? (baseline === undefined ? 0 : logical.x - baseline.x)
            const dy = event.dy ?? (baseline === undefined ? 0 : logical.y - baseline.y)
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
            return { kind: 'key', key: event.vkCode === 0 ? 'Activity' : win32VirtualKeyToKeyName(event.vkCode), pressed: true }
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
    this.lastPointInspection = undefined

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
    pollIntervalMs: config.monitorPollIntervalMs,
    displayPollIntervalMs: config.displayPollIntervalMs,
    pointerNoisePx: config.pointerNoisePx,
    log: options.log,
  })
  return new WindowsHostScreenDriver(config, backend, options)
}
