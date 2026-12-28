/**
 * Keeps Orsus's own windows out of screen pictures on Windows, where only the process that owns a window may set its
 * capture protection. The Host asks for it before a picture that would otherwise contain one.
 */

/** The window operations protection needs. */
export interface ProtectableWindow {
  isDestroyed(): boolean
  setContentProtection(enabled: boolean): void
  on(event: 'show' | 'restore', listener: () => void): unknown
}

/** How long after the latest request the main window stays out of screen pictures. */
const DEFAULT_HOLD_MS = 120_000

/** Options for {@link ScreenWindowProtection}. */
export interface ScreenWindowProtectionOptions {
  /** Every window this process has open. */
  readonly windows: () => readonly ProtectableWindow[]
  /** The workspace window, which becomes visible to screen recorders again once no picture is asked for. */
  readonly mainWindow: () => ProtectableWindow | undefined
  /** Milliseconds protection lasts after the latest request. */
  readonly holdMs?: number
}

/** Capture protection of this process's windows while the agent takes pictures or works on the screen. */
export class ScreenWindowProtection {
  private active = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly holdMs: number

  /** @param options - Window accessors and how long one request lasts. */
  constructor(private readonly options: ScreenWindowProtectionOptions) {
    this.holdMs = options.holdMs ?? DEFAULT_HOLD_MS
  }

  /** Protect every window now, because the Host is about to take a picture. */
  request(): void {
    this.hold()
    for (const window of this.options.windows()) this.apply(window, true)
  }

  /**
   * Follow the screen session: the main window is protected while one is active.
   * @param active - Whether a screen session is active.
   */
  setActive(active: boolean): void {
    this.active = active
    const main = this.options.mainWindow()
    if (main !== undefined && this.wanted) this.apply(main, true)
    else if (main !== undefined) this.apply(main, false)
  }

  /**
   * Windows drops the protection of some windows when they are hidden and shown again, so it is set on every return.
   * @param window - A window this process just created.
   */
  windowCreated(window: ProtectableWindow): void {
    const again = (): void => { if (this.wanted) this.apply(window, true) }
    window.on('show', again)
    window.on('restore', again)
    again()
  }

  /** Stop the pending release. */
  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private get wanted(): boolean {
    return this.active || this.timer !== undefined
  }

  private hold(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      const main = this.options.mainWindow()
      if (!this.active && main !== undefined) this.apply(main, false)
    }, this.holdMs)
  }

  private apply(window: ProtectableWindow, enabled: boolean): void {
    if (!window.isDestroyed()) window.setContentProtection(enabled)
  }
}
