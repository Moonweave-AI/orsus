/**
 * Hover docking for the floating screen bar: while the bar may dock, it rests as a small icon and opens to the
 * full bar only while the pointer is on it.
 */

import type { ScreenOverlayBounds } from './host-protocol.ts'

/** Validated timing of hover docking, in milliseconds. */
export interface ScreenBarDockConfig {
  /** Interval between pointer position reads while docking is possible. */
  readonly pollMs: number
  /** Time the pointer rests on the icon before the bar opens. */
  readonly expandDelayMs: number
  /** Time the pointer stays off the open bar before it docks. */
  readonly collapseDelayMs: number
  /** Time after an agent pointer action during which hovering the icon does not open the bar. */
  readonly agentQuietMs: number
}

/** Optional overrides supplied to {@link resolveScreenBarDockConfig}. */
export type ScreenBarDockConfigInput = Partial<ScreenBarDockConfig>

/** Default hover docking timing. */
export const DEFAULT_SCREEN_BAR_DOCK_CONFIG: ScreenBarDockConfig = {
  pollMs: 100,
  expandDelayMs: 150,
  collapseDelayMs: 900,
  agentQuietMs: 1200,
}

function assertDockMs(value: number, name: keyof ScreenBarDockConfig, min: number): number {
  if (!Number.isFinite(value) || value < min || value > 10_000) {
    throw new Error(`screen bar dock: ${name} must be a finite number from ${String(min)} to 10000 ms`)
  }
  return Math.round(value)
}

/**
 * Resolve and validate hover docking timing.
 * @param input - Optional timing overrides.
 * @returns Validated complete timing; `pollMs` is at least 16 ms, the delays at least 0 ms.
 */
export function resolveScreenBarDockConfig(input: ScreenBarDockConfigInput = {}): ScreenBarDockConfig {
  return {
    pollMs: assertDockMs(input.pollMs ?? DEFAULT_SCREEN_BAR_DOCK_CONFIG.pollMs, 'pollMs', 16),
    expandDelayMs: assertDockMs(input.expandDelayMs ?? DEFAULT_SCREEN_BAR_DOCK_CONFIG.expandDelayMs, 'expandDelayMs', 0),
    collapseDelayMs: assertDockMs(input.collapseDelayMs ?? DEFAULT_SCREEN_BAR_DOCK_CONFIG.collapseDelayMs, 'collapseDelayMs', 0),
    agentQuietMs: assertDockMs(input.agentQuietMs ?? DEFAULT_SCREEN_BAR_DOCK_CONFIG.agentQuietMs, 'agentQuietMs', 0),
  }
}

/** Timer functions used by {@link ScreenBarDock}; tests inject fake timers. */
export interface ScreenBarDockTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Construction options for {@link ScreenBarDock}. */
export interface ScreenBarDockOptions {
  readonly config: ScreenBarDockConfig
  /** Reads the pointer in screen coordinates; without it the bar docks only when collapsed explicitly. */
  readonly cursorPoint?: () => { readonly x: number; readonly y: number }
  /** Current bar window bounds in screen coordinates. */
  readonly bounds: () => ScreenOverlayBounds
  readonly now: () => number
  readonly timers?: ScreenBarDockTimers
  /** Called after a pointer-driven change of {@link ScreenBarDock.docked}. */
  readonly onChange: () => void
}

const DEFAULT_TIMERS: ScreenBarDockTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => { clearInterval(handle as ReturnType<typeof setInterval>) },
}

function contains(bounds: ScreenOverlayBounds, point: { readonly x: number; readonly y: number }): boolean {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width
    && point.y >= bounds.y && point.y < bounds.y + bounds.height
}

/** Side of the icon window's top right corner, which holds the icon's Stop button. */
const STOP_CORNER = 24

/** Whether the pointer is on the icon's Stop button; opening the bar there would take the button away. */
function onStopCorner(bounds: ScreenOverlayBounds, point: { readonly x: number; readonly y: number }): boolean {
  return point.x >= bounds.x + bounds.width - STOP_CORNER && point.y < bounds.y + STOP_CORNER
}

/**
 * Decides whether the bar rests as its icon. The owner calls {@link update} whenever eligibility or the explicit
 * collapsed flag changes and re-lays out the window when {@link docked} changes. Pointer reads run only while the
 * bar is eligible and a pointer source exists.
 */
export class ScreenBarDock {
  private readonly config: ScreenBarDockConfig
  private readonly cursorPoint: (() => { readonly x: number; readonly y: number }) | undefined
  private readonly bounds: () => ScreenOverlayBounds
  private readonly now: () => number
  private readonly timers: ScreenBarDockTimers
  private readonly onChange: () => void
  private timer: unknown
  private eligible = false
  private isDocked = false
  private held = false
  /** Latest explicit collapsed flag from {@link update}. */
  private collapsed = false
  /** Hover may open the bar only after the pointer has been seen off the icon. */
  private armed = true
  /** An explicitly opened bar stays open until the pointer has entered it and left again. */
  private pinnedOpen = false
  private enteredWhileOpen = false
  private insideSince: number | undefined
  private outsideSince: number | undefined
  private lastAgentPointerAt = Number.NEGATIVE_INFINITY
  private disposed = false

