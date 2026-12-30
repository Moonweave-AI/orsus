/** Coordinates global shortcuts, pre-created screen bar/overlay windows, permission probes, onboarding, and voice relay. */

import type { BrowserWindowConstructorOptions, WebContents } from 'electron'
import type {
  DesktopToHostScreenMessage,
  HostToDesktopScreenMessage,
  ScreenBarSnapPosition,
  ScreenOverlayBounds,
  ScreenPermissionKind,
  ScreenPermissionsReport,
  ScreenShortcutRegistrationStatus,
  ScreenState,
} from './host-protocol.ts'
import { ScreenGlobalShortcuts, type GlobalShortcutBackend } from './global-shortcuts.ts'
import type { ScreenBarDockConfigInput, ScreenBarDockTimers } from './screen-bar-dock.ts'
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
  createMacOSPermissionIdentity,
  DEFAULT_PERMISSIONS_PROBE_TTL_MS,
  openScreenPermissionSettings,
  probeScreenPermissions,
  promptScreenPermission,
  revealAppBundle,
  SharedScreenPermissionProbe,
  type CreateMacOSPermissionIdentityOptions,
  type ScreenPermissionsDependencies,
  type ScreenPermissionsProbeOptions,
} from './screen-permissions.ts'
import type { DesktopScreenStatus } from './ipc.ts'
import type { DesktopLocale } from './locale.ts'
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

/** Session states in which the agent is on this computer; their bar or orb stays on screen in front of every window. */
const RUNNING_KINDS: ReadonlySet<ScreenState['kind']> = new Set(['working', 'paused', 'review', 'teaching'])

/** Structured timing sample emitted when `ORSUS_DESKTOP_TIMINGS=1` is active. */
export interface DesktopScreenTimingEntry {
  readonly label: string
  readonly durationMs: number
}

/** Configuration and collaborators for {@link DesktopScreenShell}. */
export interface DesktopScreenShellOptions {
  /** Absolute path to the compiled `screen-bar-preload.cjs` bundle. */
  readonly barPreloadPath: string
  /** Absolute path to the compiled `screen-overlay-preload.cjs` bundle. */
  readonly overlayPreloadPath: string
  /** Initial Desktop locale, including the resolved system-language fallback. */
  readonly locale?: DesktopLocale['id']
  /** Optional initial bar toggle accelerator (defaults to `Control+Alt+Space`). */
  readonly accelerator?: string
  /** Optional layout geometry overrides for the floating screen bar. */
  readonly barLayout?: ScreenBarLayoutConfigInput
  /** Hover docking timing overrides for the floating screen bar. */
  readonly barDock?: ScreenBarDockConfigInput
  /** Timer functions for hover docking; tests inject fake timers. */
  readonly barDockTimers?: ScreenBarDockTimers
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
  /** Milliseconds a finished permission report is shared by all callers; defaults to 1000. */
  readonly permissionsProbeTtlMs?: number
  /**
   * Running-bundle identity inputs for stale-grant detection on macOS; ignored when `permissions.identity` is supplied
   * or the platform is not macOS.
   */
  readonly permissionIdentity?: CreateMacOSPermissionIdentityOptions
  /** Reveal the running `.app` in Finder; defaults to Electron `shell.showItemInFolder`. */
  readonly revealApp?: (bundlePath: string) => void
  /** Relaunch Orsus after the user clicks "Quit and reopen"; defaults to no-op when omitted. */
  readonly relaunchApp?: () => void
  /** Initial persisted first-use onboarding completion flag. */
  readonly firstUseCompleted?: boolean
  /** Receives first-use onboarding completion or `"Show again"` transitions. */
  readonly onFirstUseChange?: (state: ScreenBarFirstUseState) => void
  /** Clock used to timestamp forwarded events. */
  readonly now?: () => number
  /** Forward one screen control message, returning false if the Host transport is unavailable. */
  readonly sendToHost: (message: DesktopToHostScreenMessage) => boolean | void
  /** Forward one binary-framed PCM audio packet to the Desktop Host without JSON serialization. */
  readonly sendAudioFrame?: (packet: Uint8Array) => void
  /** Focus the primary desktop window when the bar requests opening the conversation. */
  readonly onOpenConversation?: (sessionId?: string) => void
  /** Automatically step aside / hide the primary Orsus window to the tray when full-screen CUA opens. */
  readonly onStepAsideMainWindow?: () => void
  /** Restore the primary Orsus window if it stepped aside when a ready/finished full-screen bar closes. */
  readonly onRestoreMainWindow?: () => void
  /** Optional predicate reporting whether the primary Orsus workspace window is currently visible on screen. */
  readonly isPrimaryWindowVisible?: () => boolean
  /** Notified whenever the screen session active status changes (for sidebar/composer indicator dots). */
  readonly onActiveChange?: (active: boolean) => void
  /** The Host is about to take a picture (or act) and one of this process's windows would be in it. */
  readonly onProtectWindows?: (stepAside: boolean) => void
  /** Synchronize tray screen-session controls when session activity or bar visibility changes. */
  readonly onTraySessionChange?: (session: DesktopTrayScreenSession) => void
  /** Receives every change of the status shown inside the Orsus window. */
  readonly onStatusChange?: (status: DesktopScreenStatus) => void
  /** Enable `[orsus-timing]` marks; defaults to `process.env.ORSUS_DESKTOP_TIMINGS === '1'`. */
  readonly timingsEnabled?: boolean
  /** Optional sink receiving timing entries when `timingsEnabled` is true. */
  readonly onTiming?: (entry: DesktopScreenTimingEntry) => void
}

