/**
 * Linux host-screen driver entry point selecting full X11 (RandR + overlay hide-capture-restore +
 * AT-SPI2 / XSendEvent / XTest + XInput2 raw monitor) or degraded Wayland (XDG Desktop Portals
 * ScreenCast/PipeWire + RemoteDesktop + restore token persistence + AT-SPI2).
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ResolvedConfig } from '../../config.ts'
import { HostScreenDriverError, type HostScreenDriver } from '../../types.ts'
import {
  createLiveWaylandPortalBackend,
  createLiveX11NativeBackend,
  parseXInputListOutput,
  parseXrandrOutput,
  scrubbedLinuxEnv,
  type LinuxLiveAdapterOptions,
} from './native-adapters.ts'
import {
  describeLinuxSessionNotice,
  detectLinuxSessionType,
  type LinuxDegradedNotice,
  type LinuxDriverMode,
  type LinuxSessionType,
} from './session-type.ts'
import {
  isAtSpiSecureFieldRole,
  keyNameToX11Keysym,
  resolveOverlayHideBudgetMs,
  X11_MODIFIER_KEYSYMS,
  type LinuxOverlayVisibilityController,
  type LinuxRawCapturedFrame,
  type OverlayHideTiming,
} from './shared.ts'
import {
  FileRestoreTokenStore,
  InMemoryRestoreTokenStore,
  LinuxWaylandHostScreenDriver,
  WAYLAND_HOST_SCREEN_CAPABILITIES,
  type FileRestoreTokenStoreOptions,
  type LinuxWaylandDriverOptions,
  type RestoreTokenStore,
  type WaylandPortalAvailability,
  type WaylandPortalBackend,
  type WaylandPortalKind,
  type WaylandPortalSession,
  type WaylandStreamInfo,
  type WaylandTargetInfo,
} from './wayland-driver.ts'
import {
  isXTestDeviceInfo,
  LinuxX11HostScreenDriver,
  X11_HOST_SCREEN_CAPABILITIES,
  type LinuxX11DriverOptions,
  type X11NativeBackend,
  type X11TargetInfo,
  type XInput2DeviceInfo,
  type XInput2RawEvent,
} from './x11-driver.ts'

export {
  createLiveWaylandPortalBackend,
  createLiveX11NativeBackend,
  describeLinuxSessionNotice,
  detectLinuxSessionType,
  FileRestoreTokenStore,
  InMemoryRestoreTokenStore,
  isAtSpiSecureFieldRole,
  isXTestDeviceInfo,
  keyNameToX11Keysym,
  LinuxWaylandHostScreenDriver,
  LinuxX11HostScreenDriver,
  parseXInputListOutput,
  parseXrandrOutput,
  resolveOverlayHideBudgetMs,
  scrubbedLinuxEnv,
  WAYLAND_HOST_SCREEN_CAPABILITIES,
  X11_HOST_SCREEN_CAPABILITIES,
  X11_MODIFIER_KEYSYMS,
}
export type {
  FileRestoreTokenStoreOptions,
  LinuxDegradedNotice,
  LinuxDriverMode,
  LinuxLiveAdapterOptions,
  LinuxOverlayVisibilityController,
  LinuxRawCapturedFrame,
  LinuxSessionType,
  LinuxWaylandDriverOptions,
  LinuxX11DriverOptions,
  OverlayHideTiming,
  RestoreTokenStore,
  WaylandPortalAvailability,
  WaylandPortalBackend,
  WaylandPortalKind,
  WaylandPortalSession,
  WaylandStreamInfo,
  WaylandTargetInfo,
  X11NativeBackend,
  X11TargetInfo,
  XInput2DeviceInfo,
  XInput2RawEvent,
}

/** Linux {@link HostScreenDriver} exposing active session type and structured degradation metadata. */
export interface LinuxHostScreenDriver extends HostScreenDriver {
  /** Active Linux display session type (`'x11'` or `'wayland'`). */
  readonly sessionType: 'x11' | 'wayland'
  /** Structured capability and limitation report (non-empty limitations on Wayland). */
  readonly degradedNotice: LinuxDegradedNotice
}

/** Optional overrides accepted by {@link createLinuxHostScreenDriver} for live integration and cross-platform tests. */
export interface LinuxHostScreenDriverOptions {
  /** Explicit session type override bypassing environment auto-detection. */
  readonly sessionType?: LinuxSessionType | undefined
  /** Environment mapping inspected by {@link detectLinuxSessionType} and passed (scrubbed) to live adapters. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Host platform override (`process.platform` by default). */
  readonly platform?: NodeJS.Platform | undefined
  /** Optional Python 3 executable override for live AT-SPI2 / D-Bus adapters. */
  readonly pythonExecutable?: string | undefined
  /** Injectable X11 backend overriding the live Linux X11 adapter. */
  readonly x11Backend?: X11NativeBackend | undefined
  /** Injectable Wayland portal backend overriding the live Linux Wayland adapter. */
  readonly waylandBackend?: WaylandPortalBackend | undefined
  /** Desktop-shell overlay hide/restore hook used around display captures on X11 and Wayland. */
  readonly overlayVisibilityController?: LinuxOverlayVisibilityController | undefined
  /** Warning threshold in milliseconds for overlay hide-capture-restore duration (default `20` ms). */
  readonly overlayHideBudgetMs?: number | undefined
  /** Persistent Wayland portal restore-token store (defaults to {@link FileRestoreTokenStore}). */
  readonly restoreTokenStore?: RestoreTokenStore | undefined
  /** Optional pre-seeded virtual XTEST slave device IDs for X11 XInput2 filtering. */
  readonly xtestDeviceIds?: readonly number[] | undefined
  /** Optional monotonic millisecond clock used for overlay hide timing (defaults to `performance.now`). */
  readonly monotonicNowMs?: (() => number) | undefined
  /** Optional epoch millisecond clock used for frame and display-change timestamps (defaults to `Date.now`). */
  readonly epochNowMs?: (() => number) | undefined
  /** Optional callback receiving hide-to-restore timing measurements after each capture with an overlay controller. */
  readonly onOverlayHideTiming?: ((timing: OverlayHideTiming) => void) | undefined
  /** Optional diagnostic log sink (never receives captured frame bytes). */
  readonly log?: ((message: string) => void) | undefined
}

