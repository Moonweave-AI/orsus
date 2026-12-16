/**
 * Typed Win32, UI Automation, and Windows.Graphics.Capture / DXGI native backend seam
 * for the Windows host-screen driver (CU-4).
 *
 * Isolates all Win32 FFI / OS interactions behind {@link WindowsNativeBackend} so:
 * - On `win32`, {@link createLiveWin32Backend} lazily loads optional `koffi` bindings with
 *   actionable diagnostics and zero import-time side effects on macOS/Linux.
 * - On every OS in CI and unit tests, callers inject a deterministic mock backend exercising
 *   build verification, `WDA_EXCLUDEFROMCAPTURE`, 3-tier input, low-level hooks, `IsPassword`,
 *   UIPI elevation checks, and display/DPI change notifications.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/windows/win32-backend
 */

import { release } from 'node:os'
import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { DisplayBounds, DisplayId, DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { HostScreenDriverError, type HostScreenImageMimeType } from '../../types.ts'

/** Minimum Windows 10 build (version 2004) required for `WDA_EXCLUDEFROMCAPTURE`. */
export const MIN_WIN10_EXCLUDE_CAPTURE_BUILD = 19041

/** `SetWindowDisplayAffinity` flag removing display capture affinity restrictions. */
export const WDA_NONE = 0x00000000

/** `SetWindowDisplayAffinity` flag excluding an HWND from screen capture on Windows 10 2004+. */
export const WDA_EXCLUDEFROMCAPTURE = 0x00000011

/** Standard Windows baseline DPI (100% scale factor = 96 DPI). */
export const WIN32_DEFAULT_DPI = 96

/** `MSLLHOOKSTRUCT.flags` bit set when a mouse event was injected via `SendInput`. */
export const LLMHF_INJECTED = 0x00000001

/** `MSLLHOOKSTRUCT.flags` bit set when a mouse event was injected from a lower integrity level. */
export const LLMHF_LOWER_IL_INJECTED = 0x00000002

/** `KBDLLHOOKSTRUCT.flags` bit set when a keyboard event was injected via `SendInput`. */
export const LLKHF_INJECTED = 0x00000010

/** `KBDLLHOOKSTRUCT.flags` bit set when a keyboard event was injected from a lower integrity level. */
export const LLKHF_LOWER_IL_INJECTED = 0x00000020

/** UI Automation property identifier for `IsPassword` (`UIA_IsPasswordPropertyId`). */
export const UIA_IS_PASSWORD_PROPERTY_ID = 30019

/** Win32 window message constants used by Tier-2 `PostMessageW`, low-level hooks, and display events. */
export const WIN32_MESSAGES = Object.freeze({
  WM_DISPLAYCHANGE: 0x007e,
  WM_DPICHANGED: 0x02e0,
  WM_KEYDOWN: 0x0100,
  WM_KEYUP: 0x0101,
  WM_CHAR: 0x0102,
  WM_SYSKEYDOWN: 0x0104,
  WM_SYSKEYUP: 0x0105,
  WM_MOUSEMOVE: 0x0200,
  WM_LBUTTONDOWN: 0x0201,
  WM_LBUTTONUP: 0x0202,
  WM_LBUTTONDBLCLK: 0x0203,
  WM_RBUTTONDOWN: 0x0204,
  WM_RBUTTONUP: 0x0205,
  WM_MBUTTONDOWN: 0x0207,
  WM_MBUTTONUP: 0x0208,
  WM_MOUSEWHEEL: 0x020a,
  WM_MOUSEHWHEEL: 0x020e,
  WHEEL_DELTA: 120,
})

/** Win32 virtual-key codes used for modifiers, keys, and `WH_KEYBOARD_LL` translation. */
export const WIN32_VIRTUAL_KEYS = Object.freeze({
  VK_BACK: 0x08,
  VK_TAB: 0x09,
  VK_RETURN: 0x0d,
  VK_SHIFT: 0x10,
  VK_CONTROL: 0x11,
  VK_MENU: 0x12,
  VK_ESCAPE: 0x1b,
  VK_SPACE: 0x20,
  VK_PRIOR: 0x21,
  VK_NEXT: 0x22,
  VK_END: 0x23,
  VK_HOME: 0x24,
  VK_LEFT: 0x25,
  VK_UP: 0x26,
  VK_RIGHT: 0x27,
  VK_DOWN: 0x28,
  VK_DELETE: 0x2e,
  VK_LWIN: 0x5b,
  VK_RWIN: 0x5c,
  VK_F1: 0x70,
  VK_F2: 0x71,
  VK_F3: 0x72,
  VK_F4: 0x73,
  VK_F5: 0x74,
  VK_F6: 0x75,
  VK_F7: 0x76,
  VK_F8: 0x77,
  VK_F9: 0x78,
  VK_F10: 0x79,
  VK_F11: 0x7a,
  VK_F12: 0x7b,
  VK_LSHIFT: 0xa0,
  VK_RSHIFT: 0xa1,
  VK_LCONTROL: 0xa2,
  VK_RCONTROL: 0xa3,
  VK_LMENU: 0xa4,
  VK_RMENU: 0xa5,
})

/** Win32 `INPUT.type` discriminants for `SendInput`. */
export const WIN32_INPUT_TYPES = Object.freeze({
  INPUT_MOUSE: 0,
  INPUT_KEYBOARD: 1,
})

/** Win32 `MOUSEINPUT.dwFlags` bitmask constants for `SendInput`. */
export const WIN32_MOUSEEVENTF = Object.freeze({
  MOVE: 0x0001,
  LEFTDOWN: 0x0002,
  LEFTUP: 0x0004,
  RIGHTDOWN: 0x0008,
  RIGHTUP: 0x0010,
  MIDDLEDOWN: 0x0020,
  MIDDLEUP: 0x0040,
  WHEEL: 0x0800,
  HWHEEL: 0x1000,
  VIRTUALDESK: 0x4000,
  ABSOLUTE: 0x8000,
})

/** Win32 `KEYBDINPUT.dwFlags` bitmask constants for `SendInput`. */
export const WIN32_KEYEVENTF = Object.freeze({
  EXTENDEDKEY: 0x0001,
  KEYUP: 0x0002,
  UNICODE: 0x0004,
})

/** Windows mandatory integrity level RIDs used for UIPI comparison. */
export const WIN32_INTEGRITY_LEVELS = Object.freeze({
  UNTRUSTED: 0x0000,
  LOW: 0x1000,
  MEDIUM: 0x2000,
  MEDIUM_PLUS: 0x2100,
  HIGH: 0x3000,
  SYSTEM: 0x4000,
})

/** Win32 native handle (`HWND` or `HMONITOR`) represented as integer or 64-bit bigint. */
export type WindowsHwnd = number | bigint

/** Parsed Windows OS version and build number used to verify `WDA_EXCLUDEFROMCAPTURE` support. */
export interface WindowsBuildInfo {
  /** Major OS version (for example `10` for Windows 10 and Windows 11). */
  readonly major: number
  /** Minor OS version (for example `0`). */
  readonly minor: number
  /** OS build number (for example `19041`, `22631`, or `18363`). */
  readonly build: number
  /** Optional raw version string such as `os.release()`. */
  readonly release?: string | undefined
}

/** Active Windows monitor metadata with physical desktop pixels and per-monitor DPI. */
export interface WindowsMonitorInfo {
  /** Stable display identifier exposed through {@link DisplayInfo.id}. */
  readonly id: DisplayId
  /** Native `HMONITOR` handle passed to `captureMonitorFrame`. */
  readonly hmonitor: WindowsHwnd
  /** Human-readable monitor device or friendly name. */
  readonly name: string
  /** Physical pixel bounding rectangle on the virtual desktop. */
  readonly pixelBounds: DisplayBounds
  /** Effective horizontal DPI reported by `GetDpiForMonitor` (for example `96`, `144`, `192`). */
  readonly dpiX: number
  /** Effective vertical DPI reported by `GetDpiForMonitor`. */
  readonly dpiY: number
  /** Whether this monitor is the Windows primary display. */
  readonly primary: boolean
}

/** Top-level Orsus window descriptor used to apply and restore `WDA_EXCLUDEFROMCAPTURE`. */
export interface WindowsWindowRecord {
  /** Native Win32 `HWND`. */
  readonly hwnd: WindowsHwnd
  /** Owning process identifier. */
  readonly pid: number
  /** Optional Orsus window role for diagnostics (`'main' | 'bar' | 'overlay' | 'other'`). */
  readonly role?: 'main' | 'bar' | 'overlay' | 'other' | undefined
  /** Existing window display affinity prior to exclusion, when already queried. */
  readonly displayAffinity?: number | undefined
}

/** Full-resolution monitor frame returned by DXGI Desktop Duplication / Windows.Graphics.Capture. */
export type WindowsCapturedFrame =
  | {
    readonly encoding: 'encoded'
    /** Encoded PNG, WebP, or JPEG bytes. */
    readonly bytes: Uint8Array
    /** Media type of `bytes`. */
    readonly mimeType: HostScreenImageMimeType
    /** Full-resolution pixel width. */
    readonly pixelWidth: number
    /** Full-resolution pixel height. */
    readonly pixelHeight: number
    /** Optional capture timestamp in epoch ms. */
    readonly capturedAt?: number | undefined
  }
  | {
    readonly encoding: 'raw-bgra' | 'raw-rgba'
    /** Raw 4-channel pixel buffer (`pixelWidth * pixelHeight * 4` bytes). */
    readonly bytes: Uint8Array
    /** Full-resolution pixel width. */
    readonly pixelWidth: number
    /** Full-resolution pixel height. */
    readonly pixelHeight: number
    /** Optional capture timestamp in epoch ms. */
    readonly capturedAt?: number | undefined
  }

/** Windows process token elevation and mandatory integrity level snapshot. */
export interface WindowsTokenElevation {
  /** Process identifier that owns this token. */
  readonly pid: number
  /** True when the token has Administrator / UAC elevation (`TokenElevation.TokenIsElevated !== 0`). */
  readonly elevated: boolean
  /** Mandatory integrity level RID (`0x2000` Medium, `0x3000` High, `0x4000` System). */
  readonly integrityLevel: number
  /** True when `OpenProcess` / `OpenProcessToken` failed with `ERROR_ACCESS_DENIED` (higher privilege/PPL target). */
  readonly accessDenied?: boolean | undefined
}

/** Result of comparing Orsus's process token against a target window's token for UIPI restrictions. */
export interface WindowsElevationAssessment {
  /** True when Windows User Interface Privilege Isolation (UIPI) blocks input to the target window. */
  readonly blockedByUipi: boolean
  /** Whether the current Orsus process token is elevated. */
  readonly processElevated: boolean
  /** Mandatory integrity level RID of the current Orsus process. */
  readonly processIntegrityLevel: number
  /** Target HWND evaluated, when available. */
  readonly targetHwnd?: WindowsHwnd | undefined
  /** Target owning PID evaluated, when available. */
  readonly targetPid?: number | undefined
  /** Whether the target window's process token is elevated. */
  readonly targetElevated: boolean
  /** Mandatory integrity level RID of the target window's process. */
  readonly targetIntegrityLevel: number
  /** Actionable human-readable explanation when `blockedByUipi` is `true`. */
  readonly reason?: string | undefined
}

/** UI Automation element metadata returned by point hit-testing or focus queries. */
export interface WindowsUiaElementInfo {
  /** Owning top-level or control `HWND` when available. */
  readonly hwnd?: WindowsHwnd | undefined
  /** Owning process identifier when available. */
  readonly pid?: number | undefined
  /** Owning application or process display name. */
  readonly processName?: string | undefined
  /** Canonical executable path when available. */
  readonly executablePath?: string | undefined
  /** UIA `ControlType` programmatic name (for example `'ControlType.Button'` or `'PasswordBox'`). */
  readonly controlType?: string | undefined
  /** Optional Win32/UIA `ClassName` (for example `'PasswordBox'`). */
  readonly className?: string | undefined
  /** UIA `Name` property. */
  readonly name?: string | undefined
  /** UIA `AutomationId` property. */
  readonly automationId?: string | undefined
  /** Bounding rectangle in virtual-desktop physical pixels when available. */
  readonly pixelBounds?: DisplayBounds | undefined
  /** UIA `IsPassword` property (`UIA_IS_PASSWORD_PROPERTY_ID = 30019`). */
  readonly isPassword?: boolean | undefined
  /** Explicit secure-field marker when determined by UIA or credential UI classification. */
  readonly isSecureField?: boolean | undefined
  /** Whether the control exposes UIA `InvokePattern`. */
  readonly supportsInvokePattern?: boolean | undefined
  /** Whether the control exposes UIA `TogglePattern`. */
  readonly supportsTogglePattern?: boolean | undefined
  /** Whether the control exposes UIA `ValuePattern`. */
  readonly supportsValuePattern?: boolean | undefined
  /** Whether the control exposes UIA `ScrollPattern`. */
  readonly supportsScrollPattern?: boolean | undefined
}

/** One Win32 `PostMessageW` packet for Tier-2 per-window input delivery. */
export interface Win32PostMessage {
  /** Win32 `WM_*` message identifier. */
  readonly msg: number
  /** Message `wParam` payload. */
  readonly wParam: number
  /** Message `lParam` payload (for example packed client coordinates). */
  readonly lParam: number
}

/** One Win32 `INPUT_MOUSE` record dispatched through Tier-3 `SendInput`. */
export interface Win32MouseInputRecord {
  /** Discriminant equal to `WIN32_INPUT_TYPES.INPUT_MOUSE` (`0`). */
  readonly type: typeof WIN32_INPUT_TYPES.INPUT_MOUSE
  /** Normalized virtual-desktop X (`0..65535`) when `MOUSEEVENTF_ABSOLUTE` is set, else relative delta. */
  readonly dx: number
  /** Normalized virtual-desktop Y (`0..65535`) when `MOUSEEVENTF_ABSOLUTE` is set, else relative delta. */
  readonly dy: number
  /** Wheel delta (`WHEEL_DELTA * lines`) or button data. */
  readonly mouseData: number
  /** Bitwise OR of `WIN32_MOUSEEVENTF` flags. */
  readonly dwFlags: number
  /** Event timestamp (`0` lets Windows supply system tick time). */
  readonly time: number
  /** 64-bit `ULONG_PTR` synthetic tag (`BigInt(config.syntheticEventTag)`). */
  readonly dwExtraInfo: bigint
  /** Optional physical desktop pixel X corresponding to `dx`. */
  readonly screenX?: number | undefined
  /** Optional physical desktop pixel Y corresponding to `dy`. */
  readonly screenY?: number | undefined
}

/** One Win32 `INPUT_KEYBOARD` record dispatched through Tier-3 `SendInput`. */
export interface Win32KeyboardInputRecord {
  /** Discriminant equal to `WIN32_INPUT_TYPES.INPUT_KEYBOARD` (`1`). */
  readonly type: typeof WIN32_INPUT_TYPES.INPUT_KEYBOARD
  /** Virtual-key code (`0` when `KEYEVENTF_UNICODE` is set). */
  readonly wVk: number
  /** Hardware scan code or UTF-16 code unit when `KEYEVENTF_UNICODE` is set. */
  readonly wScan: number
  /** Bitwise OR of `WIN32_KEYEVENTF` flags. */
  readonly dwFlags: number
  /** Event timestamp (`0` lets Windows supply system tick time). */
  readonly time: number
  /** 64-bit `ULONG_PTR` synthetic tag (`BigInt(config.syntheticEventTag)`). */
  readonly dwExtraInfo: bigint
}

/** Discriminated Win32 `INPUT` record accepted by `SendInput`. */
export type Win32SendInputRecord = Win32MouseInputRecord | Win32KeyboardInputRecord

/** Raw `WH_MOUSE_LL` (`MSLLHOOKSTRUCT`) event emitted by the Windows low-level mouse hook. */
export interface WindowsLowLevelMouseHookEvent {
  /** Hook event discriminant. */
  readonly kind: 'mouse'
  /** Win32 mouse message (`WM_MOUSEMOVE`, `WM_LBUTTONDOWN`, etc.). */
  readonly message: number
  /** Physical desktop X coordinate (`MSLLHOOKSTRUCT.pt.x`). */
  readonly x: number
  /** Physical desktop Y coordinate (`MSLLHOOKSTRUCT.pt.y`). */
  readonly y: number
  /** Hook flags (`LLMHF_INJECTED`, `LLMHF_LOWER_IL_INJECTED`). */
  readonly flags: number
  /** 64-bit `MSLLHOOKSTRUCT.dwExtraInfo` tag. */
  readonly dwExtraInfo: bigint
  /** Optional explicit horizontal delta in logical pixels when precomputed by the hook bridge. */
  readonly dx?: number | undefined
  /** Optional explicit vertical delta in logical pixels when precomputed by the hook bridge. */
  readonly dy?: number | undefined
  /** Optional event timestamp in ms (`MSLLHOOKSTRUCT.time`). */
  readonly time?: number | undefined
}

/** Raw `WH_KEYBOARD_LL` (`KBDLLHOOKSTRUCT`) event emitted by the Windows low-level keyboard hook. */
export interface WindowsLowLevelKeyboardHookEvent {
  /** Hook event discriminant. */
  readonly kind: 'keyboard'
  /** Win32 keyboard message (`WM_KEYDOWN`, `WM_KEYUP`, `WM_SYSKEYDOWN`, `WM_SYSKEYUP`). */
  readonly message: number
  /** Virtual-key code (`KBDLLHOOKSTRUCT.vkCode`). */
  readonly vkCode: number
  /** Optional hardware scan code (`KBDLLHOOKSTRUCT.scanCode`). */
  readonly scanCode?: number | undefined
  /** Hook flags (`LLKHF_INJECTED`, `LLKHF_LOWER_IL_INJECTED`). */
  readonly flags: number
  /** 64-bit `KBDLLHOOKSTRUCT.dwExtraInfo` tag. */
  readonly dwExtraInfo: bigint
  /** Optional event timestamp in ms (`KBDLLHOOKSTRUCT.time`). */
  readonly time?: number | undefined
}

/** Raw event delivered by `WH_MOUSE_LL` or `WH_KEYBOARD_LL`. */
export type WindowsLowLevelHookEvent = WindowsLowLevelMouseHookEvent | WindowsLowLevelKeyboardHookEvent

/** Display reconfiguration or DPI change notification (`WM_DISPLAYCHANGE` / `WM_DPICHANGED`). */
export interface WindowsDisplayNotification {
  /** Win32 message identifier (`WM_DISPLAYCHANGE` or `WM_DPICHANGED`). */
  readonly message: typeof WIN32_MESSAGES.WM_DISPLAYCHANGE | typeof WIN32_MESSAGES.WM_DPICHANGED
  /** Updated monitors if already enumerated by the notification bridge; omitted prompts re-enumeration. */
  readonly monitors?: readonly WindowsMonitorInfo[] | undefined
  /** Optional epoch ms timestamp when the notification was observed. */
  readonly changedAt?: number | undefined
}

/**
 * Typed native Win32 / UIA / WGC backend seam implemented by {@link createLiveWin32Backend}
 * on `win32` and injected with deterministic fakes in cross-platform unit tests.
 */
export interface WindowsNativeBackend {
  /**
   * Read the host Windows version and build number.
   * @returns parsed {@link WindowsBuildInfo}.
   */
  getWindowsBuildInfo(): WindowsBuildInfo
  /**
   * Enumerate active Windows monitors with physical pixel bounds and per-monitor DPI.
   * @param signal - optional cancellation signal.
   * @returns list of active monitors.
   */
  enumerateMonitors(signal?: AbortSignal): Promise<readonly WindowsMonitorInfo[]>
  /**
   * Read the current cursor position in physical virtual-desktop pixels (`GetCursorPos`).
   * @param signal - optional cancellation signal.
   * @returns cursor point, or `undefined` if unavailable.
   */
  getCursorPosition(signal?: AbortSignal): Promise<{ readonly x: number; readonly y: number } | undefined>
  /**
   * Enumerate visible top-level HWNDs owned by any process identifier in `pids`.
   * @param pids - process identifiers belonging to Orsus main, bar, and overlay windows.
   * @param signal - optional cancellation signal.
   * @returns matching window records.
   */
  listWindowsForPids(pids: readonly number[], signal?: AbortSignal): Promise<readonly WindowsWindowRecord[]>
  /**
   * Query the current display affinity of `hwnd` via `GetWindowDisplayAffinity`.
   * @param hwnd - target window handle.
   * @param signal - optional cancellation signal.
   * @returns current `WDA_*` affinity mask (`WDA_NONE` when unset).
   */
  getWindowDisplayAffinity(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<number>
  /**
   * Apply a display affinity flag (`WDA_EXCLUDEFROMCAPTURE` or `WDA_NONE`) to `hwnd`.
   * @param hwnd - target window handle.
   * @param affinity - target `WDA_*` affinity mask.
   * @param signal - optional cancellation signal.
   * @returns `true` when Windows accepted the affinity update.
   */
  setWindowDisplayAffinity(hwnd: WindowsHwnd, affinity: number, signal?: AbortSignal): Promise<boolean>
  /**
   * Capture a full-resolution frame for `hmonitor` via DXGI Desktop Duplication / WGC.
   * @param hmonitor - target native monitor handle.
   * @param signal - optional cancellation signal.
   * @returns captured full-resolution bytes and pixel dimensions.
   */
  captureMonitorFrame(hmonitor: WindowsHwnd, signal?: AbortSignal): Promise<WindowsCapturedFrame>
  /**
   * Hit-test UI Automation at physical virtual-desktop coordinates `(x, y)`.
   * @param x - physical desktop X coordinate.
   * @param y - physical desktop Y coordinate.
   * @param signal - optional cancellation signal.
   * @returns UIA element metadata, or `undefined` when nothing matched.
   */
  inspectElementAtPoint(x: number, y: number, signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined>
  /**
   * Query the currently focused UI Automation element (`AutomationElement.FocusedElement`).
   * @param signal - optional cancellation signal.
   * @returns focused UIA element metadata, or `undefined` when unavailable.
   */
  getFocusedElement(signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined>
  /**
   * Resolve the window handle at physical desktop coordinates (`WindowFromPoint`).
   * @param x - physical desktop X coordinate.
   * @param y - physical desktop Y coordinate.
   * @param signal - optional cancellation signal.
   * @returns matched HWND, or `undefined`.
   */
  windowFromPoint(x: number, y: number, signal?: AbortSignal): Promise<WindowsHwnd | undefined>
  /**
   * Resolve the currently active foreground window (`GetForegroundWindow`).
   * @param signal - optional cancellation signal.
   * @returns foreground HWND, or `undefined`.
   */
  getForegroundWindow(signal?: AbortSignal): Promise<WindowsHwnd | undefined>
  /**
   * Convert physical virtual-desktop coordinates to client coordinates of `hwnd` (`ScreenToClient`).
   * @param hwnd - target window handle.
   * @param x - physical desktop X coordinate.
   * @param y - physical desktop Y coordinate.
   * @param signal - optional cancellation signal.
   * @returns client-relative point, or `undefined` if conversion failed.
   */
  screenToClient(
    hwnd: WindowsHwnd,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<{ readonly x: number; readonly y: number } | undefined>
  /**
   * Inspect the current Orsus process token elevation and mandatory integrity level.
   * @param signal - optional cancellation signal.
   * @returns current process token elevation snapshot.
   */
  getCurrentProcessToken(signal?: AbortSignal): Promise<WindowsTokenElevation>
  /**
   * Inspect the process token elevation and integrity level for the process owning `hwnd`.
   * @param hwnd - target window handle.
   * @param signal - optional cancellation signal.
   * @returns target token snapshot, or `undefined` if the window no longer exists.
   */
  getWindowProcessToken(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<WindowsTokenElevation | undefined>
  /**
   * Execute Tier-1 UI Automation `InvokePattern` / `TogglePattern` at physical coordinates `(x, y)`.
   * @param x - physical desktop X coordinate.
   * @param y - physical desktop Y coordinate.
   * @param signal - optional cancellation signal.
   * @returns `true` when invoked via UIA without moving the pointer.
   */
  uiaInvokeAtPoint(x: number, y: number, signal?: AbortSignal): Promise<boolean>
  /**
   * Execute Tier-1 UI Automation `ValuePattern.SetValue` on the element at `point` or current focus.
   * @param point - optional physical desktop point; omitted targets the focused element.
   * @param value - replacement string value.
   * @param signal - optional cancellation signal.
   * @returns `true` when set via UIA without moving the pointer.
   */
  uiaSetValue(
    point: { readonly x: number; readonly y: number } | undefined,
    value: string,
    signal?: AbortSignal,
  ): Promise<boolean>
  /**
   * Execute Tier-2 `PostMessageW` packet delivery to `hwnd` without moving the physical pointer.
   * @param hwnd - target window handle.
   * @param messages - ordered Win32 messages to post.
   * @param signal - optional cancellation signal.
   * @returns `true` when all messages were posted successfully.
   */
  postWindowMessages(
    hwnd: WindowsHwnd,
    messages: readonly Win32PostMessage[],
    signal?: AbortSignal,
  ): Promise<boolean>
  /**
   * Execute Tier-3 `SendInput` delivery stamped with `dwExtraInfo`.
   * @param records - ordered `INPUT_MOUSE` / `INPUT_KEYBOARD` records.
   * @param signal - optional cancellation signal.
   * @returns number of input records accepted by Windows.
   */
  sendInputs(records: readonly Win32SendInputRecord[], signal?: AbortSignal): Promise<number>
  /**
   * Check whether the active Windows console desktop is locked (`OpenInputDesktop`).
   * @param signal - optional cancellation signal.
   * @returns `true` when locked, `false` when unlocked, or `null` when unverifiable.
   */
  isSessionLocked(signal?: AbortSignal): Promise<boolean | null>
  /**
   * Install `WH_MOUSE_LL` and `WH_KEYBOARD_LL` hooks forwarding raw hook records to `listener`.
   * @param listener - callback receiving every mouse and keyboard hook record.
   * @returns idempotent unsubscribe function removing the hook subscription.
   */
  subscribeLowLevelInputHooks(listener: (event: WindowsLowLevelHookEvent) => void): () => void
  /**
   * Listen for `WM_DISPLAYCHANGE` and `WM_DPICHANGED` top-level notifications.
   * @param listener - callback receiving display and DPI change notifications.
   * @returns idempotent unsubscribe function removing the listener.
   */
  subscribeDisplayNotifications(listener: (notification: WindowsDisplayNotification) => void): () => void
  /**
   * Optional recovery hook invoked when restarting the driver after a backend fault.
   * @param signal - optional cancellation signal.
   */
  reset?(signal?: AbortSignal): Promise<void>
  /** Optional resource cleanup hook invoked on driver disposal. */
  dispose?(): Promise<void>
}

/** Minimal typed surface of a DLL loaded via optional `koffi`. */
export interface KoffiLibrary {
  /**
   * Bind one exported Win32 function by C prototype signature.
   * @param signature - C calling convention and parameter signature.
   * @returns callable binding for that native export.
   */
  func(signature: string): (...args: readonly unknown[]) => unknown
}

/** Minimal typed surface of the optional `koffi` FFI module loaded lazily on `win32`. */
export interface KoffiModule {
  /**
   * Load a native Windows DLL by name (for example `'user32.dll'`).
   * @param dllName - DLL filename or path.
   * @returns loaded library handle.
   */
  load(dllName: string): KoffiLibrary
}

/** Async loader returning the optional `koffi` runtime on `win32`. */
export type KoffiLoader = () => Promise<KoffiModule>

/** Options configuring {@link createLiveWin32Backend}. */
export interface LiveWin32BackendOptions {
  /** Platform override for deterministic cross-platform tests (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform | undefined
  /** OS release string override (defaults to `os.release()`). */
  readonly osRelease?: string | undefined
  /** Optional custom `koffi` dynamic loader override for testing. */
  readonly loadKoffi?: KoffiLoader | undefined
  /** Pointer width override (`8` on x64/arm64, `4` on ia32; defaults from `process.arch`). */
  readonly pointerSize?: 4 | 8 | undefined
}

/**
 * Normalize an `HWND` or `HMONITOR` handle to a stable lowercase hex map key.
 * @param hwnd - Win32 handle represented as number or bigint.
 * @returns canonical lowercase hex key (for example `'0x1024'`).
 */
export function hwndKey(hwnd: WindowsHwnd): string {
  return `0x${BigInt(hwnd).toString(16)}`
}

/**
 * Parse a Windows release string such as `'10.0.19041'` or `'10.0.22631'` into {@link WindowsBuildInfo}.
 * @param releaseString - raw version string from `os.release()` or `RtlGetVersion`.
 * @returns parsed build info, or `undefined` when the string does not match `major.minor.build`.
 */
export function parseWindowsBuildFromRelease(releaseString: string): WindowsBuildInfo | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(releaseString.trim())
  if (match === null) return undefined
  const major = Number.parseInt(match[1] ?? '', 10)
  const minor = Number.parseInt(match[2] ?? '', 10)
  const build = Number.parseInt(match[3] ?? '', 10)
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(build)) {
    return undefined
  }
  return { major, minor, build, release: releaseString }
}

/**
 * Determine whether a Windows build supports `WDA_EXCLUDEFROMCAPTURE` (Windows 10 version 2004, build 19041+).
 * @param buildInfo - host Windows version and build numbers.
 * @returns `true` when `WDA_EXCLUDEFROMCAPTURE` is supported on this build.
 */
export function isWindowsCaptureExclusionSupported(buildInfo: WindowsBuildInfo): boolean {
  if (buildInfo.major > 10) return true
  if (buildInfo.major < 10) return false
  return buildInfo.build >= MIN_WIN10_EXCLUDE_CAPTURE_BUILD
}

/**
 * Verify that the host Windows build supports `WDA_EXCLUDEFROMCAPTURE`, failing loudly on older builds.
 * @param buildInfo - host Windows version and build numbers.
 * @throws HostScreenDriverError with code `'DISPLAY_UNAVAILABLE'` when build `< 19041`.
 */
export function assertWindowsCaptureExclusionSupported(buildInfo: WindowsBuildInfo): void {
  if (!isWindowsCaptureExclusionSupported(buildInfo)) {
    throw new HostScreenDriverError(
      'DISPLAY_UNAVAILABLE',
      `Windows build ${buildInfo.major}.${buildInfo.minor}.${buildInfo.build} does not support WDA_EXCLUDEFROMCAPTURE; Windows 10 2004 (build ${MIN_WIN10_EXCLUDE_CAPTURE_BUILD}+) is required to exclude Orsus windows from capture.`,
    )
  }
}

/**
 * Compare the current Orsus process token against a target window's process token to detect UIPI blocking.
 * Windows User Interface Privilege Isolation blocks input when the target runs elevated while Orsus is
 * standard-user, when the target has a higher mandatory integrity level, or when token access is denied.
 * @param processToken - current Orsus process elevation and integrity level.
 * @param targetToken - target foreground or hit-tested window's process elevation and integrity level.
 * @param targetHwnd - optional target HWND included in diagnostics.
 * @returns structured {@link WindowsElevationAssessment}.
 */
export function assessWindowsElevation(
  processToken: WindowsTokenElevation,
  targetToken: WindowsTokenElevation,
  targetHwnd?: WindowsHwnd,
): WindowsElevationAssessment {
  const blockedByElevation = targetToken.elevated && !processToken.elevated
  const blockedByIntegrity = targetToken.integrityLevel > processToken.integrityLevel
  const blockedByAccess = targetToken.accessDenied === true
  const blockedByUipi = blockedByElevation || blockedByIntegrity || blockedByAccess
  const hwndLabel = targetHwnd === undefined ? '' : ` (HWND ${hwndKey(targetHwnd)})`
  const reason = blockedByUipi
    ? `Target window${hwndLabel} (PID ${targetToken.pid}) runs at a higher privilege or integrity level (elevated=${String(targetToken.elevated)}, IL=0x${targetToken.integrityLevel.toString(16)}) than Orsus (elevated=${String(processToken.elevated)}, IL=0x${processToken.integrityLevel.toString(16)}); Windows UIPI blocks synthetic input. Please take over and complete this elevated step directly.`
    : undefined
  return {
    blockedByUipi,
    processElevated: processToken.elevated,
    processIntegrityLevel: processToken.integrityLevel,
    ...(targetHwnd === undefined ? {} : { targetHwnd }),
    targetPid: targetToken.pid,
    targetElevated: targetToken.elevated,
    targetIntegrityLevel: targetToken.integrityLevel,
    ...(reason === undefined ? {} : { reason }),
  }
}

/**
 * Determine whether a UI Automation element represents a password or credential input.
 * Checks UIA `IsPassword` (`UIA_IS_PASSWORD_PROPERTY_ID = 30019`), explicit `isSecureField`,
 * and `PasswordBox` control or class names.
 * @param element - UIA element metadata, or `undefined`.
 * @returns `true` when input must be refused as a secure field.
 */
export function isWindowsSecureField(element: WindowsUiaElementInfo | undefined): boolean {
  if (element === undefined) return false
  if (element.isPassword === true || element.isSecureField === true) return true
  const controlType = element.controlType?.toLowerCase() ?? ''
  if (controlType.includes('passwordbox')) return true
  const className = element.className?.toLowerCase() ?? ''
  return className.includes('passwordbox')
}

/**
 * Check whether a low-level Windows hook event (`WH_MOUSE_LL` or `WH_KEYBOARD_LL`) is a synthetic
 * event generated by this driver (`*_INJECTED` flag set AND `dwExtraInfo === syntheticTag`).
 * Genuine hardware events and external untagged or differently-tagged injected events return `false`.
 * @param event - raw low-level mouse or keyboard hook record.
 * @param syntheticTag - 64-bit synthetic tag parsed from `config.syntheticEventTag`.
 * @returns `true` when the event must be ignored as self-generated synthetic input.
 */
export function isSyntheticLowLevelHookEvent(
  event: WindowsLowLevelHookEvent,
  syntheticTag: bigint,
): boolean {
  switch (event.kind) {
    case 'mouse': {
      const injected = (event.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) !== 0
      return injected && event.dwExtraInfo === syntheticTag
    }
    case 'keyboard': {
      const injected = (event.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) !== 0
      return injected && event.dwExtraInfo === syntheticTag
    }
    default:
      return assertNever(event, 'isSyntheticLowLevelHookEvent')
  }
}

/**
 * Pack window client-relative `(x, y)` coordinates into a Win32 `lParam` (`(y << 16) | (x & 0xffff)`).
 * @param x - client-relative horizontal coordinate.
 * @param y - client-relative vertical coordinate.
 * @returns unsigned 32-bit `lParam` integer.
 */
export function packWin32ClientPoint(x: number, y: number): number {
  const packedX = Math.round(x) & 0xffff
  const packedY = Math.round(y) & 0xffff
  return ((packedY << 16) | packedX) >>> 0
}

/**
 * Map a platform-neutral {@link CuaPointerModifier} to its Windows virtual-key code.
 * @param modifier - pointer or keyboard modifier name.
 * @returns Windows virtual-key code (`VK_SHIFT`, `VK_CONTROL`, `VK_MENU`, `VK_LWIN`), or `undefined` for `'fn'`.
 */
export function modifierToWin32VirtualKey(modifier: CuaPointerModifier): number | undefined {
  switch (modifier) {
    case 'shift':
      return WIN32_VIRTUAL_KEYS.VK_SHIFT
    case 'control':
      return WIN32_VIRTUAL_KEYS.VK_CONTROL
    case 'option':
      return WIN32_VIRTUAL_KEYS.VK_MENU
    case 'command':
      return WIN32_VIRTUAL_KEYS.VK_LWIN
    case 'fn':
      return undefined
    default:
      return assertNever(modifier, 'modifierToWin32VirtualKey')
  }
}

const KEY_NAME_TO_VK: Readonly<Record<string, number>> = {
  backspace: WIN32_VIRTUAL_KEYS.VK_BACK,
  tab: WIN32_VIRTUAL_KEYS.VK_TAB,
  return: WIN32_VIRTUAL_KEYS.VK_RETURN,
  enter: WIN32_VIRTUAL_KEYS.VK_RETURN,
  shift: WIN32_VIRTUAL_KEYS.VK_SHIFT,
  control: WIN32_VIRTUAL_KEYS.VK_CONTROL,
  ctrl: WIN32_VIRTUAL_KEYS.VK_CONTROL,
  alt: WIN32_VIRTUAL_KEYS.VK_MENU,
  option: WIN32_VIRTUAL_KEYS.VK_MENU,
  escape: WIN32_VIRTUAL_KEYS.VK_ESCAPE,
  esc: WIN32_VIRTUAL_KEYS.VK_ESCAPE,
  space: WIN32_VIRTUAL_KEYS.VK_SPACE,
  ' ': WIN32_VIRTUAL_KEYS.VK_SPACE,
  pageup: WIN32_VIRTUAL_KEYS.VK_PRIOR,
  pagedown: WIN32_VIRTUAL_KEYS.VK_NEXT,
  end: WIN32_VIRTUAL_KEYS.VK_END,
  home: WIN32_VIRTUAL_KEYS.VK_HOME,
  arrowleft: WIN32_VIRTUAL_KEYS.VK_LEFT,
  left: WIN32_VIRTUAL_KEYS.VK_LEFT,
  arrowup: WIN32_VIRTUAL_KEYS.VK_UP,
  up: WIN32_VIRTUAL_KEYS.VK_UP,
  arrowright: WIN32_VIRTUAL_KEYS.VK_RIGHT,
  right: WIN32_VIRTUAL_KEYS.VK_RIGHT,
  arrowdown: WIN32_VIRTUAL_KEYS.VK_DOWN,
  down: WIN32_VIRTUAL_KEYS.VK_DOWN,
  delete: WIN32_VIRTUAL_KEYS.VK_DELETE,
  meta: WIN32_VIRTUAL_KEYS.VK_LWIN,
  super: WIN32_VIRTUAL_KEYS.VK_LWIN,
  command: WIN32_VIRTUAL_KEYS.VK_LWIN,
  win: WIN32_VIRTUAL_KEYS.VK_LWIN,
  f1: WIN32_VIRTUAL_KEYS.VK_F1,
  f2: WIN32_VIRTUAL_KEYS.VK_F2,
  f3: WIN32_VIRTUAL_KEYS.VK_F3,
  f4: WIN32_VIRTUAL_KEYS.VK_F4,
  f5: WIN32_VIRTUAL_KEYS.VK_F5,
  f6: WIN32_VIRTUAL_KEYS.VK_F6,
  f7: WIN32_VIRTUAL_KEYS.VK_F7,
  f8: WIN32_VIRTUAL_KEYS.VK_F8,
  f9: WIN32_VIRTUAL_KEYS.VK_F9,
  f10: WIN32_VIRTUAL_KEYS.VK_F10,
  f11: WIN32_VIRTUAL_KEYS.VK_F11,
  f12: WIN32_VIRTUAL_KEYS.VK_F12,
}

const VK_TO_KEY_NAME: Readonly<Record<number, string>> = {
  [WIN32_VIRTUAL_KEYS.VK_BACK]: 'Backspace',
  [WIN32_VIRTUAL_KEYS.VK_TAB]: 'Tab',
  [WIN32_VIRTUAL_KEYS.VK_RETURN]: 'Return',
  [WIN32_VIRTUAL_KEYS.VK_SHIFT]: 'Shift',
  [WIN32_VIRTUAL_KEYS.VK_LSHIFT]: 'Shift',
  [WIN32_VIRTUAL_KEYS.VK_RSHIFT]: 'Shift',
  [WIN32_VIRTUAL_KEYS.VK_CONTROL]: 'Control',
  [WIN32_VIRTUAL_KEYS.VK_LCONTROL]: 'Control',
  [WIN32_VIRTUAL_KEYS.VK_RCONTROL]: 'Control',
  [WIN32_VIRTUAL_KEYS.VK_MENU]: 'Alt',
  [WIN32_VIRTUAL_KEYS.VK_LMENU]: 'Alt',
  [WIN32_VIRTUAL_KEYS.VK_RMENU]: 'Alt',
  [WIN32_VIRTUAL_KEYS.VK_ESCAPE]: 'Escape',
  [WIN32_VIRTUAL_KEYS.VK_SPACE]: 'Space',
  [WIN32_VIRTUAL_KEYS.VK_PRIOR]: 'PageUp',
  [WIN32_VIRTUAL_KEYS.VK_NEXT]: 'PageDown',
  [WIN32_VIRTUAL_KEYS.VK_END]: 'End',
  [WIN32_VIRTUAL_KEYS.VK_HOME]: 'Home',
  [WIN32_VIRTUAL_KEYS.VK_LEFT]: 'ArrowLeft',
  [WIN32_VIRTUAL_KEYS.VK_UP]: 'ArrowUp',
  [WIN32_VIRTUAL_KEYS.VK_RIGHT]: 'ArrowRight',
  [WIN32_VIRTUAL_KEYS.VK_DOWN]: 'ArrowDown',
  [WIN32_VIRTUAL_KEYS.VK_DELETE]: 'Delete',
  [WIN32_VIRTUAL_KEYS.VK_LWIN]: 'Meta',
  [WIN32_VIRTUAL_KEYS.VK_RWIN]: 'Meta',
  [WIN32_VIRTUAL_KEYS.VK_F1]: 'F1',
  [WIN32_VIRTUAL_KEYS.VK_F2]: 'F2',
  [WIN32_VIRTUAL_KEYS.VK_F3]: 'F3',
  [WIN32_VIRTUAL_KEYS.VK_F4]: 'F4',
  [WIN32_VIRTUAL_KEYS.VK_F5]: 'F5',
  [WIN32_VIRTUAL_KEYS.VK_F6]: 'F6',
  [WIN32_VIRTUAL_KEYS.VK_F7]: 'F7',
  [WIN32_VIRTUAL_KEYS.VK_F8]: 'F8',
  [WIN32_VIRTUAL_KEYS.VK_F9]: 'F9',
  [WIN32_VIRTUAL_KEYS.VK_F10]: 'F10',
  [WIN32_VIRTUAL_KEYS.VK_F11]: 'F11',
  [WIN32_VIRTUAL_KEYS.VK_F12]: 'F12',
}

/**
 * Map a platform-neutral key name (for example `'Return'`, `'Escape'`, `'a'`, `'5'`) to a Win32 virtual-key code.
 * @param key - key name supplied by a `pressKey` action.
 * @returns Win32 virtual-key code, or `undefined` when unmapped (callers fall back to `KEYEVENTF_UNICODE`).
 */
export function keyNameToWin32VirtualKey(key: string): number | undefined {
  const normalized = key.trim().toLowerCase()
  const mapped = KEY_NAME_TO_VK[normalized]
  if (mapped !== undefined) return mapped
  if (key.length === 1) {
    const code = key.toUpperCase().charCodeAt(0)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a)) {
      return code
    }
  }
  return undefined
}

/**
 * Translate a Win32 virtual-key code received from `WH_KEYBOARD_LL` into a platform-neutral key name.
 * @param vkCode - Win32 `KBDLLHOOKSTRUCT.vkCode`.
 * @returns canonical key name (such as `'Escape'`, `'Return'`, `'a'`, `'0'`, or `'VK_0x...'`).
 */
export function win32VirtualKeyToKeyName(vkCode: number): string {
  const known = VK_TO_KEY_NAME[vkCode]
  if (known !== undefined) return known
  if (vkCode >= 0x30 && vkCode <= 0x39) return String.fromCharCode(vkCode)
  if (vkCode >= 0x41 && vkCode <= 0x5a) return String.fromCharCode(vkCode).toLowerCase()
  return `VK_0x${vkCode.toString(16)}`
}

/**
 * Convert a {@link WindowsMonitorInfo} with physical pixels and per-monitor DPI (`GetDpiForMonitor`)
 * into an OS-neutral {@link DisplayInfo} with logical bounds and `scaleFactor = dpiX / 96`.
 * @param monitor - raw Windows monitor descriptor.
 * @returns normalized {@link DisplayInfo}.
 * @throws HostScreenDriverError with code `'INVALID_ARGUMENT'` when DPI or pixel bounds are non-positive.
 */
export function monitorToDisplayInfo(monitor: WindowsMonitorInfo): DisplayInfo {
  if (!Number.isFinite(monitor.dpiX) || monitor.dpiX <= 0 || !Number.isFinite(monitor.dpiY) || monitor.dpiY <= 0) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      `Invalid per-monitor DPI (${monitor.dpiX}x${monitor.dpiY}) for monitor "${monitor.name}".`,
    )
  }
  if (monitor.pixelBounds.width <= 0 || monitor.pixelBounds.height <= 0) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      `Invalid pixel bounds (${monitor.pixelBounds.width}x${monitor.pixelBounds.height}) for monitor "${monitor.name}".`,
    )
  }
  const scaleFactor = monitor.dpiX / WIN32_DEFAULT_DPI
  const scaleY = monitor.dpiY / WIN32_DEFAULT_DPI
  return {
    id: monitor.id,
    name: monitor.name,
    bounds: {
      x: monitor.pixelBounds.x / scaleFactor,
      y: monitor.pixelBounds.y / scaleY,
      width: monitor.pixelBounds.width / scaleFactor,
      height: monitor.pixelBounds.height / scaleY,
    },
    scaleFactor,
    primary: monitor.primary,
  }
}