/** A request older than this is handed back to the person instead of being sent to a late Host. */
const HOST_WAIT_MS = 60_000
/** Most requests kept while the Host starts. */
const HOST_WAIT_QUEUE = 8

/**
 * Single lifecycle owner for the Electron full-screen computer-use shell modules.
 * Created once after app ready without blocking primary window startup and disposed on quit.
 */
export class DesktopScreenShell {
  private readonly shortcuts: ScreenGlobalShortcuts
  private readonly barWindow: ScreenBarWindow
  private readonly overlays: ScreenOverlayWindowManager
  private readonly permissionsDeps: ScreenPermissionsDependencies
  private readonly permissionProbe: SharedScreenPermissionProbe
  private readonly now: () => number
  private readonly sendToHost: (message: DesktopToHostScreenMessage) => boolean | void
  private readonly onOpenConversation: ((sessionId?: string) => void) | undefined
  private readonly onStepAsideMainWindow: (() => void) | undefined
  private readonly onRestoreMainWindow: (() => void) | undefined
  private readonly isPrimaryWindowVisible: (() => boolean) | undefined
  private readonly onActiveChange: ((active: boolean) => void) | undefined
  private readonly onProtectWindows: ((stepAside: boolean) => void) | undefined
  private readonly onTraySessionChange: ((session: DesktopTrayScreenSession) => void) | undefined
  private readonly onStatusChange: ((status: DesktopScreenStatus) => void) | undefined
  private lastStatusKey: string | undefined
  private readonly timingsEnabled: boolean
  private readonly onTiming: ((entry: DesktopScreenTimingEntry) => void) | undefined
  private state: ScreenState = { kind: 'idle' }
  private lastActive = false
  private disposed = false
  private waitingForPermissions: boolean
  /** Requests made while the Host was starting, sent once it is ready. */
  private readonly waitingForHost: { readonly message: DesktopToHostScreenMessage; readonly since: number }[] = []
  /** Ends the "starting" sentence when no Host comes. */
  private hostTimer: ReturnType<typeof setTimeout> | undefined

