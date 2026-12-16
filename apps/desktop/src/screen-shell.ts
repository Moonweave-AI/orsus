/** Coordinates global shortcuts, pre-created screen bar/overlay windows, permission probes, onboarding, and voice relay. */

import type { BrowserWindowConstructorOptions, WebContents } from 'electron'
import type {
  DesktopToHostScreenMessage,
  HostToDesktopScreenMessage,
  ScreenBarSnapPosition,
  ScreenOverlayBounds,
  ScreenPermissionsReport,
  ScreenShortcutRegistrationStatus,
  ScreenState,
} from './host-protocol.ts'
import { ScreenGlobalShortcuts, type GlobalShortcutBackend } from './global-shortcuts.ts'
import type { ScreenBarFirstUseState, ScreenBarVoiceEvent } from './screen-bar-preload.ts'
import {
  ScreenBarWindow,
  type ScreenBarBrowserWindowLike,
  type ScreenBarIpcMainFacade,
  type ScreenBarLayoutConfigInput,
  type ScreenDisplayFacade,
} from './screen-bar-window.ts'
import {
  ScreenOverlayWindowManager,
  type ScreenOverlayBrowserWindowLike,
  type ScreenOverlayWindowSnapshot,
} from './screen-overlay-window.ts'
import {
  createMacOSNativeHelperPermissionProbe,
  openScreenPermissionSettings,
  probeScreenPermissions,
  promptScreenPermission,
  type ScreenPermissionsDependencies,
} from './screen-permissions.ts'
import type { DesktopTrayScreenSession } from './tray.ts'

/** Diagnostic snapshot returned by {@link DesktopScreenShell.inspect} for desktop acceptance checks. */
export interface DesktopScreenShellInspection {
  readonly shortcutStatus: ScreenShortcutRegistrationStatus
  readonly escapeRegistered: boolean
  readonly bar: {
    readonly created: boolean
    readonly visible: boolean
    readonly displayId: number | undefined
    readonly snapPosition: ScreenBarSnapPosition
    readonly bounds: ScreenOverlayBounds | undefined
  }
  readonly overlays: readonly ScreenOverlayWindowSnapshot[]
  readonly state: ScreenState
}

/** Configuration and collaborators for {@link DesktopScreenShell}. */
export interface DesktopScreenShellOptions {
  /** Absolute path to the compiled `screen-bar-preload.cjs` bundle. */
  readonly barPreloadPath: string
  /** Absolute path to the compiled `screen-overlay-preload.cjs` bundle. */
  readonly overlayPreloadPath: string
  /** Optional initial bar toggle accelerator (defaults to `Control+Alt+Space`). */
  readonly accelerator?: string
  /** Optional layout geometry overrides for the floating screen bar. */
  readonly barLayout?: ScreenBarLayoutConfigInput
  /** Target OS platform; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Optional `globalShortcut` facade for testing. */
  readonly shortcutBackend?: GlobalShortcutBackend
  /** Optional `screen` facade shared by bar and overlay windows. */
  readonly screenFacade?: ScreenDisplayFacade
  /** Optional `ipcMain` facade for bar IPC handlers. */
  readonly ipcMainFacade?: ScreenBarIpcMainFacade
  /** Optional window factory for the bar window. */
  readonly createBarWindow?: (options: BrowserWindowConstructorOptions) => ScreenBarBrowserWindowLike
  /** Optional window factory for overlay windows. */
  readonly createOverlayWindow?: (options: BrowserWindowConstructorOptions) => ScreenOverlayBrowserWindowLike
  /** Optional platform permission probe dependencies. */
  readonly permissions?: ScreenPermissionsDependencies
  /** Polling interval in milliseconds while the onboarding permissions sheet is visible. */
  readonly permissionsPollIntervalMs?: number
  /** Initial persisted first-use onboarding completion flag. */
  readonly firstUseCompleted?: boolean
  /** Receives first-use onboarding completion or `"Show again"` transitions. */
  readonly onFirstUseChange?: (state: ScreenBarFirstUseState) => void
  /** Clock used to timestamp forwarded events. */
  readonly now?: () => number
  /** Forward one typed screen control message to the Desktop Host. */
  readonly sendToHost: (message: DesktopToHostScreenMessage) => void
  /** Forward one binary-framed PCM audio packet to the Desktop Host without JSON serialization. */
  readonly sendAudioFrame?: (packet: Uint8Array) => void
  /** Focus the primary desktop window when the bar requests opening the conversation. */
  readonly onOpenConversation?: (sessionId?: string) => void
  /** Synchronize tray screen-session controls when session activity or bar visibility changes. */
  readonly onTraySessionChange?: (session: DesktopTrayScreenSession) => void
}

/**
 * Single lifecycle owner for the Electron full-screen computer-use shell modules.
 * Created once after app ready without blocking primary window startup and disposed on quit.
 */
