/** Cross-platform OS permission probes and Settings deep links for full-screen computer use. */

import { shell, systemPreferences } from 'electron'
import type {
  LinuxPortalAvailability,
  LinuxSessionType,
  ScreenPermissionEntry,
  ScreenPermissionKind,
  ScreenPermissionsReport,
  ScreenPermissionStatus,
  WindowsElevationStatus,
} from './host-protocol.ts'
import {
  readMacOSMicrophonePermissionStatus,
  requestMacOSMicrophonePermission,
  type MacOSMediaAccessStatus,
} from './microphone-permissions.ts'

/** macOS System Settings deep links for full-screen computer-use permissions. */
export const MACOS_PERMISSION_SETTINGS_URLS: Readonly<Record<ScreenPermissionKind, string>> = {
  'screen-recording': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'input-monitoring': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
}

/** Narrow macOS `systemPreferences` contract for probing and prompting TCC grants. */
export interface MacOSScreenSystemPreferences {
  getMediaAccessStatus(mediaType: 'screen' | 'microphone'): MacOSMediaAccessStatus
  askForMediaAccess(mediaType: 'microphone'): Promise<boolean>
  isTrustedAccessibilityClient(prompt: boolean): boolean
}

/** Extensible native-helper hook that reports macOS Input Monitoring grant status. */
export interface InputMonitoringProbe {
  (): Promise<ScreenPermissionStatus> | ScreenPermissionStatus
}

/** Extensible Windows target-elevation detector used to surface UIPI takeover notices. */
export interface WindowsTargetElevationDetector {
  /**
   * Inspect whether the target foreground window is elevated above this non-elevated process.
   * @returns Structured elevation status, or `undefined` when elevation probing is unavailable.
   */
  detect(): Promise<WindowsElevationStatus | undefined> | WindowsElevationStatus | undefined
}

/** Extensible Linux XDG Desktop Portal availability probe. */
export interface LinuxPortalProbe {
  /**
   * Check whether the XDG Desktop Portal exposes GlobalShortcuts, ScreenCast, and RemoteDesktop.
   * @param sessionType - Detected Linux display session type.
   * @returns Portal availability flags for each required desktop interface.
   */
  probe(sessionType: LinuxSessionType): Promise<LinuxPortalAvailability> | LinuxPortalAvailability
}

/** Dependencies injected into {@link probeScreenPermissions}, {@link openScreenPermissionSettings}, and {@link promptScreenPermission}. */
export interface ScreenPermissionsDependencies {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly systemPreferences?: MacOSScreenSystemPreferences
  readonly openExternal?: (url: string) => Promise<void>
  readonly probeInputMonitoring?: InputMonitoringProbe
  readonly detectWindowsElevation?: WindowsTargetElevationDetector
  readonly probeLinuxPortals?: LinuxPortalProbe
}

const DEFAULT_LINUX_PORTALS: LinuxPortalAvailability = {
  globalShortcuts: false,
  screenCast: false,
  remoteDesktop: false,
}

/**
 * Parse `XDG_SESSION_TYPE` into a normalized Linux session discriminant.
 * @param env - Process environment containing optional `XDG_SESSION_TYPE` / `WAYLAND_DISPLAY` / `DISPLAY`.
 * @returns `'x11'`, `'wayland'`, or `'unknown'`.
 */
export function resolveLinuxSessionType(env: NodeJS.ProcessEnv = process.env): LinuxSessionType {
  const raw = env.XDG_SESSION_TYPE?.trim().toLowerCase()
  if (raw === 'x11') return 'x11'
  if (raw === 'wayland') return 'wayland'
  if ((env.WAYLAND_DISPLAY?.trim() ?? '') !== '') return 'wayland'
  if ((env.DISPLAY?.trim() ?? '') !== '') return 'x11'
  return 'unknown'
}

/**
 * Resolve the macOS System Settings deep link for a permission kind.
 * @param kind - Permission identifier to open.
 * @param platform - Target OS platform; defaults to `process.platform`.
 * @returns macOS Settings URL on `darwin`, or `undefined` on other platforms.
 */