/**
 * Create the Linux {@link HostScreenDriver} for the active or requested display session:
 * - `'x11'`: full {@link LinuxX11HostScreenDriver} (RandR, overlay hide-capture-restore, 3-tier input, XInput2 monitor)
 * - `'wayland'`: degraded {@link LinuxWaylandHostScreenDriver} (XDG Desktop Portals + PipeWire + restore token persistence)
 *
 * When neither an explicit backend nor a detectable X11/Wayland session is available, fails loudly with
 * `DISPLAY_UNAVAILABLE` on Linux (or when explicit `env`/`sessionType` is provided) and
 * `HOST_SCREEN_DRIVER_UNIMPLEMENTED` when invoked bare on a non-Linux host platform.
 * @param config - validated host-screen configuration.
 * @param options - optional session override, environment map, injected backend, overlay hook, or token store.
 * @returns configured {@link LinuxHostScreenDriver} (`LinuxX11HostScreenDriver` or `LinuxWaylandHostScreenDriver`).
 */
export function createLinuxHostScreenDriver(
  config: ResolvedConfig,
  options: LinuxHostScreenDriverOptions = {},
): LinuxHostScreenDriver {
  if (options.x11Backend !== undefined && options.waylandBackend !== undefined) {
    throw new HostScreenDriverError(
      'INVALID_ARGUMENT',
      'Cannot supply both x11Backend and waylandBackend to createLinuxHostScreenDriver.',
    )
  }

  if (options.x11Backend !== undefined) {
    if (options.sessionType !== undefined && options.sessionType !== 'x11') {
      throw new HostScreenDriverError(
        'INVALID_ARGUMENT',
        `x11Backend conflicts with explicit sessionType "${options.sessionType}".`,
      )
    }
    return new LinuxX11HostScreenDriver(config, {
      backend: options.x11Backend,
      overlayVisibilityController: options.overlayVisibilityController,
      overlayHideBudgetMs: options.overlayHideBudgetMs,
      xtestDeviceIds: options.xtestDeviceIds,
      monotonicNowMs: options.monotonicNowMs,
      epochNowMs: options.epochNowMs,
      onOverlayHideTiming: options.onOverlayHideTiming,
      log: options.log,
    })
  }

  if (options.waylandBackend !== undefined) {
    if (options.sessionType !== undefined && options.sessionType !== 'wayland') {
      throw new HostScreenDriverError(
        'INVALID_ARGUMENT',
        `waylandBackend conflicts with explicit sessionType "${options.sessionType}".`,
      )
    }
    return new LinuxWaylandHostScreenDriver(config, {
      backend: options.waylandBackend,
      restoreTokenStore: options.restoreTokenStore,
      overlayVisibilityController: options.overlayVisibilityController,
      overlayHideBudgetMs: options.overlayHideBudgetMs,
      monotonicNowMs: options.monotonicNowMs,
      epochNowMs: options.epochNowMs,
      onOverlayHideTiming: options.onOverlayHideTiming,
      log: options.log,
    })
  }

  const sessionType = options.sessionType ?? detectLinuxSessionType(options.env)
  const liveAdapterOptions: LinuxLiveAdapterOptions = {
    pythonExecutable: options.pythonExecutable,
    env: options.env,
    log: options.log,
  }

  switch (sessionType) {
    case 'x11':
      return new LinuxX11HostScreenDriver(config, {
        backend: createLiveX11NativeBackend(config, liveAdapterOptions),
        overlayVisibilityController: options.overlayVisibilityController,
        overlayHideBudgetMs: options.overlayHideBudgetMs,
        xtestDeviceIds: options.xtestDeviceIds,
        monotonicNowMs: options.monotonicNowMs,
        epochNowMs: options.epochNowMs,
        onOverlayHideTiming: options.onOverlayHideTiming,
        log: options.log,
      })
    case 'wayland':
      return new LinuxWaylandHostScreenDriver(config, {
        backend: createLiveWaylandPortalBackend(config, liveAdapterOptions),
        restoreTokenStore: options.restoreTokenStore ?? new FileRestoreTokenStore({ env: options.env }),
        overlayVisibilityController: options.overlayVisibilityController,
        overlayHideBudgetMs: options.overlayHideBudgetMs,
        monotonicNowMs: options.monotonicNowMs,
        epochNowMs: options.epochNowMs,
        onOverlayHideTiming: options.onOverlayHideTiming,
        log: options.log,
      })
    case 'unknown': {
      const platform = options.platform ?? process.platform
      if (platform !== 'linux' && options.env === undefined && options.sessionType === undefined) {
        throw new HostScreenDriverError(
          'HOST_SCREEN_DRIVER_UNIMPLEMENTED',
          `Live Linux host-screen driver requires Linux (current platform: "${platform}"); pass an explicit sessionType, env, or backend for cross-platform use.`,
        )
      }
      throw new HostScreenDriverError(
        'DISPLAY_UNAVAILABLE',
        'No Linux X11 or Wayland display session detected (XDG_SESSION_TYPE, WAYLAND_DISPLAY, and DISPLAY are unset).',
      )
    }
    default:
      return assertNever(sessionType, 'createLinuxHostScreenDriver')
  }
}
