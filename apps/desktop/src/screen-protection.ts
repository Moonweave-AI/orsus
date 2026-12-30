/**
 * Keeps Orsus's windows out of agent screen captures on Windows transiently during capture,
 * where only the process that owns a window may set its capture protection. Protection is
 * automatically released right after each capture hold expires so the user can always
 * screenshot the Screen Bar and workspace window with Snipping Tool.
 */

/** The window operations protection needs. */
export interface ProtectableWindow {
  isDestroyed(): boolean
  setContentProtection(enabled: boolean): void
  on(event: 'show' | 'restore', listener: () => void): unknown
}

/** Transient hold duration in milliseconds covering one frame capture before releasing protection. */
const DEFAULT_HOLD_MS = 300

/** Options for {@link ScreenWindowProtection}. */
export interface ScreenWindowProtectionOptions {
  /** Every window this process has open. */
  readonly windows: () => readonly ProtectableWindow[]
  /** The primary workspace window, which is only protected during transient capture holds. */
  readonly mainWindow: () => ProtectableWindow | undefined
  /** Milliseconds protection lasts after the latest capture request. */
  readonly holdMs?: number
}

/** Transient capture protection of this process's windows during an active agent frame capture. */
export class ScreenWindowProtection {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly holdMs: number

  /** @param options - Window accessors and how long one capture hold lasts. */
  constructor(private readonly options: ScreenWindowProtectionOptions) {
    this.holdMs = options.holdMs ?? DEFAULT_HOLD_MS
  }

  /** Protect all open windows (including `mainWindow`) transiently for one capture frame, then release. */
  request(): void {
    this.hold()
    for (const window of this.options.windows()) {
      this.apply(window, true)
    }
  }

  /**
   * Follow the screen session; protection is only applied during transient capture holds, never latched permanently.
   * @param _active - Whether a screen session is active.
   */
  setActive(_active: boolean): void {
    for (const window of this.options.windows()) {
      this.apply(window, this.wantedFor(window))
    }
  }

  /**
   * Windows drops the protection of some windows when they are hidden and shown again, so it is
   * re-applied on return only while a capture hold or active HUD protection is in effect.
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

  /** Stop any pending hold timer and clear capture protection on all windows. */
  dispose(): void {
    const hadHold = this.timer !== undefined
    clearTimeout(this.timer)
    this.timer = undefined
    if (hadHold) {
      for (const window of this.options.windows()) {
        this.apply(window, false)
      }
    }
  }

  private wantedFor(_window: ProtectableWindow): boolean {
    return this.timer !== undefined
  }

  private hold(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      for (const window of this.options.windows()) {
        if (!this.wantedFor(window)) this.apply(window, false)
      }
    }, this.holdMs)
  }

  private apply(window: ProtectableWindow, enabled: boolean): void {
    if (!window.isDestroyed()) window.setContentProtection(enabled)
  }
}