export function screenPermissionSettingsUrl(
  kind: ScreenPermissionKind,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== 'darwin') return undefined
  return MACOS_PERMISSION_SETTINGS_URLS[kind]
}

async function probeMacOSPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  const preferences = dependencies.systemPreferences ?? systemPreferences
  const screenStatus = preferences.getMediaAccessStatus('screen')
  const accessibilityGranted = preferences.isTrustedAccessibilityClient(false)
  const microphoneStatus = readMacOSMicrophonePermissionStatus(preferences)
  let inputMonitoringStatus: ScreenPermissionStatus = 'unknown'
  let inputMonitoringDetail: string | undefined = 'native helper probe unavailable'
  if (dependencies.probeInputMonitoring !== undefined) {
    try {
      inputMonitoringStatus = await dependencies.probeInputMonitoring()
      inputMonitoringDetail = undefined
    } catch (error) {
      inputMonitoringStatus = 'unknown'
      inputMonitoringDetail = error instanceof Error ? error.message : String(error)
    }
  }
  const permissions: ScreenPermissionEntry[] = [
    {
      kind: 'screen-recording',
      status: screenStatus,
      required: true,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['screen-recording'],
    },
    {
      kind: 'accessibility',
      status: accessibilityGranted ? 'granted' : 'denied',
      required: true,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.accessibility,
    },
    {
      kind: 'input-monitoring',
      status: inputMonitoringStatus,
      required: false,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['input-monitoring'],
      ...(inputMonitoringDetail === undefined ? {} : { detail: inputMonitoringDetail }),
    },
    {
      kind: 'microphone',
      status: microphoneStatus,
      required: false,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.microphone,
    },
  ]
  const ready = permissions.every(entry => !entry.required || entry.status === 'granted')
  return {
    platform: 'darwin',
    status: ready ? 'ready' : 'missing-permissions',
    permissions,
  }
}

async function probeWindowsPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  let elevation: WindowsElevationStatus | undefined
  if (dependencies.detectWindowsElevation !== undefined) {
    try {
      elevation = await dependencies.detectWindowsElevation.detect()
    } catch (error) {
      elevation = {
        processElevated: false,
        targetElevated: false,
        uipiBlocked: false,
        notice: error instanceof Error ? error.message : String(error),
      }
    }
  }
  const permissions: ScreenPermissionEntry[] = [
    { kind: 'screen-recording', status: 'not-required', required: false },
    { kind: 'accessibility', status: 'not-required', required: false },
    { kind: 'input-monitoring', status: 'not-required', required: false },
    { kind: 'microphone', status: 'not-required', required: false },
  ]
  return {
    platform: 'win32',
    status: 'not-required',
    message: 'nothing to grant',
    permissions,
    ...(elevation === undefined ? {} : { elevation }),
  }
}

async function probeLinuxPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  const sessionType = resolveLinuxSessionType(dependencies.env)
  let portals: LinuxPortalAvailability = DEFAULT_LINUX_PORTALS
  if (dependencies.probeLinuxPortals !== undefined) {
    try {
      portals = await dependencies.probeLinuxPortals.probe(sessionType)
    } catch (_error) {
      // Portal probe failure degrades gracefully to all portals unavailable.
      portals = DEFAULT_LINUX_PORTALS
    }
  }
  const permissions: ScreenPermissionEntry[] = [
    {
      kind: 'screen-recording',
      status: sessionType === 'x11' ? 'not-required' : portals.screenCast ? 'not-determined' : 'denied',
      required: sessionType === 'wayland',
      ...(sessionType === 'wayland' ? { detail: portals.screenCast ? 'ScreenCast portal available' : 'ScreenCast portal unavailable' } : {}),
    },
    {
      kind: 'accessibility',
      status: sessionType === 'unknown' ? 'unknown' : 'not-required',
      required: false,
    },
    {
      kind: 'input-monitoring',
      status: sessionType === 'x11' ? 'not-required' : 'denied',
      required: false,
      ...(sessionType === 'wayland' ? { detail: 'Move-to-take-over is not available on Wayland' } : {}),
    },
    {
      kind: 'microphone',
      status: 'not-required',
      required: false,
    },
  ]
  if (sessionType === 'x11') {
    return { platform: 'linux', status: 'ready', sessionType, portals, permissions }
  }
  if (sessionType === 'wayland') {
    const waylandCapable = portals.screenCast && portals.remoteDesktop
    return {
      platform: 'linux',
      status: waylandCapable ? 'degraded' : 'unavailable',
      sessionType,
      portals,
      permissions,
      notice: waylandCapable
        ? 'Move-to-take-over is not available on Wayland; pause from the bar or with Escape.'
        : 'Wayland desktop portals (ScreenCast and RemoteDesktop) are required for full-screen computer use.',
    }
  }
  return {
    platform: 'linux',
    status: 'unavailable',
    sessionType,
    portals,
    permissions,
    notice: 'Unable to determine Linux display session type (XDG_SESSION_TYPE).',
  }
}

