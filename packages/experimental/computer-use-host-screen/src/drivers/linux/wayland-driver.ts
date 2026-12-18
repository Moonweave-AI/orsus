/**
 * Degraded Linux Wayland {@link HostScreenDriver} backed by XDG Desktop Portals
 * (`org.freedesktop.portal.ScreenCast` + PipeWire, `org.freedesktop.portal.RemoteDesktop`,
 * `org.freedesktop.portal.GlobalShortcuts`) and AT-SPI2:
 * - Persists ScreenCast and RemoteDesktop portal restore tokens via {@link RestoreTokenStore}
 * - Wraps PipeWire single-frame capture in overlay hide-capture-restore (`try/finally`) + `HostScreenFrameCache`
 * - Supports Tier-1 AT-SPI2 (with `password-text` / `ROLE_PASSWORD_TEXT` refusal)
 *   and Tier-3 RemoteDesktop portal (`supportedTiers: [1, 3]`)
 * - Advertises `supportsPersonInputMonitor: false`, no-op `subscribePersonInput`, and explicit {@link LinuxDegradedNotice}
 * - Verifies required portals in `checkPermissions()`, failing cleanly with `DISPLAY_UNAVAILABLE` when absent
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/wayland-driver
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CuaPointerModifier } from '@moonweaveai/orsus-cua'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import type { DisplayId, DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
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
import { describeLinuxSessionNotice, type LinuxDegradedNotice } from './session-type.ts'
import {
  assertNotSecureField,
  canAttemptAtSpiTier1,
  encodeAndCacheCapturedFrame,
  findDisplayUnderPointer,
  keyNameToX11Keysym,
  modifierKeysym,
  normalizeTargetInspection,
  notifyListenersSafely,
  resolveOverlayHideBudgetMs,
  resolveTargetDisplay,
  targetCoordinatesOf,
  withHiddenOverlays,
  X11_MODIFIER_KEYSYMS,
  type LinuxOverlayVisibilityController,
  type LinuxRawCapturedFrame,
  type OverlayHideTiming,
} from './shared.ts'

/** Static capabilities advertised by the degraded Linux Wayland host-screen driver. */
export const WAYLAND_HOST_SCREEN_CAPABILITIES: HostScreenCapabilities = Object.freeze({
  platform: 'linux',
  fullDisplay: true,
  supportsCaptureExclusion: false,
  supportsSyntheticEventTagging: false,
  supportsPersonInputMonitor: false,
  supportsSecureFieldDetection: true,
  supportsNativeCrop: true,
  supportedTiers: [1, 3] as const,
})

/** XDG Desktop Portal session kinds that persist consent via restore tokens. */
export type WaylandPortalKind = 'screencast' | 'remotedesktop'

/** Persistent store for XDG Desktop Portal ScreenCast and RemoteDesktop restore tokens. */
export interface RestoreTokenStore {
  /**
   * Read the previously persisted portal restore token for `portal`.
   * @param portal - portal key (`'screencast'` or `'remotedesktop'`).
   * @param signal - optional cancellation signal.
   * @returns non-empty restore token string, or `undefined` when none is saved.
   */
  load(portal: WaylandPortalKind, signal?: AbortSignal): Promise<string | undefined> | string | undefined
  /**
   * Persist an updated restore token returned by XDG Desktop Portal `Start`.
   * @param portal - portal key (`'screencast'` or `'remotedesktop'`).
   * @param token - opaque restore token granted by the portal.
   * @param signal - optional cancellation signal.
   */
  save(portal: WaylandPortalKind, token: string, signal?: AbortSignal): Promise<void> | void
  /**
   * Optional hook deleting a stored restore token when portal consent is revoked.
   * @param portal - portal key to clear.
   * @param signal - optional cancellation signal.
   */
  clear?(portal: WaylandPortalKind, signal?: AbortSignal): Promise<void> | void
}

/** In-memory {@link RestoreTokenStore} suitable for deterministic tests and ephemeral runs. */
export class InMemoryRestoreTokenStore implements RestoreTokenStore {
  private readonly tokens = new Map<WaylandPortalKind, string>()

  /**
   * @param initial - optional seed tokens keyed by portal kind.
   */
  constructor(initial?: Readonly<Partial<Record<WaylandPortalKind, string>>>) {
    if (initial?.screencast !== undefined && initial.screencast.length > 0) {
      this.tokens.set('screencast', initial.screencast)
    }
    if (initial?.remotedesktop !== undefined && initial.remotedesktop.length > 0) {
      this.tokens.set('remotedesktop', initial.remotedesktop)
    }
  }

  load(portal: WaylandPortalKind, signal?: AbortSignal): string | undefined {
    signal?.throwIfAborted()
    return this.tokens.get(portal)
  }

  save(portal: WaylandPortalKind, token: string, signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (token.trim().length > 0) {
      this.tokens.set(portal, token)
    }
  }

  clear(portal: WaylandPortalKind, signal?: AbortSignal): void {
    signal?.throwIfAborted()
    this.tokens.delete(portal)
  }
}

const TokenFileSchema = z.object({
  screencast: z.string().min(1).optional(),
  remotedesktop: z.string().min(1).optional(),
})

