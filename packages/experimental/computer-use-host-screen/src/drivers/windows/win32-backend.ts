/**
 * Native Windows display capture, UI Automation, input delivery and takeover signals.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/windows/win32-backend
 */

import { Buffer } from 'node:buffer'
import { release } from 'node:os'
import { win32 } from 'node:path'
import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { DisplayBounds, DisplayId, DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { resolveConfig } from '../../config.ts'
import { bindWin32Display } from './win32-display.ts'
import { bindWin32Automation, packWindowsPoint, type WindowsUiaNode } from './win32-uia.ts'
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

/** A visible top-level window as screen capture sees it. */
export interface WindowsScreenWindow extends WindowsWindowRecord {
  /** Visible frame in virtual-desktop physical pixels, without the invisible resize border. */
  readonly bounds: DisplayBounds
  readonly minimized: boolean
  /** Hidden by the system, for example on another virtual desktop. */
  readonly cloaked: boolean
  /** What is behind this window may show through it. */
  readonly seeThrough: boolean
  /** Pointer input passes through this window. */
  readonly clickThrough: boolean
  /** A palette or a part of the system such as the taskbar and the desktop, which nobody switches to. */
  readonly toolWindow?: boolean
}

/** Full-resolution monitor frame returned by the capture device. */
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
  /** `elevated`: the target outranks Orsus. `unverified`: Windows did not let Orsus read the privileges. */
  readonly blocker?: 'elevated' | 'unverified' | 'no-window' | undefined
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
  /** Optional previous physical desktop X coordinate when synthesized from cursor polling. */
  readonly fromX?: number | undefined
  /** Optional previous physical desktop Y coordinate when synthesized from cursor polling. */
  readonly fromY?: number | undefined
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
  /** True when cursor polling observed a physical mouse button held during an activity tick. */
  readonly mouseButtonDown?: boolean | undefined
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
 * Typed native Win32 / UIA / GDI backend seam implemented by {@link createLiveWin32Backend}
 * on `win32` and injected with deterministic fakes in cross-platform unit tests.
 */
export interface WindowsNativeBackend {
  /**
   * Probe display enumeration, the activity API and UI Automation without reading the screen.
   * @param signal - Optional cancellation signal.
   * @returns Available native access paths.
   */
  probeAccess?(signal?: AbortSignal): Promise<{
    screenRecording: boolean
    accessibility: boolean
    listenEvent: boolean
    /** Why display enumeration failed, when `screenRecording` is false for that reason. */
    displayFailure?: string | undefined
  }>
  /** False for an incomplete adapter without the display, inspection and input-monitor bridges. */
  readonly fullDisplayAvailable?: boolean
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
   * Enumerate every visible top-level window from the front to the back.
   * @param signal - optional cancellation signal.
   * @returns window records with frames in physical pixels.
   */
  listWindows(signal?: AbortSignal): Promise<readonly WindowsScreenWindow[]>
  /**
   * Read the on-screen controls of one window through UI Automation.
   * @param hwnd - window handle.
   * @param signal - optional cancellation signal.
   * @returns controls in tree order; empty without UI Automation.
   */
  readWindowTree(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<readonly WindowsUiaNode[]>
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
   * Capture a full-resolution frame (or an intersected physical desktop `region`) for `hmonitor`.
   * @param hmonitor - target native monitor handle.
   * @param signal - optional cancellation signal.
   * @param region - optional virtual-desktop physical pixel rectangle to capture instead of the whole monitor.
   * @returns captured bytes and pixel dimensions.
   */
  captureMonitorFrame(hmonitor: WindowsHwnd, signal?: AbortSignal, region?: DisplayBounds): Promise<WindowsCapturedFrame>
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
   * The window class of `hwnd` (`GetClassNameW`).
   * @param hwnd - window or control handle.
   * @param signal - optional cancellation signal.
   * @returns the class name, or `undefined` when Windows gives none.
   */
  getWindowClassName(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<string | undefined>
  /**
   * The top-level window that holds `hwnd` (`GetAncestor` with `GA_ROOT`).
   * @param hwnd - window or control handle.
   * @param signal - optional cancellation signal.
   * @returns the top-level window, `hwnd` itself when Windows gives none.
   */
  getRootWindow(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<WindowsHwnd>
  /**
   * Ask Windows to bring a top-level window to the front (`SetForegroundWindow`). Windows may refuse.
   * @param hwnd - top-level window.
   * @param signal - optional cancellation signal.
   */
  setForegroundWindow(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<void>
  /**
   * Resolve the currently active foreground window (`GetForegroundWindow`).
   * @param signal - optional cancellation signal.
   * @returns foreground HWND, or `undefined`.
   */
  getForegroundWindow(signal?: AbortSignal): Promise<WindowsHwnd | undefined>
  /**
   * Convert physical virtual-desktop coordinates to client coordinates of `hwnd` (`ScreenToClient`), for a posted
   * message. `undefined` also when the window counts in scaled pixels, where such a message would miss.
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
   * Observe activity while the person can take over. The live adapter reads only the activity tick.
   * @param listener - callback receiving activity without key contents.
   * @returns idempotent unsubscribe function removing the hook subscription.
   */
  subscribeLowLevelInputHooks(listener: (event: WindowsLowLevelHookEvent) => void): () => void
  /**
   * Report changes to the monitor geometry or effective DPI.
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

/** Minimal typed surface of a DLL loaded via `koffi`. */
export interface KoffiLibrary {
  /**
   * Bind one exported Win32 function by C prototype signature.
   * @param signature - C calling convention and parameter signature.
   * @returns callable binding for that native export.
   */
  func(signature: string): (...args: readonly unknown[]) => unknown
}

/** Minimal typed surface of the `koffi` FFI module loaded lazily on `win32`. */
export interface KoffiModule {
  /**
   * Load a native Windows DLL by name (for example `'user32.dll'`).
   * @param dllName - DLL filename or path.
   * @returns loaded library handle.
   */
  load(dllName: string): KoffiLibrary
  /**
   * Declare an anonymous COM method type.
   * @param convention - ABI of the native function.
   * @param result - Native return type.
   * @param args - Native parameter types.
   * @returns Opaque method prototype.
   */
  proto(convention: string, result: string, args: string[]): unknown
  /**
   * Get an in-process byte buffer address for validating returned SID offsets.
   * @param buffer - Storage supplied to GetTokenInformation.
   * @returns Address of the first byte.
   */
  address(buffer: Uint8Array): bigint
  /**
   * Read a native pointer from a COM interface.
   * @param ptr - Interface or vtable pointer.
   * @param offset - Byte offset of the requested pointer.
   * @param type - Native pointer type.
   * @returns Decoded pointer.
   */
  decode(ptr: unknown, offset: number, type: string): unknown
  /**
   * Invoke a native vtable entry.
   * @param ptr - Native method address.
   * @param type - Method prototype.
   * @param args - Interface pointer followed by method arguments.
   * @returns HRESULT or reference count.
   */
  call(ptr: unknown, type: unknown, ...args: readonly unknown[]): unknown
  /**
   * Get the pointer type of a prototype, as callback registration needs it.
   * @param type - Prototype from {@link KoffiModule.proto}.
   * @returns Opaque pointer type.
   */
  pointer(type: unknown): unknown
  /**
   * Make a native callback from a function.
   * @param callback - Function the native code calls.
   * @param type - Pointer type of the callback.
   * @returns Callback address to pass as a pointer argument.
   */
  register(callback: (...args: unknown[]) => number, type: unknown): unknown
  /**
   * Release a callback made by {@link KoffiModule.register}.
   * @param callback - Address returned by registration.
   */
  unregister(callback: unknown): void
}

/** Async loader returning the `koffi` runtime on `win32`. */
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
  /** Session-scoped polling cadence for input activity. */
  readonly pollIntervalMs?: number | undefined
  /** Polling cadence for display topology and DPI. */
  readonly displayPollIntervalMs?: number | undefined
  /** Pointer movement threshold in physical pixels at or below which pure cursor jitter is ignored. */
  readonly pointerNoisePx?: number | undefined
  /** Diagnostic sink for parts of the machine that could not be read. */
  readonly log?: ((message: string) => void) | undefined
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
 * @throws HostScreenDriverError with code `'CAPTURE_UNSUPPORTED'` when build `< 19041`.
 */
export function assertWindowsCaptureExclusionSupported(buildInfo: WindowsBuildInfo): void {
  if (!isWindowsCaptureExclusionSupported(buildInfo)) {
    throw new HostScreenDriverError(
      'CAPTURE_UNSUPPORTED',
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
  const blockedByAccess = targetToken.accessDenied === true || processToken.accessDenied === true
  const blockedByUipi = blockedByElevation || blockedByIntegrity || blockedByAccess
  const hwndLabel = targetHwnd === undefined ? '' : ` (HWND ${hwndKey(targetHwnd)})`
  const blocker = !blockedByUipi ? undefined : blockedByAccess ? 'unverified' as const : 'elevated' as const
  const reason = blocker === 'elevated'
    ? `This one window${hwndLabel} (PID ${targetToken.pid}) runs as administrator and Orsus does not, so Windows lets Orsus neither click nor type in it. Ask the person to take over this step in that window, and continue with the other windows. No permission setting changes this.`
    : processToken.accessDenied === true
      ? 'Orsus could not read its own Windows privileges, so it cannot compare them with the target window. Input stays refused. Restart Orsus; do this step yourself until then.'
      : blocker === 'unverified'
        ? `Windows did not let Orsus read the privileges of the process that owns this window${hwndLabel} (PID ${targetToken.pid}). It may run as administrator, as the system or another user, or be protected. Input into it stays refused. Please do this step directly. No permission setting changes this.`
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
    ...(blocker === undefined ? {} : { blocker }),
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
    && 'proto' in value && typeof value.proto === 'function'
    && 'address' in value && typeof value.address === 'function'
    && 'decode' in value && typeof value.decode === 'function'
    && 'call' in value && typeof value.call === 'function'
    && 'register' in value && typeof value.register === 'function'
    && 'unregister' in value && typeof value.unregister === 'function'
}

function failureName(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name
}

async function defaultLoadKoffi(): Promise<KoffiModule> {
  const specifier = 'koffi'
  let imported: unknown
  try {
    imported = await import(specifier)
  } catch (error) {
    throw new HostScreenDriverError(
      'HELPER_UNAVAILABLE',
      `Windows could not load the native "koffi" package (${failureName(error)}, ${process.arch}). No permission is missing. Reinstall Orsus for this processor, and check whether security software removed files from its folder.`,
      { cause: error },
    )
  }
  const candidate = typeof imported === 'object' && imported !== null && 'default' in imported
    ? imported.default
    : imported
  if (!isKoffiModule(candidate)) {
    throw new HostScreenDriverError(
      'HELPER_UNAVAILABLE',
      'The installed "koffi" module is missing native function or pointer operations. Reinstall Orsus.',
    )
  }
  return candidate
}

const GA_ROOT = 2
const TOKEN_QUERY = 0x0008
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const TOKEN_ELEVATION_CLASS = 20
const TOKEN_INTEGRITY_LEVEL_CLASS = 25
/** The last-input time can be stamped shortly after `SendInput` returns. */
const OWN_INPUT_SETTLE_MS = 100
const WTS_CURRENT_SESSION = -1
const WTS_SESSION_INFO_EX = 25
const WTS_DISCONNECTED = 4
const WTS_SESSION_LOCKED = 0

interface BoundWin32Functions {
  readonly pointerSize: 4 | 8
  readonly address: (buffer: Uint8Array) => bigint
  readonly processImage: (...args: readonly unknown[]) => unknown
  readonly display: ReturnType<typeof bindWin32Display>
  readonly automation: ReturnType<typeof bindWin32Automation>
  readonly windowAt: (...args: readonly unknown[]) => unknown
  readonly lastInput: (...args: readonly unknown[]) => unknown
  readonly setWindowDisplayAffinity: (...args: readonly unknown[]) => unknown
  readonly getWindowDisplayAffinity: (...args: readonly unknown[]) => unknown
  readonly postMessageW: (...args: readonly unknown[]) => unknown
  readonly sendInput: (...args: readonly unknown[]) => unknown
  readonly getForegroundWindow: (...args: readonly unknown[]) => unknown
  readonly setForegroundWindow: (...args: readonly unknown[]) => unknown
  readonly getClassName: (...args: readonly unknown[]) => unknown
  readonly getAncestor: (...args: readonly unknown[]) => unknown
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
  /** Milliseconds since start, on the clock of the last-input time. */
  readonly tickCount: (() => number | undefined)
  /** Whether a mouse button virtual-key (`0x01`, `0x02`, `0x04`) is currently pressed (`GetAsyncKeyState`). */
  readonly mouseButtonDown: (() => boolean)
  /** Whether Windows Terminal Services reports the session locked or disconnected; `undefined` when it cannot say. */
  readonly sessionLockedByWts: (() => boolean | undefined)
}

function bindTickCount(koffi: KoffiModule, log: (message: string) => void): () => number | undefined {
  try {
    const tick = koffi.load('kernel32.dll').func('uint32_t __stdcall GetTickCount()')
    return () => {
      const value = tick()
      return typeof value === 'number' ? value : undefined
    }
  } catch (error) {
    log(`[host-screen.windows] no tick count: ${failureName(error)}`)
    return () => undefined
  }
}

function bindSessionState(koffi: KoffiModule, log: (message: string) => void): () => boolean | undefined {
  try {
    const wts = koffi.load('wtsapi32.dll')
    const query = wts.func('int32_t __stdcall WTSQuerySessionInformationW(uintptr_t, int32_t, int32_t, _Out_ void **, _Out_ uint32_t *)')
    const free = wts.func('void __stdcall WTSFreeMemory(void *)')
    return () => {
      const out: unknown[] = [null]
      const length = [0]
      if (!query(0, WTS_CURRENT_SESSION, WTS_SESSION_INFO_EX, out, length) || !out[0]) return undefined
      try {
        // WTSINFOEXW: Level, padding, SessionId, SessionState, SessionFlags.
        if ((length[0] ?? 0) < 20 || koffi.decode(out[0], 0, 'int32_t') !== 1) return undefined
        if (koffi.decode(out[0], 12, 'int32_t') === WTS_DISCONNECTED) return true
        const flags = koffi.decode(out[0], 16, 'int32_t')
        return flags === WTS_SESSION_LOCKED ? true : flags === 1 ? false : undefined
      } finally {
        free(out[0])
      }
    }
  } catch (error) {
    log(`[host-screen.windows] no session state: ${failureName(error)}`)
    return () => undefined
  }
}

/** UI Automation is separate from pictures and pointer input: without it those still work. */
function bindAutomation(koffi: KoffiModule, pointerSize: 4 | 8, log: (message: string) => void): ReturnType<typeof bindWin32Automation> {
  try {
    return bindWin32Automation(koffi, pointerSize)
  } catch (error) {
    log(`[host-screen.windows] UI Automation is not available: ${failureName(error)}`)
    return { inspect: () => undefined, dispatch: () => false, tree: () => [], available: () => false }
  }
}

function bindMouseButtons(user32: KoffiLibrary, log: (message: string) => void): () => boolean {
  try {
    const keyState = user32.func('int16_t __stdcall GetAsyncKeyState(int32_t)')
    return () => {
      for (const vk of [0x01, 0x02, 0x04]) {
        const state = keyState(vk)
        if (typeof state === 'number' && (state & 0x8000) !== 0) return true
      }
      return false
    }
  } catch (error) {
    log(`[host-screen.windows] no mouse button state: ${failureName(error)}`)
    return () => false
  }
}

function bindWin32Functions(koffi: KoffiModule, pointerSize: 4 | 8, log: (message: string) => void): BoundWin32Functions {
  const user32 = koffi.load('user32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const advapi32 = koffi.load('advapi32.dll')
  if (!isKoffiLibrary(user32) || !isKoffiLibrary(kernel32) || !isKoffiLibrary(advapi32)) {
    throw new HostScreenDriverError('HELPER_UNAVAILABLE', 'Failed to bind Win32 system DLLs via koffi. Reinstall Orsus.')
  }
  return {
    pointerSize,
    address: buffer => koffi.address(buffer),
    processImage: kernel32.func('int32_t __stdcall QueryFullProcessImageNameW(uintptr_t, uint32_t, void *, _Inout_ uint32_t *)'),
    display: bindWin32Display(koffi, log),
    automation: bindAutomation(koffi, pointerSize, log),
    tickCount: bindTickCount(koffi, log),
    mouseButtonDown: bindMouseButtons(user32, log),
    sessionLockedByWts: bindSessionState(koffi, log),
    windowAt: user32.func('uintptr_t __stdcall WindowFromPoint(int64_t)'),
    lastInput: user32.func('int32_t __stdcall GetLastInputInfo(void *)'),
    setWindowDisplayAffinity: user32.func('int32_t __stdcall SetWindowDisplayAffinity(uintptr_t hWnd, uint32_t dwAffinity)'),
    getWindowDisplayAffinity: user32.func('int32_t __stdcall GetWindowDisplayAffinity(uintptr_t hWnd, _Out_ uint32_t *pdwAffinity)'),
    postMessageW: user32.func('int32_t __stdcall PostMessageW(uintptr_t hWnd, uint32_t Msg, uintptr_t wParam, intptr_t lParam)'),
    sendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, void *pInputs, int32_t cbSize)'),
    getForegroundWindow: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
    setForegroundWindow: user32.func('int32_t __stdcall SetForegroundWindow(uintptr_t hWnd)'),
    getClassName: user32.func('int32_t __stdcall GetClassNameW(uintptr_t hWnd, void *lpClassName, int32_t nMaxCount)'),
    getAncestor: user32.func('uintptr_t __stdcall GetAncestor(uintptr_t hWnd, uint32_t gaFlags)'),
    getCursorPos: user32.func('int32_t __stdcall GetCursorPos(void *lpPoint)'),
    screenToClient: user32.func('int32_t __stdcall ScreenToClient(uintptr_t hWnd, void *lpPoint)'),
    getWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32_t *lpdwProcessId)'),
    openInputDesktop: user32.func('uintptr_t __stdcall OpenInputDesktop(uint32_t dwFlags, int32_t fInherit, uint32_t dwDesiredAccess)'),
    closeDesktop: user32.func('int32_t __stdcall CloseDesktop(uintptr_t hDesktop)'),
    getCurrentProcess: kernel32.func('uintptr_t __stdcall GetCurrentProcess()'),
    openProcess: kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t dwDesiredAccess, int32_t fInheritHandle, uint32_t dwProcessId)'),
    closeHandle: kernel32.func('int32_t __stdcall CloseHandle(uintptr_t hObject)'),
    openProcessToken: advapi32.func('int32_t __stdcall OpenProcessToken(uintptr_t ProcessHandle, uint32_t DesiredAccess, _Out_ uintptr_t *TokenHandle)'),
    getTokenInformation: advapi32.func('int32_t __stdcall GetTokenInformation(uintptr_t TokenHandle, uint32_t TokenInformationClass, void *TokenInformation, uint32_t TokenInformationLength, _Out_ uint32_t *ReturnLength)'),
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
  const tokenHandle = asHandleNumber(tokenOut[0])
  if (!opened || tokenHandle === undefined) {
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

    const ilBuf = Buffer.alloc(128)
    const ilLen = [0]
    const gotIl = Boolean(fns.getTokenInformation(tokenHandle, TOKEN_INTEGRITY_LEVEL_CLASS, ilBuf, ilBuf.length, ilLen))
    // TOKEN_MANDATORY_LABEL points to the S-1-16-RID SID inside the returned buffer. Padding can follow the RID.
    const sid = fns.pointerSize === 8 ? ilBuf.readBigUInt64LE() : BigInt(ilBuf.readUInt32LE())
    const offset = Number(sid - fns.address(ilBuf))
    const length = ilLen[0] ?? 0
    if (!gotElevation || elevationLen[0] !== 4 || !gotIl || length > ilBuf.length
      || offset < fns.pointerSize * 2 || offset + 12 > length
      || ilBuf[offset] !== 1 || ilBuf[offset + 1] !== 1 || ilBuf.readUIntBE(offset + 2, 6) !== 16) {
      return { pid, elevated, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH, accessDenied: true }
    }
    return { pid, elevated, integrityLevel: ilBuf.readUInt32LE(offset + 8) }
  } finally {
    fns.closeHandle(tokenHandle)
  }
}

function withProcessName(
  fns: BoundWin32Functions,
  element: WindowsUiaElementInfo | undefined,
): WindowsUiaElementInfo | undefined {
  if (!element?.pid) return element
  const handle = asHandleNumber(fns.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, element.pid))
  if (!handle) return element
  try {
    const capacity = 32768 // maximum Win32 extended path in WCHARs
    const chars = [capacity]
    const path = Buffer.alloc(capacity * 2)
    if (!fns.processImage(handle, 0, path, chars)) return element
    const length = chars[0] ?? 0
    if (length < 1 || length >= capacity) return element
    const executablePath = path.toString('utf16le', 0, length * 2)
    return { ...element, executablePath, processName: win32.basename(executablePath) }
  } finally {
    fns.closeHandle(handle)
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

  const log = options.log ?? (() => {})
  let boundPromise: Promise<BoundWin32Functions> | undefined
  const ensureBound = (): Promise<BoundWin32Functions> => {
    boundPromise ??= loadKoffi().then(koffi => bindWin32Functions(koffi, pointerSize, log)).catch((error: unknown) => {
      boundPromise = undefined
      if (error instanceof HostScreenDriverError) throw error
      throw new HostScreenDriverError(
        'HELPER_UNAVAILABLE',
        `Windows native bindings could not be initialized (${failureName(error)}). No permission is missing. Reinstall Orsus, and check whether security software blocks it.`,
        { cause: error },
      )
    })
    return boundPromise
  }

  const interval = options.pollIntervalMs ?? resolveConfig().monitorPollIntervalMs
  const displayInterval = options.displayPollIntervalMs ?? resolveConfig().displayPollIntervalMs
  const pointerNoisePx = options.pointerNoisePx ?? resolveConfig().pointerNoisePx
  const inputListeners = new Set<(event: WindowsLowLevelHookEvent) => void>()
  const displayListeners = new Set<(event: WindowsDisplayNotification) => void>()
  let lastActivity: number | undefined
  let lastCursor: { readonly x: number; readonly y: number } | undefined
  /** Tick range of the newest input this process sent. */
  let ownInput: { readonly from: number; readonly to: number } | undefined
  let lastLayout: string | undefined
  let inputTimer: ReturnType<typeof setInterval> | undefined
  let displayTimer: ReturnType<typeof setInterval> | undefined

  function activityTick(fns: BoundWin32Functions): number | undefined {
    const info = new Uint32Array([8, 0])
    return fns.lastInput(info) ? info[1] : undefined
  }

  function readCursor(fns: BoundWin32Functions): { readonly x: number; readonly y: number } | undefined {
    try {
      const point = new Int32Array(2)
      const ok = fns.display.physical(() => Boolean(fns.getCursorPos(point)))
      return ok ? { x: point[0] ?? 0, y: point[1] ?? 0 } : undefined
    } catch {
      return undefined
    }
  }

  function pollInput(fns: BoundWin32Functions): void {
    if (inputListeners.size) {
      const tick = activityTick(fns)
      const own = tick !== undefined && ownInput !== undefined
        && ((tick - ownInput.from) >>> 0) <= ((ownInput.to - ownInput.from) >>> 0)
      const firstObservation = lastActivity === undefined && tick !== undefined
      const changed = tick === undefined || (lastActivity !== undefined && tick !== lastActivity && !own)
      lastActivity = tick
      if (firstObservation || own) {
        lastCursor = readCursor(fns)
        return
      }
      if (changed) {
        const cursor = readCursor(fns)
        const prev = lastCursor
        if (tick === undefined || cursor === undefined || prev === undefined) {
          lastCursor = cursor
          for (const notify of inputListeners) {
            notify({ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, vkCode: 0, flags: 0, dwExtraInfo: 0n })
          }
          return
        }
        const distance = Math.hypot(cursor.x - prev.x, cursor.y - prev.y)
        if (distance > 0) {
          const buttonDown = fns.mouseButtonDown()
          if (!buttonDown && distance <= pointerNoisePx) {
            return
          }
          lastCursor = cursor
          const event: WindowsLowLevelHookEvent = buttonDown
            ? {
              kind: 'keyboard',
              message: WIN32_MESSAGES.WM_KEYDOWN,
              vkCode: 0,
              flags: 0,
              dwExtraInfo: 0n,
              mouseButtonDown: true,
            }
            : {
              kind: 'mouse',
              message: WIN32_MESSAGES.WM_MOUSEMOVE,
              x: cursor.x,
              y: cursor.y,
              fromX: prev.x,
              fromY: prev.y,
              flags: 0,
              dwExtraInfo: 0n,
            }
          for (const notify of inputListeners) notify(event)
          return
        }
        const buttonDown = fns.mouseButtonDown()
        lastCursor = cursor
        for (const notify of inputListeners) {
          notify({
            kind: 'keyboard',
            message: WIN32_MESSAGES.WM_KEYDOWN,
            vkCode: 0,
            flags: 0,
            dwExtraInfo: 0n,
            ...(buttonDown ? { mouseButtonDown: true } : {}),
          })
        }
      }
    }
  }

  function pollDisplay(fns: BoundWin32Functions): void {
    if (displayListeners.size) {
      let monitors: WindowsMonitorInfo[]
      try {
        monitors = fns.display.enumerateMonitors()
      } catch (error) {
        if (!(error instanceof HostScreenDriverError)) throw error
        monitors = []
      }
      const layout = JSON.stringify(monitors, (_, value: unknown) => typeof value === 'bigint' ? String(value) : value)
      if (lastLayout !== undefined && layout !== lastLayout) {
        for (const notify of displayListeners) notify({ message: WIN32_MESSAGES.WM_DISPLAYCHANGE, monitors })
      }
      lastLayout = layout
    }
  }

  /** A UI Automation fault leaves the element unknown; pointer input and pictures do not depend on it. */
  function inspect(fns: BoundWin32Functions, point?: { readonly x: number; readonly y: number }): WindowsUiaElementInfo | undefined {
    try {
      return fns.display.physical(() => fns.automation.inspect(point))
    } catch (error) {
      if (!(error instanceof HostScreenDriverError)) throw error
      log(`[host-screen.windows] UI Automation inspection failed: ${error.message}`)
      return undefined
    }
  }

  function subscribe<T>(listeners: Set<T>, listener: T): () => void {
    listeners.add(listener)
    void ensureBound().then((fns) => {
      if (!listeners.has(listener)) return
      if (inputListeners.size && !inputTimer) {
        pollInput(fns)
        if (inputListeners.size) inputTimer = setInterval(() => { pollInput(fns) }, interval).unref()
      }
      if (displayListeners.size && !displayTimer) {
        pollDisplay(fns)
        if (displayListeners.size) displayTimer = setInterval(() => { pollDisplay(fns) }, displayInterval).unref()
      }
    }, () => {
      for (const notify of inputListeners) {
        notify({ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, vkCode: 0, flags: 0, dwExtraInfo: 0n })
      }
    })
    return () => {
      listeners.delete(listener)
      if (!inputListeners.size) {
        clearInterval(inputTimer)
        inputTimer = undefined
        lastActivity = undefined
        lastCursor = undefined
      }
      if (!displayListeners.size) {
        clearInterval(displayTimer)
        displayTimer = undefined
        lastLayout = undefined
      }
    }
  }

  return {
    fullDisplayAvailable: isWindowsCaptureExclusionSupported(buildInfo),
    getWindowsBuildInfo(): WindowsBuildInfo {
      return buildInfo
    },

    async enumerateMonitors(signal?: AbortSignal): Promise<readonly WindowsMonitorInfo[]> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.enumerateMonitors()
    },

    async getCursorPosition(signal?: AbortSignal): Promise<{ readonly x: number; readonly y: number } | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const point = new Int32Array(2)
      const ok = fns.display.physical(() => Boolean(fns.getCursorPos(point)))
      return ok ? { x: point[0] ?? 0, y: point[1] ?? 0 } : undefined
    },

    async listWindows(signal?: AbortSignal): Promise<readonly WindowsScreenWindow[]> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.listWindows()
    },

    async readWindowTree(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<readonly WindowsUiaNode[]> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.physical(() => fns.automation.tree(BigInt(hwnd)))
    },

    async getWindowDisplayAffinity(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<number> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const out = [0]
      const ok = Boolean(fns.getWindowDisplayAffinity(hwnd, out))
      if (!ok) throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Windows cannot verify capture exclusion for the host window.')
      return out[0] ?? WDA_NONE
    },

    async setWindowDisplayAffinity(hwnd: WindowsHwnd, affinity: number, signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted()
      assertWindowsCaptureExclusionSupported(buildInfo)
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return Boolean(fns.setWindowDisplayAffinity(hwnd, affinity))
    },

    async captureMonitorFrame(hmonitor: WindowsHwnd, signal?: AbortSignal, region?: DisplayBounds): Promise<WindowsCapturedFrame> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      assertWindowsCaptureExclusionSupported(buildInfo)
      return fns.display.capture(hmonitor, region)
    },

    async inspectElementAtPoint(x: number, y: number, signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return withProcessName(fns, inspect(fns, { x, y }))
    },

    async getFocusedElement(signal?: AbortSignal): Promise<WindowsUiaElementInfo | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return withProcessName(fns, inspect(fns))
    },

    async windowFromPoint(x: number, y: number, signal?: AbortSignal): Promise<WindowsHwnd | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.physical(() => asHandleNumber(fns.windowAt(packWindowsPoint({ x, y }))))
    },

    async getWindowClassName(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<string | undefined> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const chars = Buffer.alloc(512)
      const length = fns.getClassName(hwnd, chars, chars.length / 2)
      return typeof length === 'number' && length > 0 ? chars.toString('utf16le', 0, length * 2) : undefined
    },

    async getRootWindow(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<WindowsHwnd> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      return asHandleNumber(fns.getAncestor(hwnd, GA_ROOT)) ?? hwnd
    },

    async setForegroundWindow(hwnd: WindowsHwnd, signal?: AbortSignal): Promise<void> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      fns.setForegroundWindow(hwnd)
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
      if (!fns.display.sharesPixels(hwnd, { x, y })) return undefined
      const point = new Int32Array([Math.round(x), Math.round(y)])
      const ok = fns.display.physical(() => Boolean(fns.screenToClient(hwnd, point)))
      return ok ? { x: point[0] ?? 0, y: point[1] ?? 0 } : undefined
    },

    async getCurrentProcessToken(signal?: AbortSignal): Promise<WindowsTokenElevation> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      const handle = asHandleNumber(fns.getCurrentProcess())
      if (handle === undefined) {
        return { pid: process.pid, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM, accessDenied: true }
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
      const procHandle = asHandleNumber(fns.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid))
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

    async uiaInvokeAtPoint(x: number, y: number, signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.physical(() => fns.automation.dispatch({ x, y }))
    },

    async uiaSetValue(
      point: { readonly x: number; readonly y: number } | undefined,
      value: string,
      signal?: AbortSignal,
    ): Promise<boolean> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      signal?.throwIfAborted()
      return fns.display.physical(() => fns.automation.dispatch(point, value))
    },

    async postWindowMessages(
      hwnd: WindowsHwnd,
      messages: readonly Win32PostMessage[],
      signal?: AbortSignal,
    ): Promise<boolean> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      let delivered = false
      for (const packet of messages) {
        signal?.throwIfAborted()
        const ok = Boolean(fns.postMessageW(hwnd, packet.msg, packet.wParam, packet.lParam))
        if (!ok && delivered) {
          throw new HostScreenDriverError('INPUT_PARTIAL', 'Windows accepted only part of the input sequence. Check the window before repeating it.')
        }
        if (!ok) return false
        delivered = true
      }
      return delivered
    },

    async sendInputs(records: readonly Win32SendInputRecord[], signal?: AbortSignal): Promise<number> {
      signal?.throwIfAborted()
      if (records.length === 0) return 0
      const fns = await ensureBound()
      const { buffer, structSize } = encodeWin32SendInputBuffer(records, pointerSize)
      if (inputListeners.size) pollInput(fns)
      signal?.throwIfAborted()
      const from = fns.tickCount()
      const sent = fns.sendInput(records.length, buffer, structSize)
      const to = fns.tickCount()
      if (sent && inputListeners.size) {
        lastActivity = activityTick(fns)
        lastCursor = readCursor(fns)
        ownInput = from === undefined || to === undefined ? undefined : { from, to: (to + OWN_INPUT_SETTLE_MS) >>> 0 }
      }
      return typeof sent === 'number' ? sent : 0
    },

    async probeAccess(signal) {
      const fns = await ensureBound()
      signal?.throwIfAborted()
      let screenRecording: boolean
      let displayFailure: string | undefined
      try {
        screenRecording = isWindowsCaptureExclusionSupported(buildInfo) && fns.display.enumerateMonitors().length > 0
      } catch (error) {
        if (!(error instanceof HostScreenDriverError)) throw error
        screenRecording = false
        displayFailure = error.message
      }
      let accessibility = false
      try {
        accessibility = fns.automation.available()
      } catch (error) {
        if (!(error instanceof HostScreenDriverError)) throw error
        log(`[host-screen.windows] UI Automation failed: ${error.message}`)
      }
      return { screenRecording, accessibility, listenEvent: activityTick(fns) !== undefined, displayFailure }
    },

    async isSessionLocked(signal?: AbortSignal): Promise<boolean | null> {
      signal?.throwIfAborted()
      const fns = await ensureBound()
      if (fns.sessionLockedByWts() === true) return true
      let opened: boolean | undefined
      try {
        // DESKTOP_SWITCHDESKTOP: refused while another desktop (sign-in, UAC) receives input.
        const desktop = asHandleNumber(fns.openInputDesktop(0, 0, 0x0100))
        opened = desktop !== undefined
        if (desktop !== undefined) fns.closeDesktop(desktop)
      } catch (_error) {
        // A failing call says nothing about the lock; the foreground window and the picture still can.
        opened = undefined
      }
      // A refusal alone is not a lock: a window in front means a person is using this desktop.
      if (opened === true || asHandleNumber(fns.getForegroundWindow()) !== undefined) return false
      return opened === false ? true : null
    },

    subscribeLowLevelInputHooks(listener): () => void {
      return subscribe(inputListeners, listener)
    },

    subscribeDisplayNotifications(listener): () => void {
      return subscribe(displayListeners, listener)
    },

    dispose(): Promise<void> {
      clearInterval(inputTimer)
      clearInterval(displayTimer)
      inputTimer = undefined
      displayTimer = undefined
      inputListeners.clear()
      displayListeners.clear()
      boundPromise = undefined
      return Promise.resolve()
    },
  }
}