/**
 * Probe OS-level permissions and platform capabilities required for full-screen computer use.
 * Never prompts the user interactively; callers use {@link promptScreenPermission} or {@link openScreenPermissionSettings}.
 * @param dependencies - Optional platform and OS API facades for testing and helper integration.
 * @returns Structured cross-platform permissions report.
 */
export async function probeScreenPermissions(
  dependencies: ScreenPermissionsDependencies = {},
): Promise<ScreenPermissionsReport> {
  const platform = dependencies.platform ?? process.platform
  switch (platform) {
    case 'darwin':
      return probeMacOSPermissions(dependencies)
    case 'win32':
      return probeWindowsPermissions(dependencies)
    case 'linux':
      return probeLinuxPermissions(dependencies)
    default:
      return {
        platform: 'unsupported',
        status: 'unavailable',
        message: `Unsupported platform: ${platform}`,
        permissions: [],
      }
  }
}

/**
 * Open the platform Settings pane for a given permission when supported (macOS Privacy panes).
 * @param kind - Permission pane to open.
 * @param dependencies - Optional platform and URL-opener facades.
 * @returns `true` when a Settings URL was dispatched, `false` when no Settings URL applies.
 */
export async function openScreenPermissionSettings(
  kind: ScreenPermissionKind,
  dependencies: Pick<ScreenPermissionsDependencies, 'platform' | 'openExternal'> = {},
): Promise<boolean> {
  const url = screenPermissionSettingsUrl(kind, dependencies.platform)
  if (url === undefined) return false
  const openExternal = dependencies.openExternal ?? (target => shell.openExternal(target))
  await openExternal(url)
  return true
}

/**
 * Trigger the native OS prompt or open Settings for one full-screen permission on macOS.
 * @param kind - Permission to prompt or open Settings for.
 * @param dependencies - Optional platform, `systemPreferences`, and URL-opener facades.
 * @returns Resulting status (`'granted'`, `'denied'`, or `'not-required'`), plus whether Settings was opened.
 */
export async function promptScreenPermission(
  kind: ScreenPermissionKind,
  dependencies: Pick<ScreenPermissionsDependencies, 'platform' | 'systemPreferences' | 'openExternal'> = {},
): Promise<{ readonly status: ScreenPermissionStatus; readonly openedSettings: boolean }> {
  const platform = dependencies.platform ?? process.platform
  if (platform !== 'darwin') {
    return { status: 'not-required', openedSettings: false }
  }
  const preferences = dependencies.systemPreferences ?? systemPreferences
  switch (kind) {
    case 'accessibility': {
      const granted = preferences.isTrustedAccessibilityClient(true)
      return { status: granted ? 'granted' : 'denied', openedSettings: false }
    }
    case 'microphone': {
      const granted = await requestMacOSMicrophonePermission(preferences)
      return { status: granted ? 'granted' : 'denied', openedSettings: false }
    }
    case 'screen-recording':
    case 'input-monitoring': {
      const openedSettings = await openScreenPermissionSettings(kind, dependencies)
      const status = kind === 'screen-recording' ? preferences.getMediaAccessStatus('screen') : 'unknown'
      return { status, openedSettings }
    }
  }
}
