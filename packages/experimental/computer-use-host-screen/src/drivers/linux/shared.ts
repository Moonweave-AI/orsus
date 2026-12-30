/**
 * Shared Linux host-screen helpers: overlay hide-capture-restore orchestration,
 * AT-SPI2 secure-field classification, display resolution, frame encoding/caching,
 * X11 modifier keysyms, and contained listener dispatch.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/shared
 */

import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ResolvedConfig } from '../../config.ts'
import { encodeImageBuffer, type HostScreenFrameCache, mimeTypeForFormat } from '../../encode.ts'
import {
  HostScreenDriverError,
  type DriverCaptureOptions,
  type DriverCaptureResult,
  type DriverInputAction,
  type HostScreenImageFormat,
  type HostScreenImageMimeType,
  type HostScreenTargetInspection,
} from '../../types.ts'

/** Hook supplied by the desktop shell to hide Orsus overlays during one Linux capture frame. */
export interface LinuxOverlayVisibilityController {
  /**
   * Hide Orsus bar and overlay windows immediately before display capture.
   * @param signal - optional cancellation signal.
   * @returns count of hidden windows when known, or void.
   */
  hideOverlays(signal?: AbortSignal): Promise<number | void> | number | void
  /**
   * Restore Orsus bar and overlay windows immediately after capture completes or fails.
   * @returns completion after overlays are visible again.
   */
  restoreOverlays(): Promise<void> | void
}

/** Measured hide-to-restore duration recorded for one Linux display capture. */
export interface OverlayHideTiming {
  /** Display captured while overlays were hidden. */
  readonly displayId: DisplayInfo['id']
  /** Elapsed milliseconds from entering `hideOverlays()` through completing `restoreOverlays()`. */
  readonly elapsedMs: number
  /** Configured warning threshold in milliseconds (default `20` ms, one 50–60 Hz frame). */
  readonly budgetMs: number
  /** True when `elapsedMs` exceeded `budgetMs`. */
  readonly exceededBudget: boolean
}

/** Encoded full-resolution frame produced by a Linux X11 or Wayland capture backend. */
export interface LinuxRawCapturedFrame {
  /** Encoded image bytes (`image/png`, `image/jpeg`, or `image/webp`). */
  readonly bytes: Uint8Array
  /** Media type of `bytes`. */
  readonly mimeType: HostScreenImageMimeType
  /** Pixel width of the captured display frame. */
  readonly pixelWidth: number
  /** Pixel height of the captured display frame. */
  readonly pixelHeight: number
  /** Optional epoch millisecond capture timestamp. */
  readonly capturedAt?: number | undefined
}

/** Standard X11/XKB keysyms for {@link CuaPointerModifier} values (used by XTest and RemoteDesktop portal). */
export const X11_MODIFIER_KEYSYMS: Readonly<Record<CuaPointerModifier, number>> = Object.freeze({
  shift: 0xffe1,
  control: 0xffe3,
  option: 0xffe9,
  command: 0xffeb,
  fn: 0xfe03,
})

const SECURE_ATSPI_ROLES: ReadonlySet<string> = new Set([
  'password-text',
  'role-password-text',
  'atspi-role-password-text',
  'axsecuretextfield',
])

/**
 * Validate and resolve the overlay hide-capture-restore warning budget in milliseconds.
 * When omitted, defaults to `20` ms (one compositor frame budget on Linux).
 * @param budgetMs - optional caller-provided budget override in milliseconds.
 * @returns validated positive finite budget in milliseconds.
 */
export function resolveOverlayHideBudgetMs(budgetMs?: number): number {
  if (budgetMs === undefined) return 20
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      `overlayHideBudgetMs must be a positive finite number, received ${String(budgetMs)}.`,
    )
  }
  return budgetMs
}

/**
 * Map a platform-neutral {@link CuaPointerModifier} to its X11/XKB keysym.
 * @param modifier - modifier key name.
 * @returns X11 keysym code.
 */
export function modifierKeysym(modifier: CuaPointerModifier): number {
  switch (modifier) {
    case 'shift':
      return X11_MODIFIER_KEYSYMS.shift
    case 'control':
      return X11_MODIFIER_KEYSYMS.control
    case 'option':
      return X11_MODIFIER_KEYSYMS.option
    case 'command':
      return X11_MODIFIER_KEYSYMS.command
    case 'fn':
      return X11_MODIFIER_KEYSYMS.fn
    default:
      return assertNever(modifier, 'modifierKeysym')
  }
}

/**
 * Determine whether an AT-SPI2 role string represents a secure password/credential field
 * (for example `'password-text'`, `'password text'`, `'ROLE_PASSWORD_TEXT'`, or `'ATSPI_ROLE_PASSWORD_TEXT'`).
 * @param role - raw AT-SPI2 role name or enum string.
 * @returns `true` when the role identifies a password/secure text field.
 */