/**
 * Serialize typed {@link Win32SendInputRecord} items into the exact Win32 `INPUT[]` binary ABI buffer
 * (40 bytes per entry on 64-bit Windows, 28 bytes per entry on 32-bit Windows).
 * @param records - mouse and keyboard records to encode.
 * @param pointerSize - native `ULONG_PTR` byte width (`8` for x64/arm64, `4` for ia32).
 * @returns raw `INPUT[]` buffer and per-record `cbSize` byte stride.
 */
export function encodeWin32SendInputBuffer(
  records: readonly Win32SendInputRecord[],
  pointerSize: 4 | 8 = 8,
): { readonly buffer: Uint8Array; readonly structSize: number } {
  const structSize = pointerSize === 8 ? 40 : 28
  const unionOffset = pointerSize === 8 ? 8 : 4
  const buffer = new Uint8Array(records.length * structSize)
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]
    if (record === undefined) continue
    const base = i * structSize
    view.setUint32(base, record.type, true)
    switch (record.type) {
      case WIN32_INPUT_TYPES.INPUT_MOUSE: {
        view.setInt32(base + unionOffset, record.dx, true)
        view.setInt32(base + unionOffset + 4, record.dy, true)
        view.setUint32(base + unionOffset + 8, record.mouseData >>> 0, true)
        view.setUint32(base + unionOffset + 12, record.dwFlags >>> 0, true)
        view.setUint32(base + unionOffset + 16, record.time >>> 0, true)
        if (pointerSize === 8) {
          view.setBigUint64(base + 32, BigInt.asUintN(64, record.dwExtraInfo), true)
        } else {
          view.setUint32(base + 24, Number(BigInt.asUintN(32, record.dwExtraInfo)), true)
        }
        break
      }
      case WIN32_INPUT_TYPES.INPUT_KEYBOARD: {
        view.setUint16(base + unionOffset, record.wVk & 0xffff, true)
        view.setUint16(base + unionOffset + 2, record.wScan & 0xffff, true)
        view.setUint32(base + unionOffset + 4, record.dwFlags >>> 0, true)
        view.setUint32(base + unionOffset + 8, record.time >>> 0, true)
        if (pointerSize === 8) {
          view.setBigUint64(base + 24, BigInt.asUintN(64, record.dwExtraInfo), true)
        } else {
          view.setUint32(base + 16, Number(BigInt.asUintN(32, record.dwExtraInfo)), true)
        }
        break
      }
      default:
        return assertNever(record, 'encodeWin32SendInputBuffer')
    }
  }
  return { buffer, structSize }
}

