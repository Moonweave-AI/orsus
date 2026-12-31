/** Coordinates global shortcuts, reconciled screen bar/overlay windows, permission probes, onboarding, and voice relay. */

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
  ScreenStepAside,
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
  readonly stopShortcutStatus: ScreenShortcutRegistrationStatus
  readonly escapeRegistered: boolean
  readonly stopRegistered: boolean
  readonly watchdogActive: boolean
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

/** Session states in which the agent is on this computer; their bar and border always exist and stay visible. */
const RUNNING_KINDS: ReadonlySet<ScreenState['kind']> = new Set(['working', 'paused', 'review', 'teaching'])

/** Default slow watchdog cadence in milliseconds. */
export const DEFAULT_SCREEN_WATCHDOG_INTERVAL_MS = 1_000

const REVIEW_DECISION_ACTIONS: ReadonlySet<string> = new Set(['approve', 'deny', 'answerQuestion'])
const AGENT_REQUEST_ACTIONS: ReadonlySet<string> = new Set([
  'open',
  'show',
  'send',
  'newTask',
  'prepareSpeech',
  'cancelSpeechPreparation',
  'continueNow',
  'askAgain',
])

/** Structured timing sample emitted when `ORSUS_DESKTOP_TIMINGS=1` is active. */
export interface DesktopScreenTimingEntry {
  readonly label: string
  readonly durationMs: number
}