export function isAtSpiSecureFieldRole(role: string | undefined): boolean {
  if (role === undefined) return false
  const normalized = role.trim().toLowerCase().replace(/[\s_]+/g, '-')
  return SECURE_ATSPI_ROLES.has(normalized)
}

/**
 * Normalize a raw Linux target inspection record so `isSecureField` always reflects
 * AT-SPI2 password roles and `app.displayId` is populated.
 * @param raw - raw inspection returned by an X11 or Wayland backend.
 * @param displayId - target display identifier.
 * @returns normalized {@link HostScreenTargetInspection}.
 */
export function normalizeTargetInspection(
  raw: HostScreenTargetInspection,
  displayId: DisplayInfo['id'],
): HostScreenTargetInspection {
  const secure = raw.isSecureField || isAtSpiSecureFieldRole(raw.role)
  return {
    app: {
      ...raw.app,
      displayId: raw.app.displayId ?? String(displayId),
    },
    ...(raw.windowId === undefined ? {} : { windowId: raw.windowId }),
    ...(raw.windowTitle === undefined ? {} : { windowTitle: raw.windowTitle }),
    ...(raw.role === undefined ? {} : { role: raw.role }),
    ...(raw.subrole === undefined ? {} : { subrole: raw.subrole }),
    ...(raw.title === undefined ? {} : { title: raw.title }),
    ...(raw.value === undefined ? {} : { value: raw.value }),
    ...(raw.identifier === undefined ? {} : { identifier: raw.identifier }),
    ...(raw.bounds === undefined ? {} : { bounds: raw.bounds }),
    isSecureField: secure,
  }
}

/**
 * Throw {@link HostScreenDriverError} with code `'SECURE_FIELD_REFUSED'` if `inspection`
 * indicates a secure password/credential field via `isSecureField` or AT-SPI2 role.
 * @param inspection - inspected target or focused element metadata.
 * @param actionName - input verb being refused (`'typeText'` or `'setValue'`).
 */
export function assertNotSecureField(
  inspection: HostScreenTargetInspection | undefined,
  actionName: 'typeText' | 'setValue',
): void {
  if (inspection === undefined) return
  if (inspection.isSecureField || isAtSpiSecureFieldRole(inspection.role)) {
    const roleDetail = inspection.role ?? 'password-text'
    throw new HostScreenDriverError(
      'SECURE_FIELD_REFUSED',
      `Refused ${actionName} into secure password field (AT-SPI role: ${roleDetail}).`,
    )
  }
}

/**
 * Find the display containing `pointer` in global logical points, falling back to primary
 * or the first attached display when `pointer` is absent or outside all display bounds.
 * @param displays - currently attached displays.
 * @param pointer - optional global pointer coordinates.
 * @returns matched display or `undefined` when no displays are attached.
 */
export function findDisplayUnderPointer(
  displays: readonly DisplayInfo[],
  pointer: { readonly x: number; readonly y: number } | undefined,
): DisplayInfo | undefined {
  if (displays.length === 0) return undefined
  if (pointer !== undefined) {
    const hit = displays.find(display =>
      pointer.x >= display.bounds.x
      && pointer.x < display.bounds.x + display.bounds.width
      && pointer.y >= display.bounds.y
      && pointer.y < display.bounds.y + display.bounds.height,
    )
    if (hit !== undefined) return hit
  }
  return displays.find(display => display.primary) ?? displays[0]
}

/**
 * Resolve one target display from `displays` using an explicit `displayId` or pointer/primary fallback.
 * Throws `DISPLAY_NOT_FOUND` for unknown explicit ids and `DISPLAY_UNAVAILABLE` when `displays` is empty.
 * @param displays - currently attached displays.
 * @param displayId - optional explicit display id.
 * @param pointer - optional global pointer position used when `displayId` is omitted.
 * @returns resolved {@link DisplayInfo}.
 */
export function resolveTargetDisplay(
  displays: readonly DisplayInfo[],
  displayId: DisplayInfo['id'] | undefined,
  pointer?: { readonly x: number; readonly y: number },
): DisplayInfo {
  if (displayId !== undefined) {
    const matched = displays.find(display => display.id === displayId)
    if (matched === undefined) {
      throw new HostScreenDriverError('DISPLAY_NOT_FOUND', `Display "${displayId}" not found.`)
    }
    return matched
  }
  const resolved = findDisplayUnderPointer(displays, pointer)
  if (resolved === undefined) {
    throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'No Linux displays are attached.')
  }
  return resolved
}

/**
 * Execute one display capture wrapped in `hideOverlays()` -> `capture()` -> `restoreOverlays()`
 * with guaranteed `finally` restoration, hide-to-restore duration measurement, and warning when
 * elapsed time exceeds `budgetMs`.
 * @param options - overlay controller, budget, monotonic clock, display id, capture thunk, and optional hooks.
 * @returns captured value, hidden overlay window count, and measured {@link OverlayHideTiming}.
 */