function isKoffiLibrary(value: unknown): value is KoffiLibrary {
  return typeof value === 'object' && value !== null && 'func' in value && typeof value.func === 'function'
}

function isKoffiModule(value: unknown): value is KoffiModule {
  return typeof value === 'object' && value !== null && 'load' in value && typeof value.load === 'function'
}

async function defaultLoadKoffi(): Promise<KoffiModule> {
  const specifier = 'koffi'
  let imported: unknown
  try {
    imported = await import(specifier)
  } catch (error) {
    throw new HostScreenDriverError(
      'HELPER_CRASHED',
      'Windows live Win32 backend requires the optional "koffi" FFI package on win32; install "koffi" or supply a WindowsNativeBackend.',
      { cause: error },
    )
  }
  const candidate = typeof imported === 'object' && imported !== null && 'default' in imported
    ? imported.default
    : imported
  if (!isKoffiModule(candidate)) {
    throw new HostScreenDriverError(
      'HELPER_CRASHED',
      'Loaded "koffi" module did not expose expected load() export.',
    )
  }
  return candidate
}

const TOKEN_QUERY = 0x0008
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const TOKEN_ELEVATION_CLASS = 20
const TOKEN_INTEGRITY_LEVEL_CLASS = 25

interface BoundWin32Functions {
  readonly setWindowDisplayAffinity: (...args: readonly unknown[]) => unknown
  readonly getWindowDisplayAffinity: (...args: readonly unknown[]) => unknown
  readonly postMessageW: (...args: readonly unknown[]) => unknown
  readonly sendInput: (...args: readonly unknown[]) => unknown
  readonly getForegroundWindow: (...args: readonly unknown[]) => unknown
  readonly getCursorPos: (...args: readonly unknown[]) => unknown
  readonly screenToClient: (...args: readonly unknown[]) => unknown
  readonly getWindowThreadProcessId: (...args: readonly unknown[]) => unknown
  readonly openInputDesktop: (...args: readonly unknown[]) => unknown
  readonly closeDesktop: (...args: readonly unknown[]) => unknown
  readonly getCurrentProcess: (...args: readonly unknown[]) => unknown
  readonly openProcess: (...args: readonly unknown[]) => unknown
  readonly closeHandle: (...args: readonly unknown[]) => unknown
  readonly openProcessToken: (...args: readonly unknown[]) => unknown
  readonly getTokenInformation: (...args: readonly unknown[]) => unknown
}