/** Options configuring {@link FileRestoreTokenStore}. */
export interface FileRestoreTokenStoreOptions {
  /** Absolute path to the owner-only JSON token file (defaults to `$XDG_STATE_HOME/orsus/wayland-portal-tokens.json`). */
  readonly filePath?: string | undefined
  /** Environment mapping inspected when computing the default XDG state directory. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

function defaultRestoreTokenFilePath(env: Readonly<Record<string, string | undefined>>): string {
  const xdgState = env.XDG_STATE_HOME?.trim()
  if (xdgState !== undefined && xdgState.length > 0) {
    return join(xdgState, 'orsus', 'wayland-portal-tokens.json')
  }
  const home = env.HOME?.trim() || homedir()
  return join(home, '.local', 'state', 'orsus', 'wayland-portal-tokens.json')
}

/**
 * Disk-backed {@link RestoreTokenStore} writing portal restore tokens atomically into a private
 * (`0o700`) directory with owner-only (`0o600`) file permissions so portal consent persists across sessions.
 */
export class FileRestoreTokenStore implements RestoreTokenStore {
  /** Absolute path of the JSON file holding persisted portal restore tokens. */
  readonly filePath: string

  /**
   * @param options - explicit file path or environment override for XDG state directory resolution.
   */
  constructor(options: FileRestoreTokenStoreOptions = {}) {
    this.filePath = options.filePath ?? defaultRestoreTokenFilePath(options.env ?? process.env)
  }

  async load(portal: WaylandPortalKind, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted()
    const record = await this.readTokenRecord(signal)
    return record[portal]
  }

  async save(portal: WaylandPortalKind, token: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (token.trim().length === 0) return
    const record = await this.readTokenRecord(signal)
    const next = { ...record, [portal]: token }
    await this.writeTokenRecord(next, signal)
  }

  async clear(portal: WaylandPortalKind, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const record = await this.readTokenRecord(signal)
    const next: { screencast?: string; remotedesktop?: string } = {}
    if (portal !== 'screencast' && record.screencast !== undefined) {
      next.screencast = record.screencast
    }
    if (portal !== 'remotedesktop' && record.remotedesktop !== undefined) {
      next.remotedesktop = record.remotedesktop
    }
    await this.writeTokenRecord(next, signal)
  }

  private async readTokenRecord(
    signal?: AbortSignal,
  ): Promise<{ readonly screencast?: string | undefined; readonly remotedesktop?: string | undefined }> {
    signal?.throwIfAborted()
    try {
      const raw = await readFile(this.filePath, { encoding: 'utf8', signal })
      const parsedJson: unknown = JSON.parse(raw)
      const parsed = TokenFileSchema.safeParse(parsedJson)
      return parsed.success ? parsed.data : {}
    } catch (error) {
      if (isNodeErrno(error, 'ENOENT')) {
        return {}
      }
      throw error
    }
  }