  /** @param options - Preload paths, host message forwarders, and optional testing facades. */
  constructor(options: DesktopScreenShellOptions) {
    this.waitingForPermissions = options.firstUseCompleted === true
    const targetPlatform = options.platform ?? process.platform
    const defaultNativeHelperProbe = targetPlatform === 'darwin'
      && options.permissions?.probeNativeHelper === undefined
      && options.permissions?.probeInputMonitoring === undefined
      ? createMacOSNativeHelperPermissionProbe()
      : undefined
    const identity = targetPlatform === 'darwin' && options.permissions?.identity === undefined
      && options.permissionIdentity !== undefined
      ? createMacOSPermissionIdentity(options.permissionIdentity)
      : undefined
    this.permissionsDeps = {
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...options.permissions,
      ...(defaultNativeHelperProbe === undefined ? {} : { probeNativeHelper: defaultNativeHelperProbe }),
      ...(identity === undefined ? {} : { identity }),
    }
    this.permissionProbe = new SharedScreenPermissionProbe({
      probe: () => probeScreenPermissions(this.permissionsDeps),
      ttlMs: options.permissionsProbeTtlMs ?? DEFAULT_PERMISSIONS_PROBE_TTL_MS,
      now: options.now ?? (() => Date.now()),
    })
    this.now = options.now ?? (() => Date.now())
    this.sendToHost = options.sendToHost
    this.onOpenConversation = options.onOpenConversation
    this.onStepAsideMainWindow = options.onStepAsideMainWindow
    this.onRestoreMainWindow = options.onRestoreMainWindow
    this.isPrimaryWindowVisible = options.isPrimaryWindowVisible
    this.onActiveChange = options.onActiveChange
    this.onProtectWindows = options.onProtectWindows
    this.onTraySessionChange = options.onTraySessionChange
    this.onStatusChange = options.onStatusChange
    this.timingsEnabled = options.timingsEnabled ?? (process.env.ORSUS_DESKTOP_TIMINGS === '1')
    this.onTiming = options.onTiming

    this.barWindow = new ScreenBarWindow({
      preloadPath: options.barPreloadPath,
      ...(options.locale === undefined ? {} : { locale: options.locale === 'zh-CN' ? 'zh' : 'en' }),
      ...(options.barLayout === undefined ? {} : { layout: options.barLayout }),
      ...(options.barDock === undefined ? {} : { dock: options.barDock }),
      ...(options.barDockTimers === undefined ? {} : { dockTimers: options.barDockTimers }),
      onPresentationChange: () => { this.syncTray() },
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.createBarWindow === undefined ? {} : { createWindow: options.createBarWindow }),
      ...(options.screenFacade === undefined ? {} : { screenFacade: options.screenFacade }),
      ...(options.ipcMainFacade === undefined ? {} : { ipcMainFacade: options.ipcMainFacade }),
      now: this.now,
      onCommand: (message) => {
        if (message.command.action === 'openConversation') {
          this.primaryWindowShown({ forwardToHost: false })
          // Restore the primary window now. Only the Host acknowledgement selects a conversation.
          if (this.forwardToHost(message)) options.onOpenConversation?.()
          else options.onOpenConversation?.(message.command.sessionId)
          return
        } else if (message.command.action === 'stop') {
          if (this.forwardToHost(message)) this.applyLocalStop()
          return
        } else if (message.command.action === 'hide' && this.holdSetupSession()) {
          // The permission sheet was dismissed: keep the session resumable instead of closing it.
          return
        } else if (
          message.command.action === 'hide'
          && (this.state.kind === 'ready' || this.state.kind === 'finished' || this.state.kind === 'idle')
        ) {
          this.applyLocalStop()
        } else if (message.command.action === 'hide') {
          this.overlays.updateState({ kind: 'idle' })
        }
        this.forwardToHost(message)
      },
      ...(options.sendAudioFrame === undefined ? {} : { onAudioFrame: options.sendAudioFrame }),
      onVisibilityChange: () => { this.syncTray() },
      onFocus: () => { void this.recheckPermissionsOnFocus() },
      probePermissions: probeOptions => this.probeBarPermissions(probeOptions),
      openPermissionSettings: kind => this.openPermissionSettings(kind),
      promptPermission: async (kind) => {
        const result = await promptScreenPermission(kind, this.permissionsDeps)
        this.permissionProbe.invalidate()
        return result
      },
      revealApp: () => {
        const bundlePath = this.permissionsDeps.identity?.appBundlePath
        if (bundlePath !== undefined) (options.revealApp ?? revealAppBundle)(bundlePath)
      },
      relaunchApp: () => { options.relaunchApp?.() },
      ...(options.permissionsPollIntervalMs === undefined ? {} : { permissionsPollIntervalMs: options.permissionsPollIntervalMs }),
      ...(options.firstUseCompleted === undefined ? {} : { firstUseCompleted: options.firstUseCompleted }),
      onFirstUseChange: (next) => {
        if (!this.disposed && this.barWindow.isVisible && this.state.kind === 'ready') {
          if (next.show) {
            this.overlays.updateState({ kind: 'idle' })
          } else if (next.completed) {
            this.stepAsideMainWindow()
            this.overlays.updateState(this.state)
          }
        }
        options.onFirstUseChange?.(next)
      },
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
        if (message.id === 'toggle-bar' && this.barWindow.isVisible) {
          if (this.toggleDockLocally()) return
          const focusableState = this.state.kind === 'ready' || this.state.kind === 'teaching' || this.state.kind === 'review'
          if (focusableState && !this.barWindow.isOrbMode && !this.barWindow.isFocused()) {
            this.barWindow.expandDock()
            this.barWindow.setState(this.state, { barVisible: true, orbMode: false, focusInput: true })
            return
          }
        }
        if (message.id === 'toggle-bar' && !this.barWindow.isVisible) {
          const startedAt = this.timingsEnabled ? process.hrtime.bigint() : undefined
          this.revealBar()
          this.stepAsideMainWindow()
          if (startedAt !== undefined) {
            this.recordTiming('screen.shortcut-to-bar-show', startedAt)
          }
        }
        this.forwardToHost(message)
      },
      onStatusChange: (status) => {
        this.forwardToHost({ type: 'screen.shortcut.status', status })
      },
    })
  }

  /**
   * Apply the Desktop language to the existing bar, including when it is hidden.
   * @param locale - Resolved Desktop language identifier.
   */
  setLocale(locale: DesktopLocale['id']): void {
    this.barWindow.setLocale(locale === 'zh-CN' ? 'zh' : 'en')
  }

  /**
   * Register the initial configured global toggle shortcut.
   * @returns Structured registration outcome (success or conflict details).
   */
  start(): ScreenShortcutRegistrationStatus {
    const startedAt = this.timingsEnabled ? process.hrtime.bigint() : undefined
    const status = this.shortcuts.start()
    if (startedAt !== undefined) {
      this.recordTiming('screen.shell-start', startedAt)
    }
    return status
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
      case 'screen.state': {
        const previousKind = this.state.kind
        const primaryVisible = this.isPrimaryWindowVisible?.() === true
        const closingReadyBar = (previousKind === 'ready' || previousKind === 'finished')
          && message.state.kind === 'idle' && this.barWindow.isVisible
        // Ignore stale finished broadcasts arriving after the user already returned to Orsus.
        if (primaryVisible && previousKind === 'idle' && message.state.kind === 'finished') {
          break
        }
        const startingFreshFromIdle = previousKind === 'idle'
          && message.state.kind !== 'idle'
          && message.state.kind !== 'finished'
        const setup = message.state.kind === 'ready' && this.needsSetup
        const effectiveBarVisible = message.barVisible
        this.state = message.state
        this.shortcuts.updateScreenState(message.state.kind)
        this.barWindow.setState(message.state, {
          focusInput: message.state.kind === 'ready' && !this.barWindow.isVisible,
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
          ...(message.displayId === undefined ? {} : { displayId: message.displayId }),
          ...(effectiveBarVisible === undefined ? {} : { barVisible: effectiveBarVisible }),
          ...(message.orbMode === undefined ? {} : { orbMode: message.orbMode }),
          ...(message.agentName === undefined ? {} : { agentName: message.agentName }),
          ...(message.stopHint === undefined ? {} : { stopHint: message.stopHint }),
          ...(message.shortcutLabel === undefined ? {} : { shortcutLabel: message.shortcutLabel }),
          ...(message.voiceProvider === undefined ? {} : { voiceProvider: message.voiceProvider }),
          ...(message.live === undefined ? {} : { live: message.live }),
        })
        this.overlays.updateState(
          this.barWindow.isVisible && !setup ? message.state : { kind: 'idle' },
          message.displayId,
          message.agentName,
        )
        this.syncTray()
        if (startingFreshFromIdle && effectiveBarVisible !== false) {
          this.stepAsideMainWindow()
        } else if (closingReadyBar && !primaryVisible) {
          this.onRestoreMainWindow?.()
        }
        break
      }
      case 'screen.voice':
        this.barWindow.pushVoiceEvent(message.event)
        break
      case 'screen.protect-windows':
        this.onProtectWindows?.(message.stepAside)
        break
      case 'screen.first-use.reset':
        this.showFirstUseAgain()
        break
      case 'screen.open-conversation':
        this.primaryWindowShown({ forwardToHost: false })
        this.onOpenConversation?.(message.sessionId)
        break
      case 'screen.overlay':
        if (message.activity.point !== undefined) this.barWindow.noteAgentPointer()
        if (message.state !== undefined) {
          this.state = message.state
          this.shortcuts.updateScreenState(message.state.kind)
          this.barWindow.setState(message.state)
          this.syncTray()
        }
        if (this.barWindow.isVisible && this.isActive && !this.isShowingSetup) {
          this.overlays.updateActivity(message.activity, message.state)
        } else if (message.state !== undefined) {
          this.overlays.updateState({ kind: 'idle' })
        }
        break
      case 'screen.shortcut.configure': {
        const status = message.enabled === false ? this.shortcuts.disable() : this.shortcuts.configure(message.accelerator)
        if (message.requestId !== undefined) {
          this.forwardToHost({ type: 'screen.shortcut.status', requestId: message.requestId, status })
        }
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

  /** Whether a full-screen session is currently active (any non-idle, non-finished state). */
  get isActive(): boolean {
    return !this.disposed && this.state.kind !== 'idle' && this.state.kind !== 'finished'
  }

  /** Whether the agent is on this computer (`working`, `paused`, `review`, or `teaching`). */
  get isRunning(): boolean {
    return !this.disposed && RUNNING_KINDS.has(this.state.kind)
  }

  /** @returns The status shown inside the Orsus window. */
  status(): DesktopScreenStatus {
    const live = this.isRunning ? this.barWindow.liveActivity : undefined
    const sessionId = this.barWindow.snapshot().sessionId
    return {
      active: this.isActive,
      running: this.isRunning,
      phase: this.disposed ? 'idle' : this.state.kind,
      barExpanded: !this.disposed && this.barWindow.isVisible && !this.barWindow.isCompact,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(live === undefined ? {} : { live }),
    }
  }

  /**
   * Open or reveal the floating screen bar from a product UI entry point (sidebar, composer, ⌘K, or Settings).
   * Keeps the workspace accessible until first-use setup is complete.
   * @param detail - Optional source label and bound work Session identifier.
   */
  openFromEntry(detail?: { readonly source?: string; readonly sessionId?: string }): void {
    if (this.disposed) return
    this.revealBar(detail?.sessionId)
    this.stepAsideMainWindow()
    this.forwardToHost({
      type: 'screen.command',
      command: {
        action: 'open',
        ...(detail?.source === undefined ? {} : { source: detail.source }),
        ...(detail?.sessionId === undefined ? {} : { sessionId: detail.sessionId }),
      },
      timestamp: this.now(),
    })
  }

  /**
   * Close the floating screen bar and end any active screen session when the user toggles CUA off.
   */
  closeFromEntry(): void {
    if (this.disposed) return
    const wasRunning = this.isRunning
    this.state = { kind: 'idle' }
    this.shortcuts.updateScreenState('idle')
    this.barWindow.setState({ kind: 'idle' }, { barVisible: false, orbMode: false })
    this.overlays.updateState({ kind: 'idle' })
    this.syncTray()
    if (wasRunning) {
      this.forwardToHost({ type: 'screen.command', command: { action: 'stop' }, timestamp: this.now() })
    }
    this.forwardToHost({ type: 'screen.command', command: { action: 'hide' }, timestamp: this.now() })
  }

  /**
   * Open the OS System Settings pane for one full-screen permission kind.
   * @param kind - Target permission identifier.
   * @returns Whether the OS accepted the Settings deep link.
   */
  async openPermissionSettings(kind: ScreenPermissionKind): Promise<boolean> {
    const opened = await openScreenPermissionSettings(kind, this.permissionsDeps)
    this.permissionProbe.invalidate()
    return opened
  }

  /**
   * Re-check permissions once when Orsus regains focus or activation, so a grant made in System Settings shows
   * without a manual re-check. Skipped unless the permission sheet is open; concurrent calls share one probe.
   * @returns Resolves after the report was pushed to the bar, or immediately when skipped.
   */
  async recheckPermissionsOnFocus(): Promise<void> {
    if (this.disposed || !this.barWindow.isVisible || !this.barWindow.firstUseState.show) return
    try {
      this.barWindow.pushPermissionsReport(await this.permissionProbe.get({ force: true }))
    } catch (error) {
      console.warn('screen shell: focus permission re-check failed', error)
    }
  }

  /**
   * Handle the person returning to the primary Orsus window (bar `"Show in Orsus"`, `"Open conversation"`, Dock,
   * or Tray). The bar stays open until the person explicitly toggles CUA off or clicks close.
   * @param _options - Unused; kept for call-site compatibility.
   */
  primaryWindowShown(_options: { readonly forwardToHost?: boolean } = {}): void {
    if (this.disposed) return
    if (this.isRunning) {
      this.keepRunningBarOnScreen()
    }
  }

  /**
   * Bring back the bar of a running session after the primary Orsus window closes, hides, or minimizes, so the
   * session never ends up with no bar and no orb.
   */
  primaryWindowHidden(): void {
    if (this.isRunning) this.keepRunningBarOnScreen()
  }

  private keepRunningBarOnScreen(): void {
    if (!this.barWindow.isVisible) {
      this.barWindow.show()
      this.overlays.updateState(this.state)
    }
    this.syncTray()
  }

  /**
   * Toggle between the icon and the full bar without a Host change when hover alone caused the difference between
   * the explicit collapsed flag and what is on screen.
   * @returns Whether the toggle was handled here.
   */
  private toggleDockLocally(): boolean {
    if (this.barWindow.isCompact === this.barWindow.isOrbMode) return false
    if (this.barWindow.isCompact) this.barWindow.expandDock()
    else this.barWindow.collapseDock()
    return true
  }

  /** Toggle bar visibility from the system tray menu and inform the Host. */
  toggleBarFromTray(): void {
    if (this.disposed) return
    if (this.barWindow.isVisible && this.state.kind === 'finished') {
      // "Hide bar" is the person closing the result.
      this.applyLocalStop()
      this.forwardToHost({ type: 'screen.command', command: { action: 'hide' }, timestamp: this.now() })
    } else if (this.barWindow.isVisible && this.isRunning) {
      // A running bar collapses to its icon or opens from it; it never leaves the screen.
      if (this.toggleDockLocally()) return
      const action = this.barWindow.isCompact ? 'show' : 'hide'
      this.forwardToHost({ type: 'screen.command', command: { action }, timestamp: this.now() })
    } else if (this.barWindow.isVisible) {
      const restore = this.state.kind === 'ready'
      this.primaryWindowShown()
      if (restore) this.onRestoreMainWindow?.()
    } else {
      this.revealBar()
      this.stepAsideMainWindow()
      this.forwardToHost({ type: 'screen.command', command: { action: 'show' }, timestamp: this.now() })
    }
  }

  /** Request immediate stop of the active screen session from the system tray menu. */
  stopFromTray(): void {
    if (this.disposed) return
    if (this.forwardToHost({ type: 'screen.command', command: { action: 'stop' }, timestamp: this.now() })) {
      this.applyLocalStop()
      // A stopped run keeps its result on screen; the Orsus window comes back beside it.
      if (this.state.kind === 'finished') this.onRestoreMainWindow?.()
    }
  }

  /**
   * Run the cross-platform OS permission probe without triggering interactive prompts.
   * All callers share one in-flight probe and its short-lived result.
   * @param options - `force` bypasses the shared result cache.
   * @returns Structured permissions report for the active OS.
   */
  probePermissions(options: ScreenPermissionsProbeOptions = {}): Promise<ScreenPermissionsReport> {
    return this.permissionProbe.get(options)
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
    this.stopHostTimer()
    this.state = { kind: 'idle' }
    this.shortcuts.dispose()
    this.barWindow.dispose()
    this.overlays.dispose()
    this.syncTray()
  }

  private recordTiming(label: string, startedAtNs: bigint): void {
    const durationMs = Number(process.hrtime.bigint() - startedAtNs) / 1_000_000
    this.onTiming?.({ label, durationMs })
    console.info(`[orsus-timing] ${label} ${durationMs.toFixed(3)}ms`)
  }

  private async answerPermissionsQuery(
    query: Extract<HostToDesktopScreenMessage, { readonly type: 'screen.permissions.query' }>,
  ): Promise<void> {
    if (query.prompt !== undefined) {
      await promptScreenPermission(query.prompt, this.permissionsDeps)
      this.permissionProbe.invalidate()
    } else if (query.openSettings !== undefined) {
      await this.openPermissionSettings(query.openSettings)
    }
    const report = await this.permissionProbe.get()
    if (this.disposed) return
    this.barWindow.pushPermissionsReport(report)
    this.forwardToHost({
      type: 'screen.permissions.status',
      ...(query.requestId === undefined ? {} : { requestId: query.requestId }),
      report,
    })
  }

  private syncTray(): void {
    const active = this.isActive
    if (active !== this.lastActive) {
      this.lastActive = active
      try {
        this.onActiveChange?.(active)
      } catch (error) {
        console.error('screen shell: active listener failed', error)
      }
    }
    try {
      this.onTraySessionChange?.({
        active: !this.disposed && this.state.kind !== 'idle',
        barVisible: !this.disposed && this.barWindow.isVisible && !this.barWindow.isCompact,
      })
    } catch (error) {
      console.error('screen shell: tray listener failed', error)
    }
    if (this.onStatusChange === undefined) return
    const status = this.status()
    const key = JSON.stringify(status)
    if (key === this.lastStatusKey) return
    this.lastStatusKey = key
    try {
      this.onStatusChange(status)
    } catch (error) {
      console.error('screen shell: status listener failed', error)
    }
  }

  /** Stop keeps a running session's result until the person closes it; a waiting or finished bar closes. */
  private applyLocalStop(): void {
    if (this.state.kind === 'ready' || this.state.kind === 'idle' || this.state.kind === 'finished') {
      this.state = { kind: 'idle' }
      this.shortcuts.updateScreenState('idle')
      this.barWindow.setState({ kind: 'idle' }, { barVisible: false, orbMode: false })
      this.overlays.updateState({ kind: 'idle' })
      this.syncTray()
      this.onRestoreMainWindow?.()
      return
    }
    const stopped: ScreenState = { kind: 'finished', outcome: 'stopped' }
    this.state = stopped
    this.shortcuts.updateScreenState('finished')
    this.barWindow.setState(stopped, { barVisible: true, orbMode: false })
    this.overlays.updateState(stopped)
    this.syncTray()
  }

  private revealBar(sessionId?: string): void {
    const focusInput = this.state.kind === 'idle'
      || this.state.kind === 'finished'
      || this.state.kind === 'ready'
      || this.state.kind === 'teaching'
    if (this.state.kind === 'idle' || this.state.kind === 'finished') {
      this.state = { kind: 'ready' }
      this.shortcuts.updateScreenState('ready')
      this.barWindow.setState({ kind: 'ready' }, {
        ...(sessionId === undefined ? {} : { sessionId }),
        barVisible: true,
        orbMode: false,
        focusInput: true,
      })
      this.syncTray()
    } else {
      this.barWindow.setState(this.state, {
        ...(sessionId === undefined ? {} : { sessionId }),
        barVisible: true,
        orbMode: false,
        focusInput,
      })
      this.barWindow.show({ focusInput })
    }
    // The person asked for the bar, so it stays open until the pointer has visited it.
    this.barWindow.expandDock()
  }

  /**
   * Hide the bar without ending the session while the permission sheet is open.
   * @returns `true` when the dismissal was kept local to the bar.
   */
  private holdSetupSession(): boolean {
    if (this.state.kind !== 'ready' || !this.barWindow.firstUseState.show) return false
    this.barWindow.hide()
    this.overlays.updateState({ kind: 'idle' })
    this.syncTray()
    return true
  }

  private async probeBarPermissions(options: ScreenPermissionsProbeOptions = {}): Promise<ScreenPermissionsReport> {
    let report: ScreenPermissionsReport
    try {
      report = await this.probePermissions(options)
    } catch (error) {
      if (!this.disposed && !this.barWindow.firstUseState.show) this.barWindow.showFirstUseAgain()
      throw error
    }
    if (this.disposed) return report
    const pending = this.waitingForPermissions
    this.waitingForPermissions = false
    const missing = report.status === 'unavailable' || report.permissions.some(
      entry => entry.required && entry.status !== 'granted' && entry.status !== 'not-required',
    )
    if (missing && !this.barWindow.firstUseState.show) {
      this.barWindow.showFirstUseAgain()
    } else if (pending && this.state.kind === 'ready' && this.barWindow.isVisible && !this.needsSetup) {
      this.stepAsideMainWindow()
      this.overlays.updateState(this.state)
    }
    return report
  }

  private get needsSetup(): boolean {
    return this.waitingForPermissions || this.barWindow.firstUseState.show
  }

  /** Whether the bar is checking or requesting permissions over the workspace. */
  get isShowingSetup(): boolean {
    return this.barWindow.isVisible && this.needsSetup
      && (this.state.kind === 'ready' || this.state.kind === 'idle')
  }

  private stepAsideMainWindow(): void {
    if (!this.barWindow.isVisible || this.isShowingSetup) return
    try {
      this.onStepAsideMainWindow?.()
    } catch (error) {
      console.error('screen shell: step-aside main window listener failed', error)
    }
  }

  /**
   * A Host has started. It has no screen session of an earlier one, and it gets what was asked while it started.
   */
  hostReady(): void {
    if (this.disposed) return
    this.stopHostTimer()
    if (this.isActive && this.state.kind !== 'ready') this.applyLocalStop()
    for (const { message, since } of this.waitingForHost.splice(0)) {
      if (this.now() - since <= HOST_WAIT_MS) this.forwardToHost(message)
      else this.pushNotice('open-failed', message)
    }
  }

  private pushNotice(code: string, message: DesktopToHostScreenMessage): void {
    this.barWindow.pushVoiceEvent({ kind: 'error', code, message: code,
      ...(message.type === 'screen.command' && message.command.action === 'send' ? { text: message.command.text } : {}) })
  }

  /** A request for the agent waits for a starting Host; anything else is reported as not done. */
  private forwardToHost(message: DesktopToHostScreenMessage): boolean {
    try {
      if (this.sendToHost(message) !== false) return true
    } catch (error) {
      console.error('screen shell: failed forwarding message to Host', error)
    }
    if (message.type !== 'screen.shortcut' && message.type !== 'screen.command') return false
    if (message.type === 'screen.command' && (message.command.action === 'approve' || message.command.action === 'deny')) {
      this.pushNotice('review-unavailable', message)
      return false
    }
    const asksForAgent = message.type === 'screen.shortcut'
      ? message.id === 'toggle-bar'
      : ['open', 'show', 'send', 'newTask'].includes(message.command.action)
    if (!asksForAgent) {
      const stopping = message.type === 'screen.shortcut' || message.command.action === 'stop'
      if (stopping && !this.barWindow.isVisible) this.barWindow.show()
      if (stopping) this.pushNotice('stop-failed', message)
      else {
        this.pushNotice('host-starting', message)
        this.awaitHost()
      }
      return false
    }
    this.waitingForHost.push({ message, since: this.now() })
    if (this.waitingForHost.length > HOST_WAIT_QUEUE) this.waitingForHost.shift()
    // The sentence stands for itself; the instruction returns to the text field only if it cannot be sent later.
    this.barWindow.pushVoiceEvent({ kind: 'error', code: 'host-starting', message: 'host-starting' })
    this.awaitHost()
    return false
  }

  private awaitHost(): void {
    this.hostTimer ??= setTimeout(() => {
      this.hostTimer = undefined
      const waiting = this.waitingForHost.splice(0)
      // A typed instruction goes back to the text field with the sentence.
      const typed = waiting.find(({ message }) => message.type === 'screen.command' && message.command.action === 'send')
      this.pushNotice('host-missing', typed?.message ?? { type: 'screen.command', command: { action: 'show' }, timestamp: this.now() })
    }, HOST_WAIT_MS)
    this.hostTimer.unref()
  }

  private stopHostTimer(): void {
    clearTimeout(this.hostTimer)
    this.hostTimer = undefined
  }
}