export class DesktopScreenShell {
  private readonly shortcuts: ScreenGlobalShortcuts
  private readonly barWindow: ScreenBarWindow
  private readonly overlays: ScreenOverlayWindowManager
  private readonly permissionsDeps: ScreenPermissionsDependencies
  private readonly now: () => number
  private readonly sendToHost: (message: DesktopToHostScreenMessage) => void
  private readonly onTraySessionChange: ((session: DesktopTrayScreenSession) => void) | undefined
  private state: ScreenState = { kind: 'idle' }
  private disposed = false

  /** @param options - Preload paths, host message forwarders, and optional testing facades. */
  constructor(options: DesktopScreenShellOptions) {
    const targetPlatform = options.platform ?? process.platform
    const defaultNativeHelperProbe = targetPlatform === 'darwin'
      && options.permissions?.probeNativeHelper === undefined
      && options.permissions?.probeInputMonitoring === undefined
      ? createMacOSNativeHelperPermissionProbe()
      : undefined
    this.permissionsDeps = {
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...options.permissions,
      ...(defaultNativeHelperProbe === undefined ? {} : { probeNativeHelper: defaultNativeHelperProbe }),
    }
    this.now = options.now ?? (() => Date.now())
    this.sendToHost = options.sendToHost
    this.onTraySessionChange = options.onTraySessionChange

    this.barWindow = new ScreenBarWindow({
      preloadPath: options.barPreloadPath,
      ...(options.barLayout === undefined ? {} : { layout: options.barLayout }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.createBarWindow === undefined ? {} : { createWindow: options.createBarWindow }),
      ...(options.screenFacade === undefined ? {} : { screenFacade: options.screenFacade }),
      ...(options.ipcMainFacade === undefined ? {} : { ipcMainFacade: options.ipcMainFacade }),
      now: this.now,
      onCommand: (message) => {
        if (message.command.action === 'openConversation') {
          options.onOpenConversation?.(message.command.sessionId)
        }
        this.forwardToHost(message)
      },
      ...(options.sendAudioFrame === undefined ? {} : { onAudioFrame: options.sendAudioFrame }),
      onVisibilityChange: () => { this.syncTray() },
      probePermissions: () => probeScreenPermissions(this.permissionsDeps),
      openPermissionSettings: kind => openScreenPermissionSettings(kind, this.permissionsDeps),
      promptPermission: kind => promptScreenPermission(kind, this.permissionsDeps),
      ...(options.permissionsPollIntervalMs === undefined ? {} : { permissionsPollIntervalMs: options.permissionsPollIntervalMs }),
      ...(options.firstUseCompleted === undefined ? {} : { firstUseCompleted: options.firstUseCompleted }),
      ...(options.onFirstUseChange === undefined ? {} : { onFirstUseChange: options.onFirstUseChange }),
    })

    this.overlays = new ScreenOverlayWindowManager({
      preloadPath: options.overlayPreloadPath,
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.createOverlayWindow === undefined ? {} : { createWindow: options.createOverlayWindow }),
      ...(options.screenFacade === undefined ? {} : { screenFacade: options.screenFacade }),
    })