function bindWin32Functions(koffi: KoffiModule): BoundWin32Functions {
  const user32 = koffi.load('user32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const advapi32 = koffi.load('advapi32.dll')
  if (!isKoffiLibrary(user32) || !isKoffiLibrary(kernel32) || !isKoffiLibrary(advapi32)) {
    throw new HostScreenDriverError('HELPER_CRASHED', 'Failed to bind Win32 system DLLs via koffi.')
  }
  return {
    setWindowDisplayAffinity: user32.func('bool __stdcall SetWindowDisplayAffinity(uintptr_t hWnd, uint32_t dwAffinity)'),
    getWindowDisplayAffinity: user32.func('bool __stdcall GetWindowDisplayAffinity(uintptr_t hWnd, _Out_ uint32_t *pdwAffinity)'),
    postMessageW: user32.func('bool __stdcall PostMessageW(uintptr_t hWnd, uint32_t Msg, uintptr_t wParam, intptr_t lParam)'),
    sendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, uint8_t *pInputs, int32_t cbSize)'),
    getForegroundWindow: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
    getCursorPos: user32.func('bool __stdcall GetCursorPos(_Out_ int32_t *lpPoint)'),
    screenToClient: user32.func('bool __stdcall ScreenToClient(uintptr_t hWnd, _Inout_ int32_t *lpPoint)'),
    getWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32_t *lpdwProcessId)'),
    openInputDesktop: user32.func('uintptr_t __stdcall OpenInputDesktop(uint32_t dwFlags, bool fInherit, uint32_t dwDesiredAccess)'),
    closeDesktop: user32.func('bool __stdcall CloseDesktop(uintptr_t hDesktop)'),
    getCurrentProcess: kernel32.func('uintptr_t __stdcall GetCurrentProcess()'),
    openProcess: kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t dwDesiredAccess, bool fInheritHandle, uint32_t dwProcessId)'),
    closeHandle: kernel32.func('bool __stdcall CloseHandle(uintptr_t hObject)'),
    openProcessToken: advapi32.func('bool __stdcall OpenProcessToken(uintptr_t ProcessHandle, uint32_t DesiredAccess, _Out_ uintptr_t *TokenHandle)'),
    getTokenInformation: advapi32.func('bool __stdcall GetTokenInformation(uintptr_t TokenHandle, uint32_t TokenInformationClass, _Out_ uint8_t *TokenInformation, uint32_t TokenInformationLength, _Out_ uint32_t *ReturnLength)'),
  }
}