/** Timer primitives used by the window watchdog; tests may inject fake timers. */
export interface DesktopScreenWatchdogTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const DEFAULT_WATCHDOG_TIMERS: DesktopScreenWatchdogTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms)
    handle.unref()
    return handle
  },
  clearInterval: (handle) => {
    clearInterval(handle as ReturnType<typeof setInterval>)
  },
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
  /** Optional initial running-session stop accelerator (defaults to `CommandOrControl+Alt+Period`). */
  readonly stopAccelerator?: string
  /** Optional layout geometry overrides for the floating screen bar. */
  readonly barLayout?: ScreenBarLayoutConfigInput
  /** Hover docking timing overrides for the floating screen bar. */
  readonly barDock?: ScreenBarDockConfigInput
  /** Timer functions for hover docking; tests inject fake timers. */
  readonly barDockTimers?: ScreenBarDockTimers
  /** Window watchdog interval in milliseconds; defaults to {@link DEFAULT_SCREEN_WATCHDOG_INTERVAL_MS}. */
  readonly watchdogIntervalMs?: number
  /** Timer functions for the window watchdog; defaults to an unref'd `setInterval`. */
  readonly watchdogTimers?: DesktopScreenWatchdogTimers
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
  /** Put text from an answer on the system clipboard. */
  readonly copyText?: (text: string) => Promise<void>
  /** Open a validated web or mail address from an answer outside Orsus. */
  readonly openLink?: (url: string) => Promise<void>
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
  readonly onProtectWindows?: (stepAside: ScreenStepAside) => void
  /** Synchronize tray screen-session controls when session activity or bar visibility changes. */
  readonly onTraySessionChange?: (session: DesktopTrayScreenSession) => void
  /** Receives every change of the status shown inside the Orsus window. */
  readonly onStatusChange?: (status: DesktopScreenStatus) => void
  /** Receives global stop shortcut registration or conflict updates. */
  readonly onStopShortcutStatusChange?: (status: ScreenShortcutRegistrationStatus) => void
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
 * Enforces one reconciliation rule as the sole owner of bar and overlay visibility,
 * backed by window event hooks and a slow watchdog that runs while the bar belongs on screen.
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
  private readonly onProtectWindows: ((stepAside: ScreenStepAside) => void) | undefined
  private readonly onTraySessionChange: ((session: DesktopTrayScreenSession) => void) | undefined
  private readonly onStatusChange: ((status: DesktopScreenStatus) => void) | undefined
  private lastStatusKey: string | undefined
  private readonly timingsEnabled: boolean
  private readonly onTiming: ((entry: DesktopScreenTimingEntry) => void) | undefined
  private readonly watchdogIntervalMs: number
  private readonly watchdogTimers: DesktopScreenWatchdogTimers
  private watchdogTimer: unknown
  private reconciling = false
  private state: ScreenState = { kind: 'idle' }
  private barDesiredVisible = false
  private lastActive = false
  private disposed = false
  private waitingForPermissions: boolean
  private pendingSettingsRecheck = false
  /** Requests made while the Host was starting, sent once it is ready. */
  private readonly waitingForHost: { readonly message: DesktopToHostScreenMessage; readonly since: number }[] = []
  /** Unconfirmed stop command queued when a local stop could not reach the Host immediately. */
  private pendingStop: { readonly message: DesktopToHostScreenMessage; readonly since: number } | undefined
  /** Ends the "starting" sentence when no Host comes. */
  private hostTimer: ReturnType<typeof setTimeout> | undefined

  /** @param options - Preload paths, host message forwarders, and optional testing facades. */
  constructor(options: DesktopScreenShellOptions) {
    this.waitingForPermissions = options.firstUseCompleted === true
    const watchdogMs = options.watchdogIntervalMs ?? DEFAULT_SCREEN_WATCHDOG_INTERVAL_MS
    if (!Number.isFinite(watchdogMs) || watchdogMs <= 0) {
      throw new Error('screen shell: watchdogIntervalMs must be a positive finite number')
    }
    this.watchdogIntervalMs = Math.round(watchdogMs)
    this.watchdogTimers = options.watchdogTimers ?? DEFAULT_WATCHDOG_TIMERS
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
      onWindowAnomaly: () => {
        if (!this.reconciling) this.reconcile({ force: true })
      },
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.createBarWindow === undefined ? {} : { createWindow: options.createBarWindow }),
      ...(options.screenFacade === undefined ? {} : { screenFacade: options.screenFacade }),
      ...(options.ipcMainFacade === undefined ? {} : { ipcMainFacade: options.ipcMainFacade }),
      now: this.now,
      onCommand: (message) => {
        this.handleBarCommand(message)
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
      ...(options.copyText === undefined ? {} : { copyText: options.copyText }),
      ...(options.openLink === undefined ? {} : { openLink: options.openLink }),
      ...(options.permissionsPollIntervalMs === undefined ? {} : { permissionsPollIntervalMs: options.permissionsPollIntervalMs }),
      ...(options.firstUseCompleted === undefined ? {} : { firstUseCompleted: options.firstUseCompleted }),
      onFirstUseChange: (next) => {
        if (!this.disposed) {
          if (this.state.kind === 'ready' && this.barDesiredVisible && next.completed && !next.show) {
            this.reconcile()
            this.stepAsideMainWindow()
          } else {
            this.reconcile()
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
      onDisplayChange: () => {
        if (!this.reconciling) this.reconcile({ force: true })
      },
      onWindowAnomaly: () => {
        if (!this.reconciling) this.reconcile({ force: true })
      },
    })

    this.shortcuts = new ScreenGlobalShortcuts({
      ...(options.accelerator === undefined ? {} : { accelerator: options.accelerator }),
      ...(options.stopAccelerator === undefined ? {} : { stopAccelerator: options.stopAccelerator }),
      ...(options.shortcutBackend === undefined ? {} : { backend: options.shortcutBackend }),
      now: this.now,
      onShortcut: (message) => {
        if (message.id === 'toggle-bar' && this.barWindow.isVisible) {
          if (this.toggleDockLocally()) return
          const focusableState = this.state.kind === 'ready' || this.state.kind === 'teaching' || this.state.kind === 'review'
          if (focusableState && !this.barWindow.isOrbMode && !this.barWindow.isFocused()) {
            this.barWindow.setOrbMode(false)
            this.barWindow.expandDock()
            this.reconcile({ focusInput: true })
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
      onStopShortcut: () => {
        this.stopFromTray()
      },
      onStatusChange: (status) => {
        this.forwardToHost({ type: 'screen.shortcut.status', status })
      },
      ...(options.onStopShortcutStatusChange === undefined
        ? {}
        : { onStopStatusChange: options.onStopShortcutStatusChange }),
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
   * Reconfigure the running-scoped global stop shortcut accelerator.
   * @param accelerator - Electron accelerator string (for example `CommandOrControl+Alt+Period`).
   * @returns Registration status or conflict reason.
   */
  configureStopShortcut(accelerator: string): ScreenShortcutRegistrationStatus {
    const status = this.shortcuts.configureStop(accelerator)
    this.syncTray()
    return status
  }

  /**
   * Check whether `candidate` is one of the shell's per-display overlay windows.
   * @param candidate - Window instance inspected by Windows capture protection.
   * @returns `true` when `candidate` is an owned overlay window.
   */
  isOverlayWindow(candidate: unknown): boolean {
    return !this.disposed && this.overlays.ownsWindow(candidate)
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
        const wasBarVisible = this.barWindow.isVisible
        const closingReadyBar = (previousKind === 'ready' || previousKind === 'finished')
          && message.state.kind === 'idle' && wasBarVisible
        // Ignore stale finished broadcasts arriving after the user already returned to Orsus.
        if (primaryVisible && previousKind === 'idle' && message.state.kind === 'finished') {
          break
        }
        if (message.state.kind === 'finished' || message.state.kind === 'idle') {
          this.pendingStop = undefined
        }
        const startingFreshFromIdle = previousKind === 'idle'
          && message.state.kind !== 'idle'
          && message.state.kind !== 'finished'
        const nextRunning = RUNNING_KINDS.has(message.state.kind)
        let effectiveOrbMode = message.orbMode
        if (nextRunning) {
          this.barDesiredVisible = true
          if (message.state.kind === 'review') {
            effectiveOrbMode = false
          } else if (effectiveOrbMode === undefined && message.barVisible === false) {
            effectiveOrbMode = true
          }
        } else if (message.state.kind === 'ready' || message.state.kind === 'finished') {
          effectiveOrbMode = false
          if (message.barVisible !== undefined) {
            this.barDesiredVisible = message.barVisible
          } else if (previousKind === 'idle' || RUNNING_KINDS.has(previousKind)) {
            this.barDesiredVisible = true
          }
        } else {
          this.barDesiredVisible = false
          effectiveOrbMode = false
        }
        this.state = message.state
        this.barWindow.applyStateMetadata(message.state, {
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
          ...(message.displayId === undefined ? {} : { displayId: message.displayId }),
          ...(effectiveOrbMode === undefined ? {} : { orbMode: effectiveOrbMode }),
          ...(message.agentName === undefined ? {} : { agentName: message.agentName }),
          ...(message.stopHint === undefined ? {} : { stopHint: message.stopHint }),
          ...(message.shortcutLabel === undefined ? {} : { shortcutLabel: message.shortcutLabel }),
          ...(message.voiceProvider === undefined ? {} : { voiceProvider: message.voiceProvider }),
          ...(message.speechReadiness === undefined ? {} : { speechReadiness: message.speechReadiness }),
          ...(message.live === undefined ? {} : { live: message.live }),
        })
        this.overlays.setTargetMetadata(message.displayId, message.agentName)
        this.reconcile({
          focusInput: message.state.kind === 'ready' && !wasBarVisible && this.barDesiredVisible,
        })
        if (startingFreshFromIdle && this.barDesiredVisible) {
          this.stepAsideMainWindow()
        } else if (closingReadyBar && !primaryVisible) {
          this.onRestoreMainWindow?.()
        }
        break
      }
      case 'screen.voice':
        this.barWindow.pushVoiceEvent(message.event)
        break
      case 'screen.reply':
        this.barWindow.pushReply(message.sessionId, message.reply)
        break
      case 'screen.protect-windows':
        if (message.stepAside === 'done') {
          this.barWindow.inputWasSent()
          break
        }
        if (message.stepAside !== 'none') this.barWindow.letInputThrough()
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
          if (RUNNING_KINDS.has(message.state.kind)) {
            this.barDesiredVisible = true
          } else if (message.state.kind === 'idle') {
            this.barDesiredVisible = false
          }
          this.barWindow.applyStateMetadata(message.state)
        }
        if (this.isRunning || (this.state.kind === 'ready' && this.barDesiredVisible && !this.needsSetup)) {
          this.overlays.recordActivity(message.activity)
        }
        this.reconcile()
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
   * Reveals the bar window through {@link reconcile} so the person immediately sees the onboarding sheet.
   * @returns Updated first-use state (`{ completed, show: true }`).
   */
  showFirstUseAgain(): ScreenBarFirstUseState {
    if (!this.disposed) this.barDesiredVisible = true
    const next = this.barWindow.showFirstUseAgain()
    if (!this.disposed) this.reconcile()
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
   * Never stops an active or running session: a running bar is expanded and revealed in place.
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
   * Open the OS System Settings pane for one full-screen permission kind.
   * @param kind - Target permission identifier.
   * @returns Whether the OS accepted the Settings deep link.
   */
  async openPermissionSettings(kind: ScreenPermissionKind): Promise<boolean> {
    this.pendingSettingsRecheck = true
    const opened = await openScreenPermissionSettings(kind, this.permissionsDeps)
    this.permissionProbe.invalidate()
    return opened
  }

  /**
   * Re-check permissions once when Orsus or the bar regains focus after opening System Settings or while setup/polling
   * is visible, so a grant made in OS Settings shows without a manual re-check.
   * @returns Resolves after the report was pushed to the bar, or immediately when skipped.
   */
  async recheckPermissionsOnFocus(): Promise<void> {
    if (this.disposed || !this.barWindow.isVisible) return
    if (!this.barWindow.firstUseState.show && !this.barWindow.isPollingPermissions && !this.pendingSettingsRecheck) return
    this.pendingSettingsRecheck = false
    try {
      this.barWindow.pushPermissionsReport(await this.permissionProbe.get({ force: true }))
    } catch (error) {
      console.warn('screen shell: focus permission re-check failed', error)
    }
  }

  /**
   * Re-assert bar and overlay state when the person returns to or focuses the primary Orsus window.
   * @param _options - Unused; kept for call-site compatibility.
   */
  primaryWindowShown(_options: { readonly forwardToHost?: boolean } = {}): void {
    if (this.disposed) return
    this.reconcile({ force: true })
  }

  /**
   * Re-assert bar and overlay state when the primary Orsus window closes to the tray, hides, or minimizes.
   */
  primaryWindowHidden(): void {
    if (this.disposed) return
    this.reconcile({ force: true })
  }

  /**
   * Re-assert and reposition bar and overlay windows after system sleep/resume or screen unlock.
   */
  powerResumed(): void {
    if (this.disposed) return
    this.reconcile({ force: true })
  }

  /**
   * Transition an interrupted running screen session to `finished(failed)` when the Host exits or restarts,
   * keeping the bar visible with the failure state and removing the active border.
   */
  hostLost(): void {
    if (this.disposed) return
    this.pendingStop = undefined
    if (this.isRunning) {
      const failed: ScreenState = { kind: 'finished', outcome: 'failed' }
      this.state = failed
      this.barDesiredVisible = true
      this.barWindow.applyStateMetadata(failed, { orbMode: false })
      this.reconcile({ force: true })
      return
    }
    this.reconcile({ force: true })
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

  /** Toggle bar visibility or collapse/expand from the system tray menu and inform the Host. */
  toggleBarFromTray(): void {
    if (this.disposed) return
    if (this.barWindow.isVisible && this.state.kind === 'finished') {
      // "Hide bar" is the person closing the result.
      this.applyLocalStop(false)
      this.forwardToHost({ type: 'screen.command', command: { action: 'hide' }, timestamp: this.now() })
    } else if (this.isRunning) {
      // A running bar collapses to its icon or opens from it; it never leaves the screen.
      if (!this.barWindow.isVisible) {
        this.reconcile({ force: true })
        return
      }
      if (this.toggleDockLocally()) return
      const action = this.barWindow.isCompact ? 'show' : 'hide'
      this.forwardToHost({ type: 'screen.command', command: { action }, timestamp: this.now() })
    } else if (this.barWindow.isVisible) {
      const restore = this.state.kind === 'ready'
      this.barDesiredVisible = false
      this.reconcile()
      if (restore) this.onRestoreMainWindow?.()
    } else {
      this.revealBar()
      this.stepAsideMainWindow()
      this.forwardToHost({ type: 'screen.command', command: { action: 'show' }, timestamp: this.now() })
    }
  }

  /**
   * Stop the active screen session locally at once (from tray, global stop shortcut, or desktop IPC) and confirm
   * with the Host, queueing a retry for {@link hostReady} with a `stop-failed` notice when the Host does not answer.
   */
  stopFromTray(): void {
    if (this.disposed) return
    this.performStop({
      message: { type: 'screen.command', command: { action: 'stop' }, timestamp: this.now() },
      restoreMainWindowWhenFinished: true,
    })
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
   * Read the live status of shortcuts, bar window, watchdog, and per-display overlays.
   * @returns Immutable diagnostic inspection record.
   */
  inspect(): DesktopScreenShellInspection {
    const liveBar = this.barWindow.browserWindow
    const barCreated = liveBar !== undefined && !liveBar.isDestroyed()
    return {
      shortcutStatus: this.shortcuts.status,
      stopShortcutStatus: this.shortcuts.stopStatus,
      escapeRegistered: this.shortcuts.isEscapeRegistered,
      stopRegistered: this.shortcuts.isStopRegistered,
      watchdogActive: this.watchdogTimer !== undefined,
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

  /** Dispose global shortcuts, the watchdog timer, the bar window, and all per-display overlay windows. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.syncWatchdog(false)
    this.stopHostTimer()
    this.pendingStop = undefined
    this.state = { kind: 'idle' }
    this.barDesiredVisible = false
    this.shortcuts.dispose()
    this.barWindow.dispose()
    this.overlays.dispose()
    this.syncTray()
  }

  /**
   * Single reconciliation rule owning every show/hide/recreate/topmost transition of the bar and per-display overlays:
   * - `running` (`working`, `paused`, `review`, `teaching`): bar and target overlay exist, unminimized, visible, topmost;
   *   running shortcuts active.
   * - `ready` / `finished`: bar visible until closed by the person; no border (except explicit ready marks outside setup).
   * - `idle`: bar and overlays hidden (unless first-use onboarding was explicitly opened from Settings).
   *
   * The 1 s watchdog runs as long as the bar belongs on screen, so another program that covers or hides it does so
   * for a moment only.
   */
  private reconcile(options: { readonly force?: boolean; readonly focusInput?: boolean } = {}): void {
    if (this.disposed) return
    this.reconciling = true
    try {
      const running = this.isRunning
      this.shortcuts.updateScreenState(this.state.kind)

      const showBar = this.wantsBar
      this.syncWatchdog(showBar)

      const overlayState: ScreenState = running
        ? this.state
        : (this.state.kind === 'ready' && showBar && !this.needsSetup ? this.state : { kind: 'idle' })

      // Overlays first, bar last so the bar always stacks above the full-display overlay.
      this.overlays.ensure(overlayState, { ...(options.force === true ? { force: true } : {}) })
      this.barWindow.ensure({
        visible: showBar,
        ...(options.force === true ? { force: true } : {}),
        ...(options.focusInput === true ? { focusInput: true } : {}),
      })
      this.syncTray()
    } finally {
      this.reconciling = false
    }
  }

  /** Whether the bar belongs on screen now; only the person's own close or hide makes this false after a task. */
  private get wantsBar(): boolean {
    return this.isRunning
      || ((this.state.kind === 'ready' || this.state.kind === 'finished') && this.barDesiredVisible)
      || (this.state.kind === 'idle' && this.barDesiredVisible && this.barWindow.firstUseState.show)
  }

  private syncWatchdog(wanted: boolean): void {
    if (wanted && !this.disposed) {
      if (this.watchdogTimer === undefined) {
        this.watchdogTimer = this.watchdogTimers.setInterval(() => {
          if (!this.disposed && this.wantsBar && !this.reconciling) {
            // A bar with the keyboard is already in front; raising it again would cover the input method's list.
            this.reconcile({ force: !this.barWindow.isFocused() })
          }
        }, this.watchdogIntervalMs)
      }
      return
    }
    if (this.watchdogTimer !== undefined) {
      this.watchdogTimers.clearInterval(this.watchdogTimer)
      this.watchdogTimer = undefined
    }
  }

  private handleBarCommand(
    message: Extract<DesktopToHostScreenMessage, { readonly type: 'screen.command' }>,
  ): void {
    const action: string = message.command.action
    if (message.command.action === 'openConversation') {
      this.primaryWindowShown({ forwardToHost: false })
      // Restore the primary window now. Only the Host acknowledgement selects a conversation.
      if (this.forwardToHost(message)) this.onOpenConversation?.()
      else this.onOpenConversation?.(message.command.sessionId)
      return
    }
    if (message.command.action === 'stop') {
      this.performStop({ message, restoreMainWindowWhenFinished: false })
      return
    }
    if (message.command.action === 'hide') {
      if (this.holdSetupSession()) {
        // The permission sheet was dismissed: keep the session resumable instead of closing it.
        return
      }
      if (this.state.kind === 'ready' || this.state.kind === 'finished' || this.state.kind === 'idle') {
        this.applyLocalStop(false)
        this.forwardToHost(message)
        return
      }
      // In running states, hiding collapses to orb (review stays expanded) and never hides the bar or border.
      if (this.state.kind !== 'review') {
        this.barWindow.setOrbMode(true)
      }
      this.reconcile()
      this.forwardToHost(message)
      return
    }
    if (action === 'show') {
      this.barDesiredVisible = true
      this.barWindow.setOrbMode(false)
      this.barWindow.expandDock()
      this.reconcile()
      this.forwardToHost(message)
      return
    }
    this.reconcile()
    this.forwardToHost(message)
  }

  private performStop(options: {
    readonly message: Extract<DesktopToHostScreenMessage, { readonly type: 'screen.command' }>
    readonly restoreMainWindowWhenFinished: boolean
  }): void {
    const wasRunning = this.isRunning
    const sessionId = this.barWindow.snapshot().sessionId
    const sent = this.trySendToHost(options.message)
    this.applyLocalStop(options.restoreMainWindowWhenFinished)
    if (!sent && wasRunning) {
      this.pendingStop = { message: options.message, since: this.now() }
      this.barWindow.pushVoiceEvent({
        kind: 'error',
        code: 'stop-failed',
        message: 'stop-failed',
        ...(sessionId === undefined ? {} : { sessionId }),
      })
    } else if (sent) {
      this.pendingStop = undefined
    }
  }

  private trySendToHost(message: DesktopToHostScreenMessage): boolean {
    try {
      return this.sendToHost(message) !== false
    } catch (error) {
      console.error('screen shell: failed forwarding message to Host', error)
      return false
    }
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
  private applyLocalStop(restoreMainWindowWhenFinished: boolean): void {
    if (this.state.kind === 'ready' || this.state.kind === 'idle' || this.state.kind === 'finished') {
      this.state = { kind: 'idle' }
      this.barDesiredVisible = false
      this.barWindow.applyStateMetadata({ kind: 'idle' }, { orbMode: false })
      this.reconcile()
      this.onRestoreMainWindow?.()
      return
    }
    const stopped: ScreenState = { kind: 'finished', outcome: 'stopped' }
    this.state = stopped
    this.barDesiredVisible = true
    this.barWindow.applyStateMetadata(stopped, { orbMode: false })
    this.reconcile()
    // A stopped run from tray or global shortcut keeps its result on screen and brings Orsus back beside it.
    if (restoreMainWindowWhenFinished) {
      this.onRestoreMainWindow?.()
    }
  }

  private revealBar(sessionId?: string): void {
    const focusInput = this.state.kind === 'idle'
      || this.state.kind === 'finished'
      || this.state.kind === 'ready'
      || this.state.kind === 'teaching'
    this.barDesiredVisible = true
    if (this.state.kind === 'idle' || this.state.kind === 'finished') {
      this.state = { kind: 'ready' }
      this.barWindow.applyStateMetadata({ kind: 'ready' }, {
        ...(sessionId === undefined ? {} : { sessionId }),
        orbMode: false,
      })
      this.reconcile({ force: true, focusInput: true })
    } else {
      this.barWindow.applyStateMetadata(this.state, {
        ...(sessionId === undefined ? {} : { sessionId }),
        orbMode: false,
      })
      this.reconcile({ force: true, focusInput })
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
    this.barDesiredVisible = false
    this.reconcile()
    return true
  }

  private async probeBarPermissions(options: ScreenPermissionsProbeOptions = {}): Promise<ScreenPermissionsReport> {
    let report: ScreenPermissionsReport
    try {
      report = await this.probePermissions(options)
    } catch (error) {
      if (!this.disposed && !this.barWindow.firstUseState.show) {
        this.barWindow.showFirstUseAgain()
        this.reconcile()
      }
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
      this.reconcile()
    } else if (pending && this.state.kind === 'ready' && this.barWindow.isVisible && !this.needsSetup) {
      this.reconcile()
      this.stepAsideMainWindow()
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
   * A Host has started. Confirm any pending local stop and forward requests queued while it started.
   */
  hostReady(): void {
    if (this.disposed) return
    this.stopHostTimer()
    if (this.pendingStop !== undefined) {
      const pending = this.pendingStop
      this.pendingStop = undefined
      if (this.now() - pending.since <= HOST_WAIT_MS) {
        this.trySendToHost(pending.message)
      }
    }
    if (this.isActive && this.state.kind !== 'ready') this.applyLocalStop(false)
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
    if (this.trySendToHost(message)) return true
    if (message.type !== 'screen.shortcut' && message.type !== 'screen.command') return false
    if (message.type === 'screen.command' && REVIEW_DECISION_ACTIONS.has(message.command.action)) {
      this.pushNotice('review-unavailable', message)
      return false
    }
    const asksForAgent = message.type === 'screen.shortcut'
      ? message.id === 'toggle-bar'
      : AGENT_REQUEST_ACTIONS.has(message.command.action)
    if (!asksForAgent) {
      const stopping = message.type === 'screen.shortcut' || message.command.action === 'stop'
      if (stopping) {
        this.barDesiredVisible = true
        this.reconcile()
        this.pushNotice('stop-failed', message)
      } else {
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
