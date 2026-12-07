/** Typed preload operations exposed only by the Electron shell. */

import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@moonweaveai/orsus-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopFeedBridge } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { DesktopBrowserBridge } from '@moonweaveai/orsus-client-ui-sidebar-browser/types'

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
  directoryPick: 'orsus-desktop:directory-pick',
  deviceInfo: 'orsus-desktop:device-info',
  localeBootstrap: 'orsus-desktop:locale-bootstrap',
  localeChanged: 'orsus-desktop:locale-changed',
  updatesStatus: 'orsus-desktop:updates-status',
  updatesOpen: 'orsus-desktop:updates-open',
  updatesPresentation: 'orsus-desktop:updates-presentation',
  nativeThemeSet: 'orsus-desktop:native-theme-set',
  windowFullscreen: 'orsus-desktop:window-fullscreen',
  windowsAppearance: 'orsus-desktop:windows-appearance',
  windowsMenu: 'orsus-desktop:windows-menu',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  /** Plain release-note lines from the selected update feed entry. */
  readonly notes?: readonly string[]
  /** Declared full artifact size, when the feed lists a single artifact. */
  readonly size?: number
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

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface DshDesktopProductApi {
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
  readonly updates: {
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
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
  if (senderFrame === null) throw new Error('dsh desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('dsh desktop: rejected IPC from an unowned renderer')
  }
}
