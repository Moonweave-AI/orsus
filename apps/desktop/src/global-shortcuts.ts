/** Global full-screen shortcut registration with strict Escape/Stop scoping and conflict reporting. */

import { globalShortcut } from 'electron'
import type {
  ScreenSessionStateKind,
  ScreenShortcutMessage,
  ScreenShortcutRegistrationStatus,
} from './host-protocol.ts'

/** Default configurable accelerator that opens or toggles the full-screen bar. */
export const DEFAULT_SCREEN_SHORTCUT_ACCELERATOR = 'Control+Alt+Space'

/** Default configurable global stop accelerator registered while a screen session is running. */
export const DEFAULT_SCREEN_STOP_ACCELERATOR = 'CommandOrControl+Alt+Period'

/** Global stop-chord key registered exclusively while a screen session is in `working` state. */
export const SCREEN_ESCAPE_ACCELERATOR = 'Escape'

/** Minimal Electron `globalShortcut` contract injected for deterministic unit testing. */
export interface GlobalShortcutBackend {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
  isRegistered(accelerator: string): boolean
}

/** Configuration and collaborators for {@link ScreenGlobalShortcuts}. */
export interface ScreenGlobalShortcutsOptions {
  /** Initial configurable bar toggle accelerator (defaults to {@link DEFAULT_SCREEN_SHORTCUT_ACCELERATOR}). */
  readonly accelerator?: string
  /** Initial configurable running-session stop accelerator (defaults to {@link DEFAULT_SCREEN_STOP_ACCELERATOR}). */
  readonly stopAccelerator?: string
  /** Electron `globalShortcut` facade; defaults to Electron's module export. */
  readonly backend?: GlobalShortcutBackend
  /** Clock used to timestamp forwarded shortcut presses; defaults to `Date.now`. */
  readonly now?: () => number
  /** Receives typed `screen.shortcut` messages to forward over the Host protocol. */
  readonly onShortcut: (message: ScreenShortcutMessage) => void
  /** Invoked when the running-scoped global stop accelerator is pressed. */
  readonly onStopShortcut?: () => void
  /** Receives toggle shortcut registration status updates, including conflicts for Settings. */
  readonly onStatusChange?: (status: ScreenShortcutRegistrationStatus) => void
  /** Receives running-scoped global stop shortcut registration status updates, including conflicts. */
  readonly onStopStatusChange?: (status: ScreenShortcutRegistrationStatus) => void
}

function assertNever(value: never): never {
  throw new Error(`screen global shortcuts: unexpected state ${String(value)}`)
}

function shouldRegisterEscape(state: ScreenSessionStateKind): boolean {
  switch (state) {
    case 'working':
      return true
    case 'idle':
    case 'ready':
    case 'teaching':
    case 'paused':
    case 'review':
    case 'finished':
      return false
    default:
      return assertNever(state)
  }
}

function shouldRegisterStop(state: ScreenSessionStateKind): boolean {
  switch (state) {
    case 'working':
    case 'paused':
    case 'review':
    case 'teaching':
      return true
    case 'idle':
    case 'ready':
    case 'finished':
      return false
    default:
      return assertNever(state)
  }
}

/**
 * Manages Electron global shortcut registration for full-screen computer use.
 * Registers the configurable bar toggle at app ready without silently falling back on conflicts,
 * registers the configurable global stop accelerator across all running states (`working`, `paused`, `review`, `teaching`),
 * and scopes global `Escape` strictly to active `working` state.
 */
export class ScreenGlobalShortcuts {
  private readonly backend: GlobalShortcutBackend
  private readonly now: () => number
  private readonly onShortcut: (message: ScreenShortcutMessage) => void
  private readonly onStopShortcut: (() => void) | undefined
  private readonly onStatusChange: ((status: ScreenShortcutRegistrationStatus) => void) | undefined
  private readonly onStopStatusChange: ((status: ScreenShortcutRegistrationStatus) => void) | undefined
  private configuredAccelerator: string
  private registeredToggleAccelerator: string | undefined
  private configuredStopAccelerator: string
  private registeredStopAccelerator: string | undefined
  private stopEnabled = true
  private escapeRegistered = false
  private screenState: ScreenSessionStateKind = 'idle'
  private currentStatus: ScreenShortcutRegistrationStatus
  private currentStopStatus: ScreenShortcutRegistrationStatus
  private disposed = false