function asHandleNumber(value: unknown): WindowsHwnd | undefined {
  if (typeof value === 'bigint') return value === 0n ? undefined : value
  if (typeof value === 'number' && Number.isFinite(value) && value !== 0) return value
  return undefined
}

function readTokenElevationFromHandle(
  fns: BoundWin32Functions,
  processHandle: WindowsHwnd,
  pid: number,
): WindowsTokenElevation {
  const tokenOut = [0]
  const opened = Boolean(fns.openProcessToken(processHandle, TOKEN_QUERY, tokenOut))
  const tokenHandle = tokenOut[0] ?? 0
  if (!opened || tokenHandle === 0) {
    return {
      pid,
      elevated: true,
      integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH,
      accessDenied: true,
    }
  }
  try {
    const elevationBuf = new Uint8Array(4)
    const elevationLen = [0]
    const gotElevation = Boolean(
      fns.getTokenInformation(tokenHandle, TOKEN_ELEVATION_CLASS, elevationBuf, elevationBuf.byteLength, elevationLen),
    )
    const elevated = gotElevation && new DataView(elevationBuf.buffer).getUint32(0, true) !== 0

    // Query mandatory integrity level buffer size, then read SID_AND_ATTRIBUTES + SID.
    const ilBuf = new Uint8Array(128)
    const ilLen = [0]
    const gotIl = Boolean(
      fns.getTokenInformation(tokenHandle, TOKEN_INTEGRITY_LEVEL_CLASS, ilBuf, ilBuf.byteLength, ilLen),
    )
    let integrityLevel: number = elevated ? WIN32_INTEGRITY_LEVELS.HIGH : WIN32_INTEGRITY_LEVELS.MEDIUM
    if (gotIl && (ilLen[0] ?? 0) >= 20) {
      const length = Math.min(ilBuf.byteLength, ilLen[0] ?? 0)
      if (length >= 4) {
        const tail = new DataView(ilBuf.buffer, ilBuf.byteOffset, length).getUint32(length - 4, true)
        if (tail >= WIN32_INTEGRITY_LEVELS.UNTRUSTED && tail <= WIN32_INTEGRITY_LEVELS.SYSTEM) {
          integrityLevel = tail
        }
      }
    }
    return { pid, elevated, integrityLevel }
  } finally {
    fns.closeHandle(tokenHandle)
  }
}

