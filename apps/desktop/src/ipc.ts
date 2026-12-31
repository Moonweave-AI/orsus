/** Typed preload operations exposed only by the Electron shell. */

import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@moonweaveai/orsus-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopFeedBridge } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { DesktopBrowserBridge } from '@moonweaveai/orsus-client-ui-sidebar-browser/types'
import type { ScreenLiveActivityWire, ScreenState } from './host-protocol.ts'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  shortcutsInput: 'orsus-desktop:shortcuts-input',
  shortcutsCloseWindow: 'orsus-desktop:shortcuts-close-window',
  shortcutsGet: 'orsus-desktop:shortcuts-get',
  shortcutsEdit: 'orsus-desktop:shortcuts-edit',
  shortcutsChanged: 'orsus-desktop:shortcuts-changed',
  shortcutsRecording: 'orsus-desktop:shortcuts-recording',
  boot: 'orsus-desktop:boot',
  enterWorkspace: 'orsus-desktop:enter-workspace',
  onboardingActive: 'orsus-desktop:onboarding-active',
  onboardingApiKey: 'orsus-desktop:onboarding-api-key',
  bootFailed: 'orsus-desktop:boot-failed',
  feedCatalog: 'orsus-desktop:feed-catalog',
  feedOpen: 'orsus-desktop:feed-open',
  feedConnection: 'orsus-desktop:feed-connection',
  feedRead: 'orsus-desktop:feed-read',
  feedSearch: 'orsus-desktop:feed-search',
  feedReadItem: 'orsus-desktop:feed-read-item',
  feedDisconnect: 'orsus-desktop:feed-disconnect',
  browserAcquire: 'orsus-desktop:browser-acquire',
  browserRelease: 'orsus-desktop:browser-release',
  browserOpenRequested: 'orsus-desktop:browser-open-requested',
  browserControl: 'orsus-desktop:browser-control',
  browserEvent: 'orsus-desktop:browser-event',
  directoryPick: 'orsus-desktop:directory-pick',
  deviceInfo: 'orsus-desktop:device-info',
  openStart: 'orsus-desktop:open-start',
  localeBootstrap: 'orsus-desktop:locale-bootstrap',
  localeChanged: 'orsus-desktop:locale-changed',
  updatesStatus: 'orsus-desktop:updates-status',
  updatesOpen: 'orsus-desktop:updates-open',
  updatesCheck: 'orsus-desktop:updates-check',
  updatesUpdateAndRestart: 'orsus-desktop:updates-update-and-restart',
  updatesPresentation: 'orsus-desktop:updates-presentation',
  nativeThemeSet: 'orsus-desktop:native-theme-set',
  windowFullscreen: 'orsus-desktop:window-fullscreen',
  windowsAppearance: 'orsus-desktop:windows-appearance',
  windowsMenu: 'orsus-desktop:windows-menu',
  systemIdleTime: 'orsus-desktop:system-idle-time',
  foregroundWindowState: 'orsus-desktop:foreground-window-state',
  screenOpen: 'orsus-desktop:screen-open',
  screenIsActive: 'orsus-desktop:screen-is-active',
  screenStateChanged: 'orsus-desktop:screen-state-changed',
  screenStatus: 'orsus-desktop:screen-status',
  screenStop: 'orsus-desktop:screen-stop',
  screenOpenPermissionSettings: 'orsus-desktop:screen-open-permission-settings',
} as const

/** Foreground application fullscreen presence reported to the Interrupt Gate. */
export interface ForegroundWindowState {
  readonly fullscreen: boolean
  readonly appName?: string
}

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  /** Current transfer throughput in bytes per second during downloads. */
  readonly bytesPerSecond?: number
  /** Bytes downloaded so far during active downloads. */
  readonly transferred?: number
  /** Total expected artifact bytes during active downloads. */
  readonly total?: number
  /** Plain release-note lines from the selected update feed entry. */
  readonly notes?: readonly string[]
  /** ISO-8601 release publication timestamp when supplied by the release feed. */
  readonly publishedAt?: string
  /** Release page URL when provided by GitHub Releases. */
  readonly releaseUrl?: string
  /** Declared full artifact size, when the feed lists a single artifact. */
  readonly size?: number
  /** Active update backend source that produced this candidate. */
  readonly source?: 'electron-updater' | 'github-release'
  readonly failedOperation?: 'check' | 'download' | 'install'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'

/** Semantic status content exposed to product surfaces; main process retains artifact authority. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly bytesPerSecond?: number
  readonly transferred?: number
  readonly total?: number
  readonly size?: number
  readonly notes?: readonly string[]
  readonly publishedAt?: string
  readonly releaseUrl?: string
  readonly failure?: DesktopUpdateFailureKind
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface OrsusDesktopProductApi {
  readonly protocolVersion: 1
  readonly feeds: DesktopFeedBridge
  readonly browser: DesktopBrowserBridge
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  /**
   * Return to the start window, where a person chooses an account or an API key.
   * @returns once the start window is open; the workspace stays loaded behind it.
   */
  openStart(): Promise<void>
  /**
   * OS user idle duration in non-negative whole seconds.
   * @returns Idle time in seconds since the last user input event.
   */
  getSystemIdleTime(): Promise<number>
  /**
   * Detect whether the active foreground window (Orsus or another app) is currently fullscreen.
   * @returns Fullscreen flag and optional foreground application name.
   */
  getForegroundWindowState(): Promise<ForegroundWindowState>
  readonly updates: {
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    check(): Promise<DesktopUpdatePresentation>
    updateAndRestart(): Promise<DesktopUpdatePresentation>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
  readonly screen: {
    open(detail?: { readonly source?: string; readonly sessionId?: string }): Promise<void>
    isActive(): Promise<boolean>
    /** @returns The current full-screen session status. */
    status(): Promise<DesktopScreenStatus>
    /** Stop the running full-screen session, as the tray's Stop does. */
    stop(): Promise<void>
    subscribe(listener: (state: DesktopScreenStateEvent) => void): () => void
    openPermissionSettings(kind: 'screen-recording' | 'accessibility' | 'input-monitoring' | 'microphone'): Promise<boolean>
  }
}

/**
 * Full-screen session status shown inside the Orsus window, so a running session stays visible there too.
 * `active` is true from `ready` until the session finishes; `running` is true while the agent is on the computer.
 */
export interface DesktopScreenStatus {
  readonly active: boolean
  readonly running: boolean
  readonly phase: ScreenState['kind']
  /** Whether the full bar, not only the orb, is on screen. */
  readonly barExpanded: boolean
  readonly sessionId?: string
  readonly live?: ScreenLiveActivityWire
}

/** Event pushed to the Orsus window when the full-screen session changes or asks to open its conversation. */
export interface DesktopScreenStateEvent {
  readonly active: boolean
  readonly openSessionId?: string
  readonly status?: DesktopScreenStatus
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'orsus-app'

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('orsus desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('orsus desktop: rejected IPC from an unowned renderer')
  }
}