  /** @param options - Timing, pointer source, window bounds, clock, timers, and change callback. */
  constructor(options: ScreenBarDockOptions) {
    this.config = options.config
    this.cursorPoint = options.cursorPoint
    this.bounds = options.bounds
    this.now = options.now
    this.timers = options.timers ?? DEFAULT_TIMERS
    this.onChange = options.onChange
  }

  /** Whether the bar currently rests as its icon. */
  get docked(): boolean { return this.eligible && this.isDocked }

  /** Whether pointer reads are running. */
  get isTracking(): boolean { return this.timer !== undefined }

  /**
   * Apply the bar's current eligibility and explicit collapsed flag.
   * @param eligible - Whether the bar may rest as its icon (visible, no review, no setup, and a dockable state).
   * @param collapsed - Whether the person or Host explicitly collapsed the bar.
   */
  update(eligible: boolean, collapsed: boolean): void {
    if (this.disposed) return
    const wasCollapsed = this.collapsed
    this.collapsed = collapsed
    if (!eligible) {
      this.eligible = false
      this.isDocked = false
      this.pinnedOpen = false
      this.stopTracking()
      return
    }
    if (!this.eligible) {
      this.eligible = true
      this.isDocked = collapsed
      this.armed = !collapsed
      this.pinnedOpen = false
      this.enteredWhileOpen = false
      this.insideSince = undefined
      this.outsideSince = undefined
      this.startTracking()
      return
    }
    if (collapsed && !wasCollapsed) this.dock()
    else if (!collapsed && wasCollapsed) this.expand()
  }

  /** Open the bar now and keep it open until the pointer has entered it and left again. */
  expand(): void {
    if (this.disposed || !this.eligible) return
    this.isDocked = false
    this.pinnedOpen = true
    this.enteredWhileOpen = false
    this.outsideSince = undefined
  }

  /** Rest the bar as its icon now; hovering opens it again only after the pointer has left the icon. */
  dock(): void {
    if (this.disposed || !this.eligible) return
    this.isDocked = true
    this.armed = false
    this.pinnedOpen = false
    this.insideSince = undefined
  }

  /**
   * Keep an open bar open while the person types, drags, or speaks into it.
   * @param held - Whether the bar has a draft, focused input, drag, or interim speech.
   */
  hold(held: boolean): void {
    this.held = held
    if (held) this.outsideSince = undefined
  }

  /** Record an agent pointer action; hovering the icon does not open the bar for `agentQuietMs`. */
  noteAgentPointer(): void {
    this.lastAgentPointerAt = this.now()
  }

  /** Stop pointer reads and ignore later calls. */
  dispose(): void {
    this.disposed = true
    this.stopTracking()
  }

  /** Read the pointer once and apply hover docking; the timer calls this every `pollMs`. */
  tick(): void {
    if (this.disposed || !this.eligible || this.cursorPoint === undefined) return
    let point: { readonly x: number; readonly y: number }
    try {
      point = this.cursorPoint()
    } catch (error) {
      // The pointer source can fail transiently (display reconfiguration); the next tick reads again.
      console.warn('screen bar dock: pointer read failed', error)
      return
    }
    const inside = contains(this.bounds(), point)
    const now = this.now()
    if (this.isDocked) {
      if (!inside) {
        this.armed = true
        this.insideSince = undefined
        return
      }
      if (!this.armed || onStopCorner(this.bounds(), point) || now - this.lastAgentPointerAt < this.config.agentQuietMs) {
        this.insideSince = undefined
        return
      }
      this.insideSince ??= now
      if (now - this.insideSince < this.config.expandDelayMs) return
      this.isDocked = false
      this.pinnedOpen = false
      this.enteredWhileOpen = true
      this.outsideSince = undefined
      this.notify()
      return
    }
    if (inside) {
      this.enteredWhileOpen = true
      this.outsideSince = undefined
      return
    }
    if (this.held || (this.pinnedOpen && !this.enteredWhileOpen)) {
      this.outsideSince = undefined
      return
    }
    this.outsideSince ??= now
    if (now - this.outsideSince < this.config.collapseDelayMs) return
    this.isDocked = true
    this.armed = true
    this.pinnedOpen = false
    this.insideSince = undefined
    this.notify()
  }

  private startTracking(): void {
    if (this.cursorPoint === undefined || this.timer !== undefined) return
    this.timer = this.timers.setInterval(() => { this.tick() }, this.config.pollMs)
  }

  private stopTracking(): void {
    if (this.timer === undefined) return
    this.timers.clearInterval(this.timer)
    this.timer = undefined
  }

  private notify(): void {
    try {
      this.onChange()
    } catch (error) {
      console.error('screen bar dock: change listener failed', error)
    }
  }
}