  private async writeTokenRecord(
    record: { readonly screencast?: string | undefined; readonly remotedesktop?: string | undefined },
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tempPath = join(dir, `.wayland-portal-tokens.${randomBytes(8).toString('hex')}.tmp`)
    const payload = `${JSON.stringify(record, null, 2)}\n`
    try {
      await writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx', signal })
      await rename(tempPath, this.filePath)
    } catch (error) {
      try {
        await unlink(tempPath)
      } catch (_cleanupError) {
        // Temp file may not exist when writeFile failed before creation.
      }
      throw error
    }
  }
}

function isNodeErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

/** Availability report for XDG Desktop Portals and AT-SPI2 in the active Wayland session. */
export interface WaylandPortalAvailability {
  /** Whether `org.freedesktop.portal.ScreenCast` is reachable on the session D-Bus. */
  readonly screenCast: boolean
  /** Whether `org.freedesktop.portal.RemoteDesktop` is reachable on the session D-Bus. */
  readonly remoteDesktop: boolean
  /** Whether `org.freedesktop.portal.GlobalShortcuts` is reachable on the session D-Bus. */
  readonly globalShortcuts: boolean
  /** Whether AT-SPI2 accessibility bus is reachable. */
  readonly accessibility: boolean
  /** Console session lock state (`true` locked, `false` unlocked, `null` unverifiable). */
  readonly sessionLocked: boolean | null
}

/** PipeWire stream descriptor mapped to one logical Wayland display. */
export interface WaylandStreamInfo {
  /** PipeWire stream `node_id` returned by `org.freedesktop.portal.ScreenCast`. */
  readonly nodeId: number
  /** Logical display metadata associated with this stream. */
  readonly display: DisplayInfo
}

/** Open XDG Desktop Portal session returned by ScreenCast or RemoteDesktop `Start`. */
export interface WaylandPortalSession {
  /** Aborted when the compositor revokes access or the owning D-Bus client exits. */
  readonly closed?: AbortSignal | undefined
  /** Portal D-Bus session object path / handle. */
  readonly sessionHandle: string
  /** Updated opaque restore token returned by the portal for future session reuse. */
  readonly restoreToken?: string | undefined
  /** PipeWire streams granted for this session (ScreenCast / combined sessions). */
  readonly streams?: readonly WaylandStreamInfo[] | undefined
}

/** Extended target inspection returned by {@link WaylandPortalBackend} over AT-SPI2. */
export interface WaylandTargetInfo extends HostScreenTargetInspection {
  /** Optional AT-SPI2 accessible element identifier used by Tier-1 semantic actions. */
  readonly atspiElementId?: string | undefined
}

/**
 * Injectable Wayland XDG Desktop Portal + PipeWire + AT-SPI2 backend seam
 * enabling both live Linux Wayland execution and deterministic cross-platform tests.
 */
export interface WaylandPortalBackend {
  /**
   * Probe availability of XDG Desktop Portals (`ScreenCast`, `RemoteDesktop`, `GlobalShortcuts`)
   * and AT-SPI2 on the session bus without opening user consent prompts.
   * @param signal - optional cancellation signal.
   * @returns portal availability flags and session lock state.
   */
  checkPortals(signal?: AbortSignal): Promise<WaylandPortalAvailability>
  /**
   * Open and start an `org.freedesktop.portal.ScreenCast` session, supplying any persisted `restoreToken`.
   * @param request - optional persisted restore token from {@link RestoreTokenStore}.
   * @param signal - optional cancellation signal.
   * @returns opened portal session handle, rotated restore token (when granted), and PipeWire streams.
   */
  openScreenCastSession(
    request: { readonly restoreToken?: string | undefined },
    signal?: AbortSignal,
  ): Promise<WaylandPortalSession>
  /**
   * Close a previously opened ScreenCast portal session.
   * @param sessionHandle - portal session handle returned by {@link openScreenCastSession}.
   * @param signal - optional cancellation signal.
   */
  closeScreenCastSession(sessionHandle: string, signal?: AbortSignal): Promise<void>
  /**
   * Open and start an `org.freedesktop.portal.RemoteDesktop` session, supplying any persisted `restoreToken`.
   * @param request - optional persisted restore token from {@link RestoreTokenStore}.
   * @param signal - optional cancellation signal.
   * @returns opened portal session handle and rotated restore token (when granted).
   */
  openRemoteDesktopSession(
    request: { readonly restoreToken?: string | undefined },
    signal?: AbortSignal,
  ): Promise<WaylandPortalSession>
  /**
   * Close a previously opened RemoteDesktop portal session.
   * @param sessionHandle - portal session handle returned by {@link openRemoteDesktopSession}.
   * @param signal - optional cancellation signal.
   */
  closeRemoteDesktopSession(sessionHandle: string, signal?: AbortSignal): Promise<void>
  /**
   * Enumerate available Wayland outputs / monitors.
   * @param signal - optional cancellation signal.
   * @returns attached display list.
   */
  listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>
  /**
   * Grab a single full-resolution frame from the active ScreenCast PipeWire stream for `display`.
   * @param sessionHandle - active ScreenCast portal session handle.
   * @param display - target display metadata.
   * @param streamNodeId - PipeWire stream `node_id` mapped to `display`, when known.
   * @param signal - optional cancellation signal.
   * @returns encoded full-resolution captured frame.
   */
  grabPipeWireFrame(
    sessionHandle: string,
    display: DisplayInfo,
    streamNodeId: number | undefined,
    signal?: AbortSignal,
  ): Promise<LinuxRawCapturedFrame>
  /**
   * Inspect target application and AT-SPI2 metadata (including `password-text` role) at display-local `(x, y)`.
   * @param x - display-local horizontal coordinate in logical points.
   * @param y - display-local vertical coordinate in logical points.
   * @param display - target display metadata.
   * @param signal - optional cancellation signal.
   * @returns inspected target metadata.
   */
  inspectTargetAt(x: number, y: number, display: DisplayInfo, signal?: AbortSignal): Promise<WaylandTargetInfo>
  /**
   * Inspect the currently focused AT-SPI2 element prior to keyboard dispatch.
   * @param signal - optional cancellation signal.
   * @returns focused target metadata, or `undefined` when unavailable.
   */
  inspectFocusedTarget(signal?: AbortSignal): Promise<WaylandTargetInfo | undefined>
  /**
   * Attempt Tier-1 AT-SPI2 semantic execution (`doAction` / `EditableText.setTextContents`) without moving the pointer.
   * @param target - inspected AT-SPI2 target metadata, if resolved.
   * @param action - input operation to execute.
   * @param display - target display metadata.
   * @param signal - optional cancellation signal.
   * @returns `true` when AT-SPI2 handled the action; `false` to fall through to Tier-3 RemoteDesktop portal.
   */
  tryAtSpiAction(
    target: WaylandTargetInfo | undefined,
    action: DriverInputAction,
    display: DisplayInfo,
    signal?: AbortSignal,
  ): Promise<boolean>
  /**
   * Move the pointer via `org.freedesktop.portal.RemoteDesktop.NotifyPointerMotionAbsolute`.
   * @param sessionHandle - active RemoteDesktop portal session handle.
   * @param streamNodeId - PipeWire stream `node_id` associated with the display, when known.
   * @param x - display-local horizontal coordinate.
   * @param y - display-local vertical coordinate.
   * @param signal - optional cancellation signal.
   */
  notifyPointerMotionAbsolute(
    sessionHandle: string,
    streamNodeId: number | undefined,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Press or release a pointer button via `org.freedesktop.portal.RemoteDesktop.NotifyPointerButton`.
   * @param sessionHandle - active RemoteDesktop portal session handle.
   * @param button - mouse button (`'left' | 'right' | 'middle'`).
   * @param pressed - `true` on press, `false` on release.
   * @param signal - optional cancellation signal.
   */
  notifyPointerButton(
    sessionHandle: string,
    button: CuaMouseButton,
    pressed: boolean,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Emit discrete scroll axis steps via `org.freedesktop.portal.RemoteDesktop.NotifyPointerAxisDiscrete`.
   * @param sessionHandle - active RemoteDesktop portal session handle.
   * @param deltaLinesX - horizontal scroll steps.
   * @param deltaLinesY - vertical scroll steps.
   * @param signal - optional cancellation signal.
   */
  notifyPointerAxis(
    sessionHandle: string,
    deltaLinesX: number,
    deltaLinesY: number,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Press or release a key by XKB keysym via `org.freedesktop.portal.RemoteDesktop.NotifyKeyboardKeysym`.
   * @param sessionHandle - active RemoteDesktop portal session handle.
   * @param keysym - numeric XKB/X11 keysym.
   * @param pressed - `true` on key down, `false` on key up.
   * @param signal - optional cancellation signal.
   */
  notifyKeyboardKeysym(
    sessionHandle: string,
    keysym: number,
    pressed: boolean,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Optional subscription to Wayland display topology changes reported by compositor/portal streams.
   * @param handler - callback receiving the updated display list.
   * @returns idempotent unsubscribe function.
   */
  subscribeDisplayChanges?(handler: (displays: readonly DisplayInfo[]) => void): () => void
  /**
   * Close all D-Bus/PipeWire/AT-SPI2 backend resources and await child quiescence.
   * @returns completion after cleanup settles.
   */
  dispose(): Promise<void>
}

/** Explicit dependencies and tuning overrides for {@link LinuxWaylandHostScreenDriver}. */
export interface LinuxWaylandDriverOptions {
  /** Wayland XDG Desktop Portal + PipeWire + AT-SPI2 backend. */
  readonly backend: WaylandPortalBackend
  /** Persistent restore-token store avoiding repeated portal consent dialogs across sessions. */
  readonly restoreTokenStore?: RestoreTokenStore | undefined
  /** Desktop-shell hook hiding and restoring Orsus overlays around each PipeWire capture frame. */
  readonly overlayVisibilityController?: LinuxOverlayVisibilityController | undefined
  /** Hide-to-restore duration warning threshold in milliseconds (default `20` ms). */
  readonly overlayHideBudgetMs?: number | undefined
  /** Optional monotonic millisecond clock used for overlay hide-duration measurement (defaults to `performance.now`). */
  readonly monotonicNowMs?: (() => number) | undefined
  /** Optional epoch millisecond clock used for frame and display-change timestamps (defaults to `Date.now`). */
  readonly epochNowMs?: (() => number) | undefined
  /** Optional callback receiving hide-to-restore timing diagnostics after every capture with an overlay controller. */
  readonly onOverlayHideTiming?: ((timing: OverlayHideTiming) => void) | undefined
  /** Optional diagnostic log sink (never receives captured frame bytes). */
  readonly log?: ((message: string) => void) | undefined
}

/**
 * Degraded Linux Wayland {@link HostScreenDriver} using XDG Desktop Portals (`ScreenCast` + PipeWire,
 * `RemoteDesktop`) with restore-token persistence and AT-SPI2 semantic/secure-field support.
 */
export class LinuxWaylandHostScreenDriver implements HostScreenDriver {
  readonly platform = 'linux' as const
  /** Detected Linux display protocol served by this driver (`'wayland'`). */
  readonly sessionType = 'wayland' as const
  readonly capabilities = WAYLAND_HOST_SCREEN_CAPABILITIES
  /** Structured degradation notice documenting Wayland portal and monitor limitations. */
  readonly degradedNotice: LinuxDegradedNotice = describeLinuxSessionNotice('wayland')

  private readonly config: ResolvedConfig
  private readonly backend: WaylandPortalBackend
  private readonly restoreTokenStore: RestoreTokenStore
  private readonly overlayController: LinuxOverlayVisibilityController | undefined
  private readonly overlayHideBudgetMs: number
  private readonly monotonicNowMs: () => number
  private readonly epochNowMs: () => number
  private readonly onOverlayHideTiming: ((timing: OverlayHideTiming) => void) | undefined
  private readonly log: ((message: string) => void) | undefined
  private readonly frameCache: HostScreenFrameCache
  private readonly lifetime = new AbortController()
  private readonly displayChangeListeners = new Set<DisplayChangeHandler>()
  private readonly heldButtons = new Set<CuaMouseButton>()
  private readonly heldModifiers = new Set<number>()
  private screenCastSession: WaylandPortalSession | undefined
  private screenCastOpening: Promise<WaylandPortalSession> | undefined
  private remoteDesktopSession: WaylandPortalSession | undefined
  private remoteDesktopOpening: Promise<WaylandPortalSession> | undefined
  private unsubDisplayChanges: (() => void) | undefined
  private reconfigurationCount = 0
  private _lastOverlayHideTiming: OverlayHideTiming | undefined
  private disposed = false

  /**
   * @param config - validated host-screen plugin configuration.
   * @param options - injected Wayland portal backend, restore-token store, overlay controller, and clock hooks.
   */
  constructor(config: ResolvedConfig, options: LinuxWaylandDriverOptions) {
    this.config = config
    this.backend = options.backend
    this.restoreTokenStore = options.restoreTokenStore ?? new FileRestoreTokenStore()
    this.overlayController = options.overlayVisibilityController
    this.overlayHideBudgetMs = resolveOverlayHideBudgetMs(options.overlayHideBudgetMs)
    this.monotonicNowMs = options.monotonicNowMs ?? (() => performance.now())
    this.epochNowMs = options.epochNowMs ?? (() => Date.now())
    this.onOverlayHideTiming = options.onOverlayHideTiming
    this.log = options.log
    this.frameCache = new HostScreenFrameCache(
      config.maxCachedFrames,
      config.captureFormat,
      config.captureQuality,
    )
  }

  /** Hide-to-restore duration measurement recorded for the most recent Wayland capture, if any. */
  get lastOverlayHideTiming(): OverlayHideTiming | undefined {
    return this._lastOverlayHideTiming
  }

  /** Active ScreenCast portal session handle, if opened. */
  get screenCastSessionHandle(): string | undefined {
    return this.screenCastSession?.sessionHandle
  }

  /** Active RemoteDesktop portal session handle, if opened. */
  get remoteDesktopSessionHandle(): string | undefined {
    return this.remoteDesktopSession?.sessionHandle
  }

  async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
    const combined = this.requireActiveSignal(signal)
    this.checkGrant(this.screenCastSession)
    if (this.screenCastSession?.streams !== undefined && this.screenCastSession.streams.length > 0) {
      return this.screenCastSession.streams.map(stream => stream.display)
    }
    return [...(await this.backend.listDisplays(combined))]
  }

  async displayUnderPointer(signal?: AbortSignal): Promise<DisplayInfo | undefined> {
    const combined = this.requireActiveSignal(signal)
    const displays = await this.listDisplays(combined)
    // Wayland does not expose global pointer position to clients; fall back deterministically to primary.
    return findDisplayUnderPointer(displays, undefined)
  }

  async captureDisplay(options: DriverCaptureOptions = {}): Promise<DriverCaptureResult> {
    const combined = this.requireActiveSignal(options.signal)
    const session = await this.ensureScreenCastSession(combined)
    combined.throwIfAborted()

    const displays = session.streams !== undefined && session.streams.length > 0
      ? session.streams.map(stream => stream.display)
      : await this.backend.listDisplays(combined)
    combined.throwIfAborted()

    const display = resolveTargetDisplay(displays, options.displayId)
    const streamNodeId = session.streams?.find(stream => stream.display.id === display.id)?.nodeId

    const captured = await withHiddenOverlays({
      controller: this.overlayController,
      displayId: display.id,
      budgetMs: this.overlayHideBudgetMs,
      nowMs: this.monotonicNowMs,
      signal: combined,
      onTiming: this.onOverlayHideTiming,
      log: this.log,
      capture: () => this.backend.grabPipeWireFrame(session.sessionHandle, display, streamNodeId, combined),
    })
    this._lastOverlayHideTiming = captured.timing

    this.checkGrant(session)
    const scale = captured.value.pixelWidth / display.bounds.width
    return await encodeAndCacheCapturedFrame({
      display: scale >= 1 ? { ...display, scaleFactor: scale } : display,
      raw: captured.value,
      options: { ...options, signal: combined },
      config: this.config,
      frameCache: this.frameCache,
      excludedWindowCount: captured.hiddenWindowCount,
      nowEpochMs: this.epochNowMs,
    })
  }

  async cropLastFrame(
    displayId: DisplayId | undefined,
    rect: CropRect,
    options: CropFrameOptions = {},
  ): Promise<EncodedCrop> {
    const combined = this.requireActiveSignal(options.signal)
    this.checkGrant(this.screenCastSession)
    const key = displayId === undefined ? '' : String(displayId)
    return await this.frameCache.crop(key, rect, { ...options, signal: combined })
  }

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
    return normalizeTargetInspection(raw, display.id)
  }

  async inspectFocusedTarget(
    displayId?: DisplayId,
    signal?: AbortSignal,
  ): Promise<HostScreenTargetInspection | undefined> {
    const combined = this.requireActiveSignal(signal)
    const display = await this.resolveDisplayAsync(displayId, combined)
    const raw = await this.backend.inspectFocusedTarget(combined)
    combined.throwIfAborted()
    return raw === undefined ? undefined : normalizeTargetInspection(raw, display.id)
  }

  async dispatchInput(
    displayId: DisplayId | undefined,
    action: DriverInputAction,
    signal?: AbortSignal,
  ): Promise<DriverInputReceipt> {
    const combined = this.requireActiveSignal(signal)
    const display = await this.resolveDisplayAsync(displayId, combined)

    // A consent dialog can change the focused application. Inspect only after it closes.
    const session = await this.ensureRemoteDesktopSession(combined)
    combined.throwIfAborted()
    const streamNodeId = session.streams?.find(stream => stream.display.id === display.id)?.nodeId
    if (session.streams !== undefined && streamNodeId === undefined) {
      throw new HostScreenDriverError('DISPLAY_NOT_FOUND', 'The selected display was not shared for remote control.')
    }
    const point = canAttemptAtSpiTier1(action) ? targetCoordinatesOf(action) : undefined
    let target: WaylandTargetInfo | undefined
    if (point !== undefined) {
      target = await this.backend.inspectTargetAt(point.x, point.y, display, combined)
      combined.throwIfAborted()
    }

    let focused: WaylandTargetInfo | undefined
    if (action.kind === 'typeText' || action.kind === 'setValue') {
      if (target !== undefined) {
        assertNotSecureField(normalizeTargetInspection(target, display.id), action.kind)
      }
      focused = await this.backend.inspectFocusedTarget(combined)
      combined.throwIfAborted()
      if (focused === undefined) {
        throw new HostScreenDriverError('SECURE_FIELD_REFUSED', 'Wayland cannot verify the focused text field.')
      }
      assertNotSecureField(normalizeTargetInspection(focused, display.id), action.kind)
    }

    this.checkGrant(session)
    const effectiveTarget = target ?? focused
    const preferredTier = action.preferredTier

    // Tier 1: AT-SPI2 semantic action without moving the pointer.
    if ((preferredTier === undefined || preferredTier === 1) && canAttemptAtSpiTier1(action)) {
      const handledByAtSpi = await this.backend.tryAtSpiAction(effectiveTarget, action, display, combined)
      combined.throwIfAborted()
      if (handledByAtSpi) {
        return { dispatched: true, verified: false, tier: 1 }
      }
    }

    // Tier 2 (XSendEvent) is unavailable on Wayland; route directly to Tier-3 RemoteDesktop portal.
    this.checkGrant(session)
    await this.dispatchRemoteDesktop(session.sessionHandle, streamNodeId, display, action, combined)
    return { dispatched: true, verified: false, tier: 3 }
  }

  async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    const combined = this.requireActiveSignal(signal)
    return await this.releaseTrackedInputs(combined)
  }

  subscribePersonInput(_handler: PersonInputHandler): () => void {
    // Wayland intentionally prohibits clients from monitoring global pointer/keyboard events;
    // pause comes from the bar, Esc, and keys only.
    return () => {}
  }

  subscribeDisplayChanges(handler: DisplayChangeHandler): () => void {
    if (this.disposed) {
      return () => {}
    }
    this.displayChangeListeners.add(handler)
    if (this.unsubDisplayChanges === undefined && this.backend.subscribeDisplayChanges !== undefined) {
      this.unsubDisplayChanges = this.backend.subscribeDisplayChanges((displays) => {
        this.handleDisplayChange(displays)
      })
    }
    let removed = false
    return () => {
      if (removed) return
      removed = true
      this.displayChangeListeners.delete(handler)
      if (this.displayChangeListeners.size === 0 && this.unsubDisplayChanges !== undefined) {
        const unsub = this.unsubDisplayChanges
        this.unsubDisplayChanges = undefined
        unsub()
      }
    }
  }

  async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
    const combined = this.requireActiveSignal(signal)
    const portals = await this.backend.checkPortals(combined)
    combined.throwIfAborted()

    const missing: string[] = []
    if (!portals.screenCast) missing.push('org.freedesktop.portal.ScreenCast')
    if (!portals.remoteDesktop) missing.push('org.freedesktop.portal.RemoteDesktop')
    if (missing.length > 0) {
      throw new HostScreenDriverError(
        'DISPLAY_UNAVAILABLE',
        `Required Wayland XDG Desktop Portals are unavailable: ${missing.join(', ')}.`,
      )
    }

    return {
      screenRecording: portals.screenCast,
      accessibility: portals.accessibility,
      listenEvent: false,
      sessionLocked: portals.sessionLocked,
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort()

    if (this.unsubDisplayChanges !== undefined) {
      const unsub = this.unsubDisplayChanges
      this.unsubDisplayChanges = undefined
      unsub()
    }
    this.displayChangeListeners.clear()
    this.frameCache.clear()
    await Promise.allSettled([this.screenCastOpening, this.remoteDesktopOpening])

    const cleanupSignal = AbortSignal.timeout(this.config.graceMs)
    if (this.heldButtons.size > 0 || this.heldModifiers.size > 0) {
      try {
        await this.releaseTrackedInputs(cleanupSignal)
      } catch (error) {
        this.log?.(
          `[host-screen.linux.wayland] releaseHeldInputs during dispose failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    const screenCast = this.screenCastSession
    const remoteDesktop = this.remoteDesktopSession
    this.screenCastSession = undefined
    this.remoteDesktopSession = undefined

    const closeOps: Promise<void>[] = []
    if (screenCast !== undefined) {
      closeOps.push(
        this.backend.closeScreenCastSession(screenCast.sessionHandle, cleanupSignal).catch((error: unknown) => {
          this.log?.(
            `[host-screen.linux.wayland] closeScreenCastSession failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }),
      )
    }
    if (remoteDesktop !== undefined) {
      closeOps.push(
        this.backend.closeRemoteDesktopSession(remoteDesktop.sessionHandle, cleanupSignal).catch((error: unknown) => {
          this.log?.(
            `[host-screen.linux.wayland] closeRemoteDesktopSession failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }),
      )
    }
    await Promise.allSettled(closeOps)
    await this.backend.dispose()
  }

  private requireActiveSignal(signal?: AbortSignal): AbortSignal {
    if (this.disposed) {
      throw new HostScreenDriverError('HELPER_CRASHED', 'Linux Wayland host-screen driver has been disposed.')
    }
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    combined.throwIfAborted()
    return combined
  }

  private async resolveDisplayAsync(displayId: DisplayId | undefined, signal: AbortSignal): Promise<DisplayInfo> {
    const displays = await this.listDisplays(signal)
    signal.throwIfAborted()
    return resolveTargetDisplay(displays, displayId)
  }

  private async ensureScreenCastSession(signal: AbortSignal): Promise<WaylandPortalSession> {
    this.checkGrant(this.screenCastSession)
    if (this.screenCastSession !== undefined) {
      return this.screenCastSession
    }
    if (this.screenCastOpening !== undefined) {
      return await this.screenCastOpening
    }
    const opening = (async (): Promise<WaylandPortalSession> => {
      const portals = await this.backend.checkPortals(signal)
      signal.throwIfAborted()
      if (!portals.screenCast) {
        throw new HostScreenDriverError(
          'DISPLAY_UNAVAILABLE',
          'Required Wayland portal org.freedesktop.portal.ScreenCast is unavailable.',
        )
      }
      const existingToken = await this.restoreTokenStore.load('screencast', signal)
      signal.throwIfAborted()
      const session = await this.backend.openScreenCastSession(
        existingToken === undefined ? {} : { restoreToken: existingToken },
        signal,
      )
      try {
        signal.throwIfAborted()
        this.checkGrant(session)
        if (session.restoreToken !== undefined && session.restoreToken.trim().length > 0) {
          await this.restoreTokenStore.save('screencast', session.restoreToken, signal)
          signal.throwIfAborted()
          this.checkGrant(session)
        }
      } catch (error) {
        await this.backend.closeScreenCastSession(session.sessionHandle, AbortSignal.timeout(this.config.graceMs))
        throw error
      }
      this.screenCastSession = session
      session.closed?.addEventListener('abort', () => {
        if (this.screenCastSession === session) this.handleDisplayChange([])
      }, { once: true })
      return session
    })().finally(() => {
      if (this.screenCastOpening === opening) {
        this.screenCastOpening = undefined
      }
    })
    this.screenCastOpening = opening
    return await opening
  }

  private async ensureRemoteDesktopSession(signal: AbortSignal): Promise<WaylandPortalSession> {
    this.checkGrant(this.remoteDesktopSession)
    if (this.remoteDesktopSession !== undefined) {
      return this.remoteDesktopSession
    }
    if (this.remoteDesktopOpening !== undefined) {
      return await this.remoteDesktopOpening
    }
    const opening = (async (): Promise<WaylandPortalSession> => {
      const portals = await this.backend.checkPortals(signal)
      signal.throwIfAborted()
      if (!portals.remoteDesktop || !portals.screenCast) {
        throw new HostScreenDriverError(
          'DISPLAY_UNAVAILABLE',
          'Wayland control requires both RemoteDesktop and ScreenCast portals.',
        )
      }
      const existingToken = await this.restoreTokenStore.load('remotedesktop', signal)
      signal.throwIfAborted()
      const session = await this.backend.openRemoteDesktopSession(
        existingToken === undefined ? {} : { restoreToken: existingToken },
        signal,
      )
      try {
        signal.throwIfAborted()
        this.checkGrant(session)
        if (session.restoreToken !== undefined && session.restoreToken.trim().length > 0) {
          await this.restoreTokenStore.save('remotedesktop', session.restoreToken, signal)
          signal.throwIfAborted()
          this.checkGrant(session)
        }
      } catch (error) {
        await this.backend.closeRemoteDesktopSession(session.sessionHandle, AbortSignal.timeout(this.config.graceMs))
        throw error
      }
      this.remoteDesktopSession = session
      return session
    })().finally(() => {
      if (this.remoteDesktopOpening === opening) {
        this.remoteDesktopOpening = undefined
      }
    })
    this.remoteDesktopOpening = opening
    return await opening
  }

  private checkGrant(session: WaylandPortalSession | undefined): void {
    if (!session?.closed?.aborted) return
    if (session === this.screenCastSession) {
      this.screenCastSession = undefined
      this.frameCache.clear()
    }
    if (session === this.remoteDesktopSession) {
      this.remoteDesktopSession = undefined
      this.heldButtons.clear()
      this.heldModifiers.clear()
    }
    throw new HostScreenDriverError('PERMISSION_DENIED', 'Wayland sharing ended. Share the display again to continue.')
  }

  private handleDisplayChange(displays: readonly DisplayInfo[]): void {
    if (this.disposed) return
    this.frameCache.clear()
    this.reconfigurationCount += 1
    const event: DisplayChangeEvent = {
      count: this.reconfigurationCount,
      displays: [...displays],
      changedAt: this.epochNowMs(),
    }
    notifyListenersSafely(this.displayChangeListeners, event, 'linux.wayland.display', this.log)
  }

  private async pressModifiers(
    sessionHandle: string,
    modifiers: readonly CuaPointerModifier[] | undefined,
    signal: AbortSignal,
  ): Promise<number[]> {
    if (modifiers === undefined || modifiers.length === 0) return []
    const pressed: number[] = []
    for (const mod of modifiers) {
      signal.throwIfAborted()
      const keysym = modifierKeysym(mod)
      await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, true, signal)
      this.heldModifiers.add(keysym)
      pressed.push(keysym)
    }
    return pressed
  }

  private async releaseModifiers(
    sessionHandle: string,
    keysyms: readonly number[],
    signal: AbortSignal,
  ): Promise<void> {
    for (let i = keysyms.length - 1; i >= 0; i -= 1) {
      const keysym = keysyms[i]
      if (keysym === undefined) continue
      signal.throwIfAborted()
      await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, false, signal)
      this.heldModifiers.delete(keysym)
    }
  }

  private async typeUnicodeString(
    sessionHandle: string,
    text: string,
    signal: AbortSignal,
  ): Promise<void> {
    for (const ch of text) {
      signal.throwIfAborted()
      const keysym = keyNameToX11Keysym(ch)
      await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, true, signal)
      await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, false, signal)
    }
  }

  private async dispatchRemoteDesktop(
    sessionHandle: string,
    streamNodeId: number | undefined,
    display: DisplayInfo,
    action: DriverInputAction,
    signal: AbortSignal,
  ): Promise<void> {
    switch (action.kind) {
      case 'click': {
        const button: CuaMouseButton = action.mouseButton ?? 'left'
        const clicks = action.clickCount ?? 1
        const pressedMods = await this.pressModifiers(sessionHandle, action.modifiers, signal)
        await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, action.x, action.y, signal)
        for (let i = 0; i < clicks; i += 1) {
          signal.throwIfAborted()
          await this.backend.notifyPointerButton(sessionHandle, button, true, signal)
          this.heldButtons.add(button)
          signal.throwIfAborted()
          await this.backend.notifyPointerButton(sessionHandle, button, false, signal)
          this.heldButtons.delete(button)
        }
        await this.releaseModifiers(sessionHandle, pressedMods, signal)
        return
      }
      case 'drag': {
        const button: CuaMouseButton = action.mouseButton ?? 'left'
        const steps = Math.max(1, action.steps ?? this.config.dragSteps)
        const pressedMods = await this.pressModifiers(sessionHandle, action.modifiers, signal)
        await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, action.fromX, action.fromY, signal)
        await this.backend.notifyPointerButton(sessionHandle, button, true, signal)
        this.heldButtons.add(button)
        for (let step = 1; step <= steps; step += 1) {
          signal.throwIfAborted()
          const t = step / steps
          const nextX = action.fromX + (action.toX - action.fromX) * t
          const nextY = action.fromY + (action.toY - action.fromY) * t
          await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, nextX, nextY, signal)
        }
        signal.throwIfAborted()
        await this.backend.notifyPointerButton(sessionHandle, button, false, signal)
        this.heldButtons.delete(button)
        await this.releaseModifiers(sessionHandle, pressedMods, signal)
        return
      }
      case 'scroll': {
        await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, action.x, action.y, signal)
        await this.backend.notifyPointerAxis(sessionHandle, action.deltaLinesX, action.deltaLinesY, signal)
        return
      }
      case 'hover': {
        await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, action.x, action.y, signal)
        return
      }
      case 'typeText': {
        await this.typeUnicodeString(sessionHandle, action.text, signal)
        return
      }
      case 'pressKey': {
        const keysym = keyNameToX11Keysym(action.key)
        const pressedMods = await this.pressModifiers(sessionHandle, action.modifiers, signal)
        await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, true, signal)
        await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, false, signal)
        await this.releaseModifiers(sessionHandle, pressedMods, signal)
        return
      }
      case 'setValue': {
        if (action.x !== undefined && action.y !== undefined) {
          await this.backend.notifyPointerMotionAbsolute(sessionHandle, streamNodeId, action.x, action.y, signal)
          await this.backend.notifyPointerButton(sessionHandle, 'left', true, signal)
          this.heldButtons.add('left')
          await this.backend.notifyPointerButton(sessionHandle, 'left', false, signal)
          this.heldButtons.delete('left')
          const focused = await this.backend.inspectFocusedTarget(signal)
          signal.throwIfAborted()
          if (focused === undefined) {
            throw new HostScreenDriverError('SECURE_FIELD_REFUSED', 'Wayland cannot verify the focused text field.')
          }
          assertNotSecureField(normalizeTargetInspection(focused, display.id), action.kind)
        }
        await this.backend.notifyKeyboardKeysym(sessionHandle, X11_MODIFIER_KEYSYMS.control, true, signal)
        this.heldModifiers.add(X11_MODIFIER_KEYSYMS.control)
        const aKeysym = keyNameToX11Keysym('a')
        await this.backend.notifyKeyboardKeysym(sessionHandle, aKeysym, true, signal)
        await this.backend.notifyKeyboardKeysym(sessionHandle, aKeysym, false, signal)
        await this.backend.notifyKeyboardKeysym(sessionHandle, X11_MODIFIER_KEYSYMS.control, false, signal)
        this.heldModifiers.delete(X11_MODIFIER_KEYSYMS.control)
        await this.typeUnicodeString(sessionHandle, action.value, signal)
        return
      }
      default:
        return assertNever(action, 'LinuxWaylandHostScreenDriver.dispatchRemoteDesktop')
    }
  }

  private async releaseTrackedInputs(signal: AbortSignal): Promise<ReleasedHeldInputs> {
    const buttons = [...this.heldButtons].sort()
    const modifiers = [...this.heldModifiers].sort((a, b) => a - b)
    const releasedButtons: string[] = []
    const releasedModifiers: number[] = []
    const sessionHandle = this.remoteDesktopSession?.sessionHandle
    if (sessionHandle === undefined) {
      this.heldButtons.clear()
      this.heldModifiers.clear()
      return { releasedButtons: buttons, releasedModifiers: modifiers }
    }
    for (const button of buttons) {
      await this.backend.notifyPointerButton(sessionHandle, button, false, signal)
      this.heldButtons.delete(button)
      releasedButtons.push(button)
    }
    for (const keysym of modifiers) {
      await this.backend.notifyKeyboardKeysym(sessionHandle, keysym, false, signal)
      this.heldModifiers.delete(keysym)
      releasedModifiers.push(keysym)
    }
    return { releasedButtons, releasedModifiers }
  }
}
