/** Global full-screen shortcut registration with strict Escape scoping and conflict reporting. */

import { globalShortcut } from 'electron'
import type {
  ScreenSessionStateKind,
  ScreenShortcutMessage,
  ScreenShortcutRegistrationStatus,
} from './host-protocol.ts'

/** Default configurable accelerator that opens or toggles the full-screen bar. */
export const DEFAULT_SCREEN_SHORTCUT_ACCELERATOR = 'Control+Alt+Space'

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
  /** Initial configurable accelerator (defaults to {@link DEFAULT_SCREEN_SHORTCUT_ACCELERATOR}). */
  readonly accelerator?: string
  /** Electron `globalShortcut` facade; defaults to Electron's module export. */
  readonly backend?: GlobalShortcutBackend
  /** Clock used to timestamp forwarded shortcut presses; defaults to `Date.now`. */
  readonly now?: () => number
  /** Receives typed `screen.shortcut` messages to forward over the Host protocol. */
  readonly onShortcut: (message: ScreenShortcutMessage) => void
  /** Receives shortcut registration status updates, including conflicts for Settings. */
  readonly onStatusChange?: (status: ScreenShortcutRegistrationStatus) => void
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

/**
 * Manages Electron global shortcut registration for full-screen computer use.
 * Registers the configurable bar toggle at app ready without silently falling back on conflicts,
 * and scopes global `Escape` strictly to active `working` state.
 */
export class ScreenGlobalShortcuts {
  private readonly backend: GlobalShortcutBackend
  private readonly now: () => number
  private readonly onShortcut: (message: ScreenShortcutMessage) => void
  private readonly onStatusChange: ((status: ScreenShortcutRegistrationStatus) => void) | undefined
  private configuredAccelerator: string
  private registeredToggleAccelerator: string | undefined
  private escapeRegistered = false
  private screenState: ScreenSessionStateKind = 'idle'
  private currentStatus: ScreenShortcutRegistrationStatus
  private disposed = false

  /** @param options - Accelerator, backend facade, clock, and host-forwarding callbacks. */
  constructor(options: ScreenGlobalShortcutsOptions) {
    this.backend = options.backend ?? globalShortcut
    this.now = options.now ?? (() => Date.now())
    this.onShortcut = options.onShortcut
    this.onStatusChange = options.onStatusChange
    this.configuredAccelerator = options.accelerator ?? DEFAULT_SCREEN_SHORTCUT_ACCELERATOR
    this.currentStatus = {
      accelerator: this.configuredAccelerator,
      registered: false,
      conflict: true,
      reason: 'not-registered',
    }
  }

  /** Latest registration status for the configurable toggle shortcut. */
  get status(): ScreenShortcutRegistrationStatus { return this.currentStatus }

  /** Whether global `Escape` is currently registered. */
  get isEscapeRegistered(): boolean { return this.escapeRegistered }

  /** Current screen session state tracked for Escape scoping. */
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
   * Synchronize global `Escape` registration with the active screen session state.
   * Registers `Escape` only while `state === 'working'` and immediately unregisters it in every other state.
   * @param state - Latest screen session state kind.
   * @returns Whether global `Escape` is registered after the transition.
   */
  updateScreenState(state: ScreenSessionStateKind): boolean {
    this.screenState = state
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

  private publishStatus(status: ScreenShortcutRegistrationStatus): ScreenShortcutRegistrationStatus {
    this.currentStatus = status
    try {
      this.onStatusChange?.(status)
    } catch (error) {
      console.error('screen global shortcuts: status listener failed', error)
    }
    return status
  }
}
