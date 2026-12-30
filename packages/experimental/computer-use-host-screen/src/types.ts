/**
 * OS-neutral types, driver seam (`HostScreenDriver`), and Host service (`ctx.hostScreen`)
 * for full-screen computer use across macOS (CU-3), Windows (CU-4), Linux (CU-5), and
 * takeover coordination (CU-10b).
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/types
 */

import type { CuaAppIdentity, CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import type { DisplayBounds, DisplayId, DisplayInfo, PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import { HarnessError } from '@moonweaveai/orsus-llm'

/** Supported host operating system driver platforms. */
export type HostScreenPlatform = 'macos' | 'windows' | 'linux' | 'fake'

/** Configured display capture encoding formats. */
export const HOST_SCREEN_IMAGE_FORMATS = ['webp', 'jpeg', 'png'] as const

/** Output image encoding format supported by the host-screen pipeline. */
export type HostScreenImageFormat = (typeof HOST_SCREEN_IMAGE_FORMATS)[number]

/** Encoded image MIME types produced by the host-screen capture and crop pipeline. */
export type HostScreenImageMimeType = 'image/webp' | 'image/jpeg' | 'image/png'

/** Stable machine-routable failure codes raised by the host-screen driver and provider. */
export type HostScreenErrorCode =
  | 'HOST_SCREEN_DRIVER_UNIMPLEMENTED'
  | 'SECURE_FIELD_REFUSED'
  | 'HELPER_CRASHED'
  | 'HELPER_RESTART_EXHAUSTED'
  | 'FRAME_NOT_CACHED'
  | 'DISPLAY_NOT_FOUND'
  | 'DISPLAY_UNAVAILABLE'
  | 'APP_PROVIDER_UNAVAILABLE'
  | 'COMPUTER_ENV_UNSUPPORTED'
  /** An operating-system permission is missing. Only macOS grants such permissions. */
  | 'PERMISSION_DENIED'
  | 'SCREEN_LOCKED'
  | 'LOCK_STATE_UNKNOWN'
  | 'CAPTURE_UNSUPPORTED'
  | 'TARGET_ELEVATED'
  | 'TARGET_UNVERIFIED'
  /** The input would land in one of Orsus's own windows, which the agent never operates. */
  | 'ORSUS_WINDOW'
  | 'WINDOW_CHANGED'
  | 'ACTION_TARGET_CHANGED'
  | 'TARGET_CHANGED'
  | 'NO_WINDOW_AT_TARGET'
  | 'FOCUS_MOVED'
  | 'INPUT_PARTIAL'
  | 'INPUT_SUPERSEDED'
  | 'SHARING_DECLINED'
  | 'HELPER_UNAVAILABLE'
  | 'HELPER_TIMEOUT'
  | 'INVALID_ARGUMENT'

/** Typed structured failure raised by host-screen drivers and `ctx.hostScreen`. */
export class HostScreenDriverError extends HarnessError {
  declare readonly code: HostScreenErrorCode

  /**
   * @param code - stable machine-routable error code.
   * @param message - actionable description of what failed.
   * @param options - optional causal error metadata.
   */
  constructor(code: HostScreenErrorCode, message: string, options?: ErrorOptions) {
    const prefixed = message.startsWith(`${code}:`) ? message : `${code}: ${message}`
    super(prefixed, code, options)
    this.name = 'HostScreenDriverError'
  }
}

/** Static capability flags advertised by a {@link HostScreenDriver}. */
export interface HostScreenCapabilities {
  /** Operating system or fake backend platform identifier. */
  readonly platform: HostScreenPlatform
  /** Whether display-scoped operations without `appHandle` are supported. */
  readonly fullDisplay: boolean
  /** Whether the driver excludes Orsus Electron PIDs at capture time. */
  readonly supportsCaptureExclusion: boolean
  /** Whether synthetic HID inputs carry an identifiable tag readable by the person-input monitor. */
  readonly supportsSyntheticEventTagging: boolean
  /** Whether genuine person pointer/keyboard events can be observed independently of synthetic agent input. */
  readonly supportsPersonInputMonitor: boolean
  /** Whether pre-dispatch accessibility inspection detects secure password/credential fields. */
  readonly supportsSecureFieldDetection: boolean
  /** Whether the native helper can crop its cached full-resolution frame directly. */
  readonly supportsNativeCrop: boolean
  /** Input delivery tiers implemented by this driver (`1` AX, `2` per-process, `3` tagged HID). */
  readonly supportedTiers: readonly (1 | 2 | 3)[]
}

/** A state other than a missing permission that stops the screen from being used. */
export interface HostScreenProblem {
  /** Stable failure class. */
  readonly code: HostScreenErrorCode
  /** What happened and the person's next step. */
  readonly message: string
  /** True when no picture of the screen can be taken in this state. */
  readonly stopsCapture: boolean
}

/** Live OS permission preflight flags reported without opening system permission dialogs. */
export interface HostScreenPermissions {
  /** Whether Screen Recording / display capture permission is granted. */
  readonly screenRecording: boolean
  /** Whether Accessibility inspection and Tier-1 AX action permission is granted. */
  readonly accessibility: boolean
  /** Whether Input Monitoring / listen-only event tap permission is granted. */
  readonly listenEvent: boolean
  /** Console session lock state (`true` locked, `false` unlocked, `null` unverifiable). */
  readonly sessionLocked: boolean | null
  /** Set when a `false` flag or a refusal has a cause other than a missing permission. */
  readonly problem?: HostScreenProblem | undefined
}

/** Target application and Accessibility metadata resolved at display coordinates before input dispatch. */
export interface HostScreenTargetInspection {
  /** Resolved owning application identity (empty when targeting bare desktop or unavailable). */
  readonly app: CuaAppIdentity
  /** Native window identifier or handle when available. */
  readonly windowId?: number | string | undefined
  /** Owning window title when distinct from the control title. */
  readonly windowTitle?: string | undefined
  /** Accessibility role (for example `'AXButton'` or `'AXSecureTextField'`). */
  readonly role?: string | undefined
  /** Accessibility subrole when available. */
  readonly subrole?: string | undefined
  /** Accessible title, description, or window title when available. */
  readonly title?: string | undefined
  /** Current text or control value when available. */
  readonly value?: string | undefined
  /** Accessibility identifier when available. */
  readonly identifier?: string | undefined
  /** Target control or window bounding box in logical points when available. */
  readonly bounds?: DisplayBounds | undefined
  /** True when the targeted control is a secure password/credential input (`AXSecureTextField`). */
  readonly isSecureField: boolean
}

/** Region requested from a cached full-resolution frame for zero-recapture zoom crops. */
export interface CropRect {
  /** Left origin in pixels (default) or logical display points. */
  readonly x: number
  /** Top origin in pixels (default) or logical display points. */
  readonly y: number
  /** Positive crop width. */
  readonly width: number
  /** Positive crop height. */
  readonly height: number
  /** Coordinate space of `x`, `y`, `width`, and `height`; defaults to `'pixels'`. */
  readonly coordinateSpace?: 'pixels' | 'display-points' | undefined
}

/** Encoded zoom crop produced from a cached full-resolution display frame without recapturing. */
export interface EncodedCrop {
  /** Display that produced the cached source frame. */
  readonly displayId: DisplayId
  /** Encoded image media type. */
  readonly mimeType: HostScreenImageMimeType
  /** Base64-encoded cropped image bytes. */
  readonly dataBase64: string
  /** Raw encoded cropped image bytes. */
  readonly bytes: Uint8Array
  /** Cropped pixel width. */
  readonly pixelWidth: number
  /** Cropped pixel height. */
  readonly pixelHeight: number
  /** Source display backing scale factor. */
  readonly scaleFactor: number
  /** Applied pixel crop rectangle inside the cached full-resolution frame. */
  readonly cropRect: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
}

/** Options supplied to {@link HostScreenDriver.captureDisplay}. */
export interface DriverCaptureOptions {
  /** Target display id; omitted selects the display under the pointer or primary display. */
  readonly displayId?: DisplayId | undefined
  /** Process identifiers belonging to the Orsus Electron tree to exclude from capture. */
  readonly excludedPids?: readonly number[] | undefined
  /** Desired output encoding format. */
  readonly format?: HostScreenImageFormat | undefined
  /** Lossy encoding quality (`1`..`100`) for WebP or JPEG. */
  readonly quality?: number | undefined
  /** Maximum cached full-resolution frames retained inside the driver. */
  readonly maxCachedFrames?: number | undefined
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** The window in front as text, for a model that cannot read pictures. */
export interface DriverWindowText {
  readonly displayId: DisplayId
  /** Controls in reading order, framed in logical points relative to the display. */
  readonly elements: readonly {
    readonly role: string
    readonly name: string
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }[]
}

/** Raw display frame returned by {@link HostScreenDriver.captureDisplay}. */
export interface DriverCaptureResult {
  /** Display that produced this frame. */
  readonly displayId: DisplayId
  /** Encoded media type emitted by the driver. */
  readonly mimeType: HostScreenImageMimeType
  /** Encoded image bytes at full display pixel resolution. */
  readonly bytes: Uint8Array
  /** Pixel width of `bytes`. */
  readonly pixelWidth: number
  /** Pixel height of `bytes`. */
  readonly pixelHeight: number
  /** Display backing scale factor at capture time. */
  readonly scaleFactor: number
  /** Logical display bounds in OS global points. */
  readonly bounds: DisplayBounds
  /** Number of windows excluded by PID-tree filtering during this capture. */
  readonly excludedWindowCount: number
  /** Epoch milliseconds when the frame was captured. */
  readonly capturedAt: number
}

/** Display-level input action dispatched through {@link HostScreenDriver.dispatchInput}. */
export type DriverInputAction =
  | {
    readonly kind: 'click'
    readonly x: number
    readonly y: number
    readonly mouseButton?: CuaMouseButton | undefined
    readonly clickCount?: 1 | 2 | undefined
    readonly modifiers?: readonly CuaPointerModifier[] | undefined
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'drag'
    readonly fromX: number
    readonly fromY: number
    readonly toX: number
    readonly toY: number
    readonly mouseButton?: CuaMouseButton | undefined
    readonly modifiers?: readonly CuaPointerModifier[] | undefined
    readonly durationMs?: number | undefined
    readonly steps?: number | undefined
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'scroll'
    readonly x: number
    readonly y: number
    readonly deltaLinesX: number
    readonly deltaLinesY: number
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'hover'
    readonly x: number
    readonly y: number
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'typeText'
    readonly text: string
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'pressKey'
    readonly key: string
    readonly modifiers?: readonly CuaPointerModifier[] | undefined
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }
  | {
    readonly kind: 'setValue'
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly value: string
    readonly preferredTier?: 1 | 2 | 3 | undefined
  }

/** Dispatch receipt returned by {@link HostScreenDriver.dispatchInput}. */
export interface DriverInputReceipt {
  /** Always `true` once handed to the OS backend. */
  readonly dispatched: true
  /** `false` until a subsequent frame verifies screen state changed. */
  readonly verified: boolean
  /** Delivery tier actually executed (`1` AX, `2` per-process, `3` tagged HID). */
  readonly tier: 1 | 2 | 3
  /** One sentence for the model when the driver saw that the action changed nothing. */
  readonly note?: string
}

/** Held buttons and modifier key codes released by {@link HostScreenDriver.releaseHeldInputs}. */
export interface ReleasedHeldInputs {
  /** Mouse button names released (for example `['left']`). */
  readonly releasedButtons: readonly string[]
  /** Platform virtual modifier key codes released. */
  readonly releasedModifiers: readonly number[]
}

/** Topology or resolution reconfiguration event emitted when displays change. */
export interface DisplayChangeEvent {
  /** Monotonic reconfiguration counter reported by the driver. */
  readonly count: number
  /** Updated active display list after the change. */
  readonly displays: readonly DisplayInfo[]
  /** Epoch milliseconds when the display change was observed. */
  readonly changedAt: number
}

/** Listener notified whenever genuine non-synthetic person input is observed. */
export type PersonInputHandler = (event: PersonInput) => void

/** Listener notified whenever attached displays are added, removed, moved, or resized. */
export type DisplayChangeHandler = (event: DisplayChangeEvent) => void

/** Options for cropping a cached frame. */
export interface CropFrameOptions {
  /** Output encoding format; defaults to configured `captureFormat`. */
  readonly format?: HostScreenImageFormat | undefined
  /** Lossy output quality (`1`..`100`); defaults to configured `captureQuality`. */
  readonly quality?: number | undefined
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Per-call dispatch options forwarded from the provider to {@link HostScreenDriver.dispatchInput}. */
export interface DriverDispatchOptions {
  /**
   * True when `inspectTarget` or `inspectFocusedTarget` just verified this target with no intervening wait,
   * allowing drivers to skip a duplicate UI Automation query while keeping window and privilege checks intact.
   */
  readonly preInspected?: boolean | undefined
}

/**
 * OS-neutral native driver seam implemented for macOS (CU-3), Windows (CU-4), Linux (CU-5),
 * and deterministic tests (`FakeHostScreenDriver`).
 */
export interface HostScreenDriver {
  /** Target OS or fake backend name. */
  readonly platform: HostScreenPlatform
  /** Static capabilities supported by this driver. */
  readonly capabilities: HostScreenCapabilities
  /** Duration in milliseconds spent inside the most recent post-input observation check, when measured. */
  readonly lastObserveMs?: number | undefined
  /**
   * Enumerate currently attached displays.
   * @param signal - optional cancellation signal.
   * @returns list of active displays with logical point bounds and scale factors.
   */
  listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>
  /**
   * Resolve the display currently under the person's pointer, falling back to primary.
   * @param signal - optional cancellation signal.
   * @returns matched display metadata, or `undefined` when no displays are attached.
   */
  displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined>
  /**
   * Capture a full display screenshot excluding Orsus windows.
   * @param options - target display, excluded PIDs, format, quality, and cancellation.
   * @returns full-resolution captured frame and geometry.
   */
  captureDisplay(options?: DriverCaptureOptions): Promise<DriverCaptureResult>
  /**
   * Crop a region from the driver's latest cached full-resolution frame without recapturing.
   * @param displayId - target display id, or `undefined` for most recently cached display.
   * @param rect - crop rectangle.
   * @param options - output format, quality, and cancellation.
   * @returns encoded cropped image.
   */
  cropLastFrame(displayId: DisplayId | undefined, rect: CropRect, options?: CropFrameOptions): Promise<EncodedCrop>
  /**
   * Inspect target application identity, Accessibility role/title/bounds, and secure-field status at `(x, y)`.
   * @param x - display-local horizontal coordinate in logical points.
   * @param y - display-local vertical coordinate in logical points.
   * @param displayId - optional target display id.
   * @param signal - optional cancellation signal.
   * @returns target inspection metadata.
   */
  inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection>
  /**
   * Inspect the destination for keyboard input without pointer coordinates before user review.
   * @param displayId - display associated with the last capture.
   * @param signal - cancels inspection before dispatch.
   * @returns focused target metadata when available.
   */
  inspectFocusedTarget?(displayId?: DisplayId, signal?: AbortSignal): Promise<HostScreenTargetInspection | undefined>
  /**
   * Dispatch one display-level input action through the 3-tier routing stack.
   * @param displayId - optional target display id.
   * @param action - input operation to perform.
   * @param signal - optional cancellation signal.
   * @param options - optional dispatch hints from pre-dispatch target inspection.
   * @returns dispatch receipt with delivery tier and verification flag.
   */
  dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
    options?: DriverDispatchOptions,
  ): Promise<DriverInputReceipt>
  /**
   * Release any mouse buttons or modifier keys currently held by Tier-3 synthetic sequences.
   * @param signal - optional cancellation signal.
   * @returns released button names and modifier key codes.
   */
  releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs>
  /**
   * Subscribe to non-synthetic person input events filtered against `syntheticEventTag`.
   * @param handler - callback invoked for genuine person pointer and keyboard events.
   * @returns idempotent unsubscribe function.
   */
  subscribePersonInput(handler: PersonInputHandler): () => void
  /**
   * Subscribe to display hotplug and resolution reconfiguration events.
   * @param handler - callback invoked when display geometry or topology changes.
   * @returns idempotent unsubscribe function.
   */
  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void
  /**
   * Read the window in front as text. Absent where an app-scoped provider already offers that.
   * @param signal - optional cancellation signal.
   * @returns its controls, or `undefined` when there is no window to read.
   */
  readFrontWindow?(signal?: AbortSignal): Promise<DriverWindowText | undefined>
  /**
   * Check OS permissions required for capture, accessibility, and input monitoring without prompting.
   * @param signal - optional cancellation signal.
   * @returns permission preflight flags and session lock state.
   */
  checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions>
  /**
   * Optional helper recovery hook invoked once after a helper crash when within `helperRestartLimit`.
   * @param signal - optional cancellation signal.
   */
  restart?(signal?: AbortSignal): Promise<void>
  /**
   * Release all native connections, event monitors, and cached frames.
   * @returns completion after cleanup settles.
   */
  dispose(): Promise<void>
}

/** One step of {@link HostScreenService.selfTest}. */
export interface HostScreenSelfTestStep {
  /** Native parts loaded, displays listed, one picture taken, pointer read, input path ready. */
  readonly id: 'load' | 'displays' | 'picture' | 'pointer' | 'input'
  readonly ok: boolean
  /** Why the step failed, as a {@link HostScreenErrorCode}. */
  readonly code?: string
  /** Technical text of the failure. */
  readonly detail?: string
}

/**
 * Host service mounted at `ctx.hostScreen`, consumed by takeover coordination (CU-10b),
 * zoom-crop tools, and diagnostics.
 */
export interface HostScreenService {
  /** Static capabilities of the active {@link HostScreenDriver}. */
  readonly driverCapabilities: HostScreenCapabilities
  /**
   * Enumerate currently attached displays via the active host driver.
   * @param signal - optional cancellation signal.
   * @returns list of attached displays.
   */
  listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>
  /**
   * Inspect target app, AX metadata, and secure-field status at logical display point `(x, y)`.
   * @param x - display-local horizontal coordinate in logical points.
   * @param y - display-local vertical coordinate in logical points.
   * @param displayId - optional target display id.
   * @param signal - optional cancellation signal.
   * @returns target inspection metadata.
   */
  inspectTarget(
    x: number,
    y: number,
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection>
  /**
   * Crop a region from the latest cached full-resolution frame stored under `key` (display id or
   * session key) without recapturing from the OS compositor.
   * @param key - cache key (display id or agent/session key).
   * @param rect - crop rectangle.
   * @param options - optional encoding format, quality, and cancellation.
   * @returns encoded zoom crop.
   */
  cropLatestFrame(key: string, rect: CropRect, options?: CropFrameOptions): Promise<EncodedCrop>
  /**
   * Subscribe to filtered non-synthetic person pointer and keyboard events.
   * @param handler - listener invoked for genuine person events.
   * @returns idempotent unsubscribe function.
   */
  subscribePersonInput(handler: PersonInputHandler): () => void
  /**
   * Subscribe to display hotplug and resolution change events.
   * @param handler - listener invoked on display reconfiguration.
   * @returns idempotent unsubscribe function.
   */
  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void
  /**
   * Release any mouse buttons or modifier keys currently held by Tier-3 synthetic sequences.
   * @param signal - optional cancellation signal.
   * @returns released button names and modifier key codes.
   */
  releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs>
  /**
   * Check OS permission preflight flags without prompting.
   * @param signal - optional cancellation signal.
   * @returns current permission flags and console lock state.
   */
  checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions>
  /**
   * Try each part of screen control now. The picture stays in memory and no input is sent.
   * @param signal - cancels the test.
   * @returns every step with its result.
   */
  selfTest(signal?: AbortSignal): Promise<readonly HostScreenSelfTestStep[]>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host full-screen capture, zero-recapture zoom crop, target inspection, and person-input monitor service. */
    hostScreen: HostScreenService
  }
}