  /** @param options - Accelerators, backend facade, clock, and host/local stop callbacks. */
  constructor(options: ScreenGlobalShortcutsOptions) {
    this.backend = options.backend ?? globalShortcut
    this.now = options.now ?? (() => Date.now())
    this.onShortcut = options.onShortcut
    this.onStopShortcut = options.onStopShortcut
    this.onStatusChange = options.onStatusChange
    this.onStopStatusChange = options.onStopStatusChange
    this.configuredAccelerator = options.accelerator ?? DEFAULT_SCREEN_SHORTCUT_ACCELERATOR
    this.configuredStopAccelerator = options.stopAccelerator ?? DEFAULT_SCREEN_STOP_ACCELERATOR
    this.currentStatus = {
      accelerator: this.configuredAccelerator,
      registered: false,
      conflict: true,
      reason: 'not-registered',
    }
    this.currentStopStatus = {
      accelerator: this.configuredStopAccelerator,
      registered: false,
      conflict: false,
    }
  }

  /** Latest registration status for the configurable toggle shortcut. */
  get status(): ScreenShortcutRegistrationStatus { return this.currentStatus }

  /** Latest registration status for the configurable running-scoped stop shortcut. */
  get stopStatus(): ScreenShortcutRegistrationStatus { return this.currentStopStatus }

  /** Whether global `Escape` is currently registered. */
  get isEscapeRegistered(): boolean { return this.escapeRegistered }

  /** Whether the configurable global stop shortcut is currently registered. */
  get isStopRegistered(): boolean {
    return this.registeredStopAccelerator !== undefined && this.backend.isRegistered(this.registeredStopAccelerator)
  }

  /** Configured global stop accelerator string, or `undefined` while disabled. */
  get activeStopAccelerator(): string | undefined {
    return this.registeredStopAccelerator
  }

  /** Current screen session state tracked for Escape and Stop scoping. */
  get state(): ScreenSessionStateKind { return this.screenState }

  /**
   * Register the initial configured toggle shortcut once the app is ready.
   * Safe to call once; subsequent calls return the current registration status.
   * @returns Registration success or conflict details for Settings.
   */
  start(): ScreenShortcutRegistrationStatus {
    if (this.disposed) return this.currentStatus
    if (this.registeredToggleAccelerator !== undefined && this.backend.isRegistered(this.registeredToggleAccelerator)) {
      return this.currentStatus
    }
    return this.configure(this.configuredAccelerator)
  }