/**
 * Create the live Windows native backend binding Win32 APIs via lazy dynamic `koffi` loading.
 * Fails loudly with `'HOST_SCREEN_DRIVER_UNIMPLEMENTED'` on non-`win32` hosts so importing
 * this module never crashes on macOS or Linux.
 * @param options - optional platform, OS release, pointer width, and `koffi` loader overrides.
 * @returns live {@link WindowsNativeBackend}.
 * @throws HostScreenDriverError with code `'HOST_SCREEN_DRIVER_UNIMPLEMENTED'` on non-`win32`.
 */
export function createLiveWin32Backend(options: LiveWin32BackendOptions = {}): WindowsNativeBackend {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    throw new HostScreenDriverError(
      'HOST_SCREEN_DRIVER_UNIMPLEMENTED',
      `Windows host-screen live Win32 backend requires win32 (current platform: "${platform}"). Pass an explicit WindowsNativeBackend override for cross-platform tests.`,
    )
  }
  const loadKoffi = options.loadKoffi ?? defaultLoadKoffi
  const pointerSize: 4 | 8 = options.pointerSize ?? (process.arch === 'ia32' ? 4 : 8)
  const rawRelease = options.osRelease ?? release()
  const buildInfo: WindowsBuildInfo = parseWindowsBuildFromRelease(rawRelease)
    ?? { major: 0, minor: 0, build: 0, release: rawRelease }

  let boundPromise: Promise<BoundWin32Functions> | undefined
  const ensureBound = (): Promise<BoundWin32Functions> => {
    boundPromise ??= loadKoffi().then(bindWin32Functions)
    return boundPromise
  }

  return {
    getWindowsBuildInfo(): WindowsBuildInfo {
      return buildInfo
    },

    async enumerateMonitors(signal?: AbortSignal): Promise<readonly WindowsMonitorInfo[]> {
      signal?.throwIfAborted()
      await ensureBound()
      throw new HostScreenDriverError(
        'DISPLAY_UNAVAILABLE',
        'Live Windows monitor enumeration requires the Windows DXGI/WGC display bridge alongside koffi.',
      )
    },

    async getCursorPosition(signal?: AbortSignal): Promise<{ readonly x: number; readonly y: number } | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const point = new Int32Array(2)
      const ok = Boolean(fns.getCursorPos(point))
      return ok ? { x: point[0] ?? 0, y: point[1] ?? 0 } : undefined
    },

    async listWindowsForPids(_pids: readonly number[], signal?: AbortSignal): Promise<readonly WindowsWindowRecord[]> {
      signal?.throwIfAborted()
      await ensureBound()
      return []
    },

    async getWindowDisplayAffinity(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<number> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const out = [0]
      const ok = Boolean(fns.getWindowDisplayAffinity(hwnd, out))
      return ok ? (out[0] ?? WDA_NONE) : WDA_NONE
    },

    async setWindowDisplayAffinity(hwnd: WindowsHwnd, affinity: number, signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted()
      assertWindowsCaptureExclusionSupported(buildInfo)
      const fns = await ensureBound()
      return Boolean(fns.setWindowDisplayAffinity(hwnd, affinity))
    },

    async captureMonitorFrame(_hmonitor: WindowsHwnd, signal?: AbortSignal): Promise<WindowsCapturedFrame> {
      signal?.throwIfAborted()
      assertWindowsCaptureExclusionSupported(buildInfo)
      await ensureBound()
      throw new HostScreenDriverError(
        'DISPLAY_UNAVAILABLE',
        'Live DXGI Desktop Duplication / Windows.Graphics.Capture frame capture requires the Windows WGC capture helper.',
      )
    },

    async inspectElementAtPoint(_x: number, _y: number, signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined> {
      signal?.throwIfAborted()
      await ensureBound()
      return undefined
    },

    async getFocusedElement(signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined> {
      signal?.throwIfAborted()
      await ensureBound()
      return undefined
    },

    async windowFromPoint(_x: number, _y: number, signal?: AbortSignal): Promise<WindowsHwnd | undefined> {
      signal?.throwIfAborted()
      await ensureBound()
      return undefined
    },

    async getForegroundWindow(signal?: AbortSignal): Promise<WindowsHwnd | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      return asHandleNumber(fns.getForegroundWindow())
    },

    async screenToClient(
      hwnd: WindowsHwnd,
      x: number,
      y: number,
      signal?: AbortSignal,
    ): Promise<{ readonly x: number; readonly y: number } | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const point = new Int32Array([Math.round(x), Math.round(y)])
      const ok = Boolean(fns.screenToClient(hwnd, point))
      return ok ? { x: point[0] ?? 0, y: point[1] ?? 0 } : undefined
    },

    async getCurrentProcessToken(signal?: AbortSignal): Promise<WindowsTokenElevation> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const handle = asHandleNumber(fns.getCurrentProcess())
      if (handle === undefined) {
        return { pid: process.pid, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }
      }
      return readTokenElevationFromHandle(fns, handle, process.pid)
    },

    async getWindowProcessToken(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<WindowsTokenElevation | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const pidOut = [0]
      fns.getWindowThreadProcessId(hwnd, pidOut)
      const pid = pidOut[0] ?? 0
      if (pid <= 0) return undefined
      const procHandle = asHandleNumber(fns.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid))
      if (procHandle === undefined) {
        return {
          pid,
          elevated: true,
          integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH,
          accessDenied: true,
        }
      }
      try {
        return readTokenElevationFromHandle(fns, procHandle, pid)
      } finally {
        fns.closeHandle(procHandle)
      }
    },

    async uiaInvokeAtPoint(_x: number, _y: number, signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted()
      await ensureBound()
      return false
    },

    async uiaSetValue(
      _point: { readonly x: number; readonly y: number } | undefined,
      _value: string,
      signal?: AbortSignal,
    ): Promise<boolean> {
      signal?.throwIfAborted()
      await ensureBound()
      return false
    },

    async postWindowMessages(
      hwnd: WindowsHwnd,
      messages: readonly Win32PostMessage[],
      signal?: AbortSignal,
    ): Promise<boolean> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      for (const packet of messages) {
        signal?.throwIfAborted()
        const ok = Boolean(fns.postMessageW(hwnd, packet.msg, packet.wParam, packet.lParam))
        if (!ok) return false
      }
      return messages.length > 0
    },

    async sendInputs(records: readonly Win32SendInputRecord[], signal?: AbortSignal): Promise<number> {
      signal?.throwIfAborted()
      if (records.length === 0) return 0
      const fns = await ensureBound()
      const { buffer, structSize } = encodeWin32SendInputBuffer(records, pointerSize)
      const sent = fns.sendInput(records.length, buffer, structSize)
      return typeof sent === 'number' ? sent : 0
    },

    async isSessionLocked(signal?: AbortSignal): Promise<boolean | null> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const desktop = asHandleNumber(fns.openInputDesktop(0, false, 0x0100))
      if (desktop === undefined) return true
      fns.closeDesktop(desktop)
      return false
    },

    subscribeLowLevelInputHooks(): () => void {
      return () => {}
    },

    subscribeDisplayNotifications(): () => void {
      return () => {}
    },

    dispose(): Promise<void> {
      boundPromise = undefined
      return Promise.resolve()
    },
  }
}
