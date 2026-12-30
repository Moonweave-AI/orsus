/**
 * Keeps Orsus's windows out of agent screen captures on Windows: per-display overlay windows stay
 * excluded from capture permanently so borders never leak or flicker, while the Screen Bar and
 * primary workspace window are protected during transient capture holds and released afterwards
 * so the person can screenshot them with Snipping Tool.
 */

/** The window operations protection needs. */
export interface ProtectableWindow {
  isDestroyed(): boolean
  setContentProtection(enabled: boolean): void
  on(event: 'show' | 'restore', listener: () => void): unknown
}

/** Transient hold duration in milliseconds covering one frame capture before releasing non-overlay protection. */
export const DEFAULT_SCREEN_PROTECTION_HOLD_MS = 2_000

/** Options for {@link ScreenWindowProtection}. */
export interface ScreenWindowProtectionOptions {
  /** Every window this process has open. */
  readonly windows: () => readonly ProtectableWindow[]
  /** The primary workspace window, which is only protected during transient capture holds. */
  readonly mainWindow?: () => ProtectableWindow | undefined
  /** Predicate identifying windows (such as per-display overlays) whose capture protection must never be released. */
  readonly keep?: (window: ProtectableWindow) => boolean
  /** Milliseconds transient protection lasts after the latest capture request; defaults to {@link DEFAULT_SCREEN_PROTECTION_HOLD_MS}. */
  readonly holdMs?: number
}

/** Transient and permanent capture protection of this process's windows on Windows. */
export class ScreenWindowProtection {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly holdMs: number

  /** @param options - Window accessors, permanent-keep predicate, and capture hold duration. */
  constructor(private readonly options: ScreenWindowProtectionOptions) {
    this.holdMs = options.holdMs ?? DEFAULT_SCREEN_PROTECTION_HOLD_MS
  }

  /** Protect all open windows transiently for at least one capture duration, then release non-kept windows. */
  request(): void {
    this.hold()
    for (const window of this.options.windows()) {
      this.apply(window, true)
    }
  }

  /**
   * Reconcile capture protection across all open windows, keeping permanent overlay protection and active holds.
   * @param _active - Whether a screen session is active.
   */
  setActive(_active: boolean): void {
    for (const window of this.options.windows()) {
      this.apply(window, this.wantedFor(window))
    }
  }

  /**
   * Windows drops the protection of some windows when they are hidden and shown again, so it is
   * re-applied on return whenever a capture hold or permanent overlay protection applies.
   * @param window - A window this process just created.
   */
  windowCreated(window: ProtectableWindow): void {
    const again = (): void => {
      if (this.wantedFor(window)) this.apply(window, true)
    }
    window.on('show', again)
    window.on('restore', again)
    again()
  }

  /** Stop any pending hold timer and clear capture protection on non-kept windows. */
  dispose(): void {
    const hadHold = this.timer !== undefined
    clearTimeout(this.timer)
    this.timer = undefined
    if (hadHold) {
      for (const window of this.options.windows()) {
        if (!this.wantedFor(window)) this.apply(window, false)
      }
    }
  }

  private isKept(window: ProtectableWindow): boolean {
    return this.options.keep?.(window) === true
  }

  private wantedFor(window: ProtectableWindow): boolean {
    return this.timer !== undefined || this.isKept(window)
  }

  private hold(): void {
    clearTimeout(this.timer)
    const timer = setTimeout(() => {
      this.timer = undefined
      for (const window of this.options.windows()) {
        this.apply(window, this.isKept(window))
      }
    }, this.holdMs)
    timer.unref()
    this.timer = timer
  }

  private apply(window: ProtectableWindow, enabled: boolean): void {
    if (!window.isDestroyed()) window.setContentProtection(enabled)
  }
}