  /**
   * Replace the full-screen toggle shortcut at runtime.
   * Keeps the existing binding if the requested accelerator is unavailable.
   * @param accelerator - Electron accelerator string requested by Settings or the Host.
   * @returns Structured registration status reporting either success or the conflict reason.
   */
  configure(accelerator: string): ScreenShortcutRegistrationStatus {
    const requested = accelerator.trim()
    if (this.disposed) {
      return this.publishStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: 'shortcut manager is disposed',
      })
    }
    if (requested.length === 0 || /^esc(?:ape)?$/iu.test(requested)) {
      return this.publishStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: requested.length === 0 ? 'accelerator must not be empty' : 'Escape is reserved for stopping screen control',
      })
    }
    if (this.stopEnabled && requested.toLowerCase() === this.configuredStopAccelerator.toLowerCase()) {
      return this.publishStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: 'accelerator is already configured for stopping screen control',
      })
    }
    if (this.registeredToggleAccelerator === requested && this.backend.isRegistered(requested)) {
      return this.publishStatus({ accelerator: requested, registered: true, conflict: false })
    }
    try {
      const ok = this.backend.register(requested, () => {
        if (this.disposed || this.registeredToggleAccelerator !== requested) return
        this.emitShortcut({
          type: 'screen.shortcut',
          id: 'toggle-bar',
          accelerator: requested,
          timestamp: this.now(),
        })
      })
      if (!ok) {
        return this.publishStatus({
          accelerator: requested,
          registered: false,
          conflict: true,
          reason: 'shortcut is already registered by another application',
        })
      }
      if (this.registeredToggleAccelerator !== requested) this.unregisterToggle()
      this.configuredAccelerator = requested
      this.registeredToggleAccelerator = requested
      return this.publishStatus({ accelerator: requested, registered: true, conflict: false })
    } catch (error) {
      return this.publishStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * Replace the running-scoped global stop shortcut at runtime.
   * When a session is running, registers the new accelerator immediately and reports conflicts without falling back;
   * when idle, ready, or finished, stores the validated accelerator to register on the next running transition.
   * @param accelerator - Electron accelerator string for stopping a running screen session.
   * @returns Structured registration status reporting success, standby, or conflict reason.
   */
  configureStop(accelerator: string): ScreenShortcutRegistrationStatus {
    const requested = accelerator.trim()
    if (this.disposed) {
      return this.publishStopStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: 'shortcut manager is disposed',
      })
    }
    if (requested.length === 0 || /^esc(?:ape)?$/iu.test(requested)) {
      return this.publishStopStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: requested.length === 0 ? 'accelerator must not be empty' : 'Escape is already registered while working',
      })
    }
    if (this.registeredToggleAccelerator !== undefined
      && requested.toLowerCase() === this.registeredToggleAccelerator.toLowerCase()) {
      return this.publishStopStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason: 'accelerator is already registered for toggling the bar',
      })
    }
    this.stopEnabled = true
    if (!shouldRegisterStop(this.screenState)) {
      this.configuredStopAccelerator = requested
      return this.publishStopStatus({ accelerator: requested, registered: false, conflict: false })
    }
    if (this.registeredStopAccelerator === requested && this.backend.isRegistered(requested)) {
      return this.publishStopStatus({ accelerator: requested, registered: true, conflict: false })
    }
    return this.registerStopAccelerator(requested)
  }

  /**
   * Disable the configurable global stop shortcut until the next {@link configureStop}.
   * @returns Standby status with `registered: false, conflict: false`.
   */
  disableStop(): ScreenShortcutRegistrationStatus {
    this.stopEnabled = false
    this.unregisterStop()
    return this.publishStopStatus({ accelerator: this.configuredStopAccelerator, registered: false, conflict: false })
  }

  /**
   * Synchronize global `Escape` and running-scoped global Stop shortcut registration with the session state.
   * Registers `Escape` only while `state === 'working'`, registers the global Stop shortcut across all running
   * states (`working`, `paused`, `review`, `teaching`), and unregisters each immediately outside its scope.
   * @param state - Latest screen session state kind.
   * @returns Whether global `Escape` is registered after the transition.
   */
  updateScreenState(state: ScreenSessionStateKind): boolean {
    this.screenState = state
    if (this.disposed || !shouldRegisterStop(state) || !this.stopEnabled) {
      if (this.registeredStopAccelerator !== undefined) {
        this.unregisterStop()
        this.publishStopStatus({ accelerator: this.configuredStopAccelerator, registered: false, conflict: false })
      }
    } else if (this.registeredStopAccelerator !== this.configuredStopAccelerator
      || !this.backend.isRegistered(this.configuredStopAccelerator)) {
      this.registerStopAccelerator(this.configuredStopAccelerator)
    }

    if (this.disposed || !shouldRegisterEscape(state)) {
      this.unregisterEscape()
      return false
    }
    if (this.escapeRegistered && this.backend.isRegistered(SCREEN_ESCAPE_ACCELERATOR)) return true
    try {
      const ok = this.backend.register(SCREEN_ESCAPE_ACCELERATOR, () => {
        if (this.disposed || !this.escapeRegistered || this.screenState !== 'working') return
        this.emitShortcut({
          type: 'screen.shortcut',
          id: 'escape',
          accelerator: SCREEN_ESCAPE_ACCELERATOR,
          timestamp: this.now(),
        })
      })
      this.escapeRegistered = ok
    } catch (error) {
      this.escapeRegistered = false
      console.warn('screen global shortcuts: failed to register Escape', error)
    }
    return this.escapeRegistered
  }

  /** Unregister every global shortcut owned by this instance; safe to call repeatedly. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.screenState = 'idle'
    this.unregisterEscape()
    this.unregisterStop()
    this.unregisterToggle()
  }

  /**
   * Release the toggle shortcut until the next {@link configure}; the system gives the keys back to other apps.
   * @returns status without a registration or a conflict.
   */
  disable(): ScreenShortcutRegistrationStatus {
    this.unregisterToggle()
    return this.publishStatus({ accelerator: this.configuredAccelerator, registered: false, conflict: false })
  }

  private registerStopAccelerator(requested: string): ScreenShortcutRegistrationStatus {
    try {
      const ok = this.backend.register(requested, () => {
        if (this.disposed || this.registeredStopAccelerator !== requested || !shouldRegisterStop(this.screenState)) return
        this.emitStopShortcut()
      })
      if (!ok) {
        console.warn(`screen global shortcuts: could not register stop shortcut ${requested}`)
        return this.publishStopStatus({
          accelerator: requested,
          registered: false,
          conflict: true,
          reason: 'shortcut is already registered by another application',
        })
      }
      if (this.registeredStopAccelerator !== undefined && this.registeredStopAccelerator !== requested) {
        this.unregisterStop()
      }
      this.configuredStopAccelerator = requested
      this.registeredStopAccelerator = requested
      return this.publishStopStatus({ accelerator: requested, registered: true, conflict: false })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.warn(`screen global shortcuts: failed to register stop shortcut ${requested}`, error)
      return this.publishStopStatus({
        accelerator: requested,
        registered: false,
        conflict: true,
        reason,
      })
    }
  }

  private unregisterToggle(): void {
    const previous = this.registeredToggleAccelerator
    this.registeredToggleAccelerator = undefined
    if (previous === undefined) return
    try {
      this.backend.unregister(previous)
    } catch (error) {
      console.warn(`screen global shortcuts: failed to unregister ${previous}`, error)
    }
  }

  private unregisterStop(): void {
    const previous = this.registeredStopAccelerator
    this.registeredStopAccelerator = undefined
    if (previous === undefined) return
    try {
      this.backend.unregister(previous)
    } catch (error) {
      console.warn(`screen global shortcuts: failed to unregister stop shortcut ${previous}`, error)
    }
  }

  private unregisterEscape(): void {
    if (!this.escapeRegistered) return
    this.escapeRegistered = false
    try {
      this.backend.unregister(SCREEN_ESCAPE_ACCELERATOR)
    } catch (error) {
      console.warn('screen global shortcuts: failed to unregister Escape', error)
    }
  }

  private emitShortcut(message: ScreenShortcutMessage): void {
    try {
      this.onShortcut(message)
    } catch (error) {
      console.error('screen global shortcuts: shortcut listener failed', error)
    }
  }

  private emitStopShortcut(): void {
    try {
      this.onStopShortcut?.()
    } catch (error) {
      console.error('screen global shortcuts: stop shortcut listener failed', error)
    }
  }

  private publishStatus(status: ScreenShortcutRegistrationStatus): ScreenShortcutRegistrationStatus {
    this.currentStatus = status
    try {
      this.onStatusChange?.(status)
    } catch (error) {
      console.error('screen global shortcuts: status listener failed', error)
    }
    return status
  }

  private publishStopStatus(status: ScreenShortcutRegistrationStatus): ScreenShortcutRegistrationStatus {
    this.currentStopStatus = status
    try {
      this.onStopStatusChange?.(status)
    } catch (error) {
      console.error('screen global shortcuts: stop status listener failed', error)
    }
    return status
  }
}