export async function withHiddenOverlays<T>(options: {
  readonly controller: LinuxOverlayVisibilityController | undefined
  readonly displayId: DisplayInfo['id']
  readonly budgetMs: number
  readonly nowMs: () => number
  readonly signal?: AbortSignal | undefined
  readonly onTiming?: ((timing: OverlayHideTiming) => void) | undefined
  readonly log?: ((message: string) => void) | undefined
  readonly capture: () => Promise<T>
}): Promise<{
  readonly value: T
  readonly hiddenWindowCount: number
  readonly timing: OverlayHideTiming | undefined
}> {
  options.signal?.throwIfAborted()
  const { controller } = options
  if (controller === undefined) {
    const value = await options.capture()
    return { value, hiddenWindowCount: 0, timing: undefined }
  }

  const startedAt = options.nowMs()
  let hiddenWindowCount = 0
  let restoreError: unknown
  let hasRestoreError = false
  let timing: OverlayHideTiming | undefined
  let value!: T

  try {
    const hiddenCount = await controller.hideOverlays(options.signal)
    if (typeof hiddenCount === 'number' && Number.isFinite(hiddenCount) && hiddenCount >= 0) {
      hiddenWindowCount = Math.floor(hiddenCount)
    }
    value = await options.capture()
  } finally {
    try {
      await controller.restoreOverlays()
    } catch (error) {
      restoreError = error
      hasRestoreError = true
      options.log?.(
        `[host-screen.linux] restoreOverlays failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const elapsedMs = Math.max(0, options.nowMs() - startedAt)
    timing = {
      displayId: options.displayId,
      elapsedMs,
      budgetMs: options.budgetMs,
      exceededBudget: elapsedMs > options.budgetMs,
    }
    if (timing.exceededBudget) {
      options.log?.(
        `[host-screen.linux] overlay hide-capture-restore took ${elapsedMs.toFixed(2)} ms (exceeded ${options.budgetMs} ms budget)`,
      )
    }
    if (options.onTiming !== undefined) {
      try {
        options.onTiming(timing)
      } catch (callbackError) {
        options.log?.(
          `[host-screen.linux] overlay timing listener failed: ${
            callbackError instanceof Error ? callbackError.message : String(callbackError)
          }`,
        )
      }
    }
  }

  if (hasRestoreError) {
    throw restoreError instanceof Error ? restoreError : new Error(String(restoreError))
  }

  return {
    value,
    hiddenWindowCount,
    timing,
  }
}

/**
 * Encode a captured Linux frame into the requested output format (when it differs from the backend's
 * native encoding), store the full-resolution frame in `frameCache` for zero-recapture zoom crops,
 * and build the {@link DriverCaptureResult}.
 * @param params - display metadata, raw frame, capture options, config, frame cache, excluded count, and timestamp.
 * @returns encoded {@link DriverCaptureResult}.
 */
export async function encodeAndCacheCapturedFrame(params: {
  readonly display: DisplayInfo
  readonly raw: LinuxRawCapturedFrame
  readonly options: DriverCaptureOptions
  readonly config: ResolvedConfig
  readonly frameCache: HostScreenFrameCache
  readonly excludedWindowCount: number
  readonly nowEpochMs: () => number
}): Promise<DriverCaptureResult> {
  const format: HostScreenImageFormat = params.options.format ?? params.config.captureFormat
  const quality = params.options.quality ?? params.config.captureQuality
  const desiredMime = mimeTypeForFormat(format)

  const encoded = params.raw.mimeType === desiredMime
    ? {
      bytes: params.raw.bytes,
      mimeType: params.raw.mimeType,
      width: params.raw.pixelWidth,
      height: params.raw.pixelHeight,
    }
    : await encodeImageBuffer(params.raw.bytes, format, quality)

  params.options.signal?.throwIfAborted()

  const capturedAt = params.raw.capturedAt ?? params.nowEpochMs()
  params.frameCache.put({
    displayId: params.display.id,
    bytes: encoded.bytes,
    mimeType: encoded.mimeType,
    pixelWidth: encoded.width,
    pixelHeight: encoded.height,
    scaleFactor: params.display.scaleFactor,
    bounds: { ...params.display.bounds },
    capturedAt,
  })

  return {
    displayId: params.display.id,
    mimeType: encoded.mimeType,
    bytes: encoded.bytes,
    pixelWidth: encoded.width,
    pixelHeight: encoded.height,
    scaleFactor: params.display.scaleFactor,
    bounds: { ...params.display.bounds },
    excludedWindowCount: params.excludedWindowCount,
    capturedAt,
  }
}

/**
 * Invoke every listener in `listeners` with `payload`, containing individual callback exceptions
 * so one faulty listener never breaks dispatch or starves subsequent listeners.
 * @param listeners - snapshotable set of listener callbacks.
 * @param payload - event value delivered to each listener.
 * @param scope - diagnostic label used when logging listener exceptions.
 * @param log - optional diagnostic log sink.
 */
export function notifyListenersSafely<T>(
  listeners: ReadonlySet<(event: T) => void>,
  payload: T,
  scope: string,
  log?: (message: string) => void,
): void {
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    } catch (error) {
      log?.(`[host-screen.${scope}] listener error: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * Return whether a {@link DriverInputAction} is eligible for Tier-1 AT-SPI2 semantic execution.
 * @param action - display-level input action.
 * @returns `true` when AT-SPI2 semantic execution should be attempted before coordinate tiers.
 */
export function canAttemptAtSpiTier1(action: DriverInputAction): boolean {
  switch (action.kind) {
    case 'click':
      return (action.mouseButton === undefined || action.mouseButton === 'left')
        && (action.modifiers === undefined || action.modifiers.length === 0)
        && (action.clickCount === undefined || action.clickCount === 1)
    case 'setValue':
    case 'typeText':
      return true
    case 'drag':
    case 'scroll':
    case 'hover':
    case 'pressKey':
      return false
    default:
      return assertNever(action, 'canAttemptAtSpiTier1')
  }
}

/**
 * Extract display-local target coordinates carried by `action`, when present.
 * @param action - display-level input action.
 * @returns target `(x, y)` coordinates, or `undefined` for coordinate-less keyboard actions.
 */
export function targetCoordinatesOf(action: DriverInputAction): { readonly x: number; readonly y: number } | undefined {
  switch (action.kind) {
    case 'click':
    case 'scroll':
    case 'hover':
      return { x: action.x, y: action.y }
    case 'drag':
      return { x: action.fromX, y: action.fromY }
    case 'setValue':
      return action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : undefined
    case 'typeText':
    case 'pressKey':
      return undefined
    default:
      return assertNever(action, 'targetCoordinatesOf')
  }
}

const NAMED_X11_KEYSYMS: Readonly<Record<string, number>> = Object.freeze({
  return: 0xff0d,
  enter: 0xff0d,
  escape: 0xff1b,
  esc: 0xff1b,
  tab: 0xff09,
  backspace: 0xff08,
  delete: 0xffff,
  space: 0x0020,
  arrowup: 0xff52,
  up: 0xff52,
  arrowdown: 0xff54,
  down: 0xff54,
  arrowleft: 0xff51,
  left: 0xff51,
  arrowright: 0xff53,
  right: 0xff53,
  home: 0xff50,
  end: 0xff57,
  pageup: 0xff55,
  pagedown: 0xff56,
  insert: 0xff63,
  shift: X11_MODIFIER_KEYSYMS.shift,
  control: X11_MODIFIER_KEYSYMS.control,
  ctrl: X11_MODIFIER_KEYSYMS.control,
  alt: X11_MODIFIER_KEYSYMS.option,
  option: X11_MODIFIER_KEYSYMS.option,
  meta: X11_MODIFIER_KEYSYMS.command,
  super: X11_MODIFIER_KEYSYMS.command,
  command: X11_MODIFIER_KEYSYMS.command,
  fn: X11_MODIFIER_KEYSYMS.fn,
  f1: 0xffbe,
  f2: 0xffbf,
  f3: 0xffc0,
  f4: 0xffc1,
  f5: 0xffc2,
  f6: 0xffc3,
  f7: 0xffc4,
  f8: 0xffc5,
  f9: 0xffc6,
  f10: 0xffc7,
  f11: 0xffc8,
  f12: 0xffc9,
})

/**
 * Convert a single Unicode character or named key (for example `'Escape'`, `'Return'`, `'a'`)
 * to its X11/XKB keysym code for `XTest` or `org.freedesktop.portal.RemoteDesktop.NotifyKeyboardKeysym`.
 * @param key - named key or single Unicode character.
 * @returns X11/XKB keysym integer.
 */
export function keyNameToX11Keysym(key: string): number {
  const named = NAMED_X11_KEYSYMS[key.trim().toLowerCase()]
  if (named !== undefined) return named
  if (key === '\n' || key === '\r') return 0xff0d
  if (key === '\t') return 0xff09
  if (key === '\b') return 0xff08
  const codePoint = key.codePointAt(0)
  if (codePoint !== undefined && String.fromCodePoint(codePoint) === key) {
    if (codePoint >= 0x20 && codePoint <= 0x7e) return codePoint
    return 0x01000000 | codePoint
  }
  throw new HostScreenDriverError('INVALID_ARGUMENT', `Unsupported X11/XKB key identifier "${key}".`)
}