    this.shortcuts = new ScreenGlobalShortcuts({
      ...(options.accelerator === undefined ? {} : { accelerator: options.accelerator }),
      ...(options.shortcutBackend === undefined ? {} : { backend: options.shortcutBackend }),
      now: this.now,
      onShortcut: (message) => {
        if (message.id === 'toggle-bar' && !this.barWindow.isVisible) {
          this.barWindow.show()
        }
        this.forwardToHost(message)
      },
      onStatusChange: (status) => {
        this.forwardToHost({ type: 'screen.shortcut.status', status })
      },
    })
  }

  /**
   * Register the initial configured global toggle shortcut.
   * @returns Structured registration outcome (success or conflict details).
   */
  start(): ScreenShortcutRegistrationStatus {
    return this.shortcuts.start()
  }

  /**
   * Return the bar window's `WebContents` when live, for scoped microphone permission checks.
   * @returns Bar renderer `WebContents`, or `undefined` after disposal.
   */
  barWebContents(): WebContents | undefined {
    const window = this.barWindow.browserWindow
    if (window === undefined || window.isDestroyed()) return undefined
    return window.webContents as WebContents
  }

  /**
   * Handle one validated screen-session control message from the Desktop Host.
   * @param message - Validated host-to-main screen message.
   */
  handleHostMessage(message: HostToDesktopScreenMessage): void {
    if (this.disposed) return
    switch (message.type) {
      case 'screen.state':
        this.state = message.state
        this.shortcuts.updateScreenState(message.state.kind)
        this.barWindow.setState(message.state, {
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
          ...(message.displayId === undefined ? {} : { displayId: message.displayId }),
          ...(message.barVisible === undefined ? {} : { barVisible: message.barVisible }),
        })
        this.overlays.updateState(message.state, message.displayId)
        this.syncTray()
        break
      case 'screen.overlay':
        if (message.state !== undefined) {
          this.state = message.state
          this.shortcuts.updateScreenState(message.state.kind)
          this.barWindow.setState(message.state)
          this.syncTray()
        }
        this.overlays.updateActivity(message.activity, message.state)
        break
      case 'screen.shortcut.configure': {
        const status = this.shortcuts.configure(message.accelerator)
        this.forwardToHost({
          type: 'screen.shortcut.status',
          ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
          status,
        })
        break
      }
      case 'screen.permissions.query':
        void this.answerPermissionsQuery(message).catch((error: unknown) => {
          console.warn('screen shell: failed answering permission query', error)
        })
        break
    }
  }

  /**
   * Forward one live streaming speech transcript or provider event to the floating bar renderer.
   * @param event - Speech event produced by Host `ctx.speechToText.openStream`.
   */
  pushVoiceEvent(event: ScreenBarVoiceEvent): void {
    if (this.disposed) return
    this.barWindow.pushVoiceEvent(event)
  }

  /**
   * Re-open the first-use onboarding and live permissions sheet (`"Show again"` hook for Settings `CU-11`).
   * Reveals the bar window if hidden so the person immediately sees the onboarding sheet.
   * @returns Updated first-use state (`{ completed, show: true }`).
   */
  showFirstUseAgain(): ScreenBarFirstUseState {
    const next = this.barWindow.showFirstUseAgain()
    if (!this.disposed && !this.barWindow.isVisible) {
      this.barWindow.show()
    }
    return next
  }

  /** Toggle bar visibility from the system tray menu and inform the Host. */
  toggleBarFromTray(): void {
    if (this.disposed) return
    if (this.barWindow.isVisible) {
      this.barWindow.hide()
      this.forwardToHost({ type: 'screen.command', command: { action: 'hide' }, timestamp: this.now() })
    } else {
      this.barWindow.show()
      this.forwardToHost({ type: 'screen.command', command: { action: 'show' }, timestamp: this.now() })
    }
  }

  /** Request immediate stop of the active screen session from the system tray menu. */
  stopFromTray(): void {
    if (this.disposed) return
    this.forwardToHost({ type: 'screen.command', command: { action: 'stop' }, timestamp: this.now() })
  }

  /**
   * Run the cross-platform OS permission probe without triggering interactive prompts.
   * @returns Structured permissions report for the active OS.
   */
  probePermissions(): Promise<ScreenPermissionsReport> {
    return probeScreenPermissions(this.permissionsDeps)
  }

  /**
   * Read the live status of shortcuts, pre-created bar window, and per-display overlays.
   * @returns Immutable diagnostic inspection record.
   */
  inspect(): DesktopScreenShellInspection {
    const liveBar = this.barWindow.browserWindow
    const barCreated = liveBar !== undefined && !liveBar.isDestroyed()
    return {
      shortcutStatus: this.shortcuts.status,
      escapeRegistered: this.shortcuts.isEscapeRegistered,
      bar: {
        created: barCreated,
        visible: this.barWindow.isVisible,
        displayId: barCreated ? this.barWindow.currentDisplayId : undefined,
        snapPosition: this.barWindow.snapPositionForDisplay(),
        bounds: barCreated ? this.barWindow.bounds : undefined,
      },
      overlays: this.overlays.snapshots(),
      state: this.state,
    }
  }

  /** Dispose global shortcuts, the pre-created bar window, and all per-display overlay windows. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.state = { kind: 'idle' }
    this.shortcuts.dispose()
    this.barWindow.dispose()
    this.overlays.dispose()
    this.syncTray()
  }

  private async answerPermissionsQuery(
    query: Extract<HostToDesktopScreenMessage, { readonly type: 'screen.permissions.query' }>,
  ): Promise<void> {
    if (query.prompt !== undefined) {
      await promptScreenPermission(query.prompt, this.permissionsDeps)
    } else if (query.openSettings !== undefined) {
      await openScreenPermissionSettings(query.openSettings, this.permissionsDeps)
    }
    const report = await probeScreenPermissions(this.permissionsDeps)
    if (this.disposed) return
    this.barWindow.pushPermissionsReport(report)
    this.forwardToHost({
      type: 'screen.permissions.status',
      ...(query.requestId === undefined ? {} : { requestId: query.requestId }),
      report,
    })
  }

  private syncTray(): void {
    try {
      this.onTraySessionChange?.({
        active: !this.disposed && this.state.kind !== 'idle',
        barVisible: !this.disposed && this.barWindow.isVisible,
      })
    } catch (error) {
      console.error('screen shell: tray listener failed', error)
    }
  }

  private forwardToHost(message: DesktopToHostScreenMessage): void {
    try {
      this.sendToHost(message)
    } catch (error) {
      console.error('screen shell: failed forwarding message to Host', error)
    }
  }
}
