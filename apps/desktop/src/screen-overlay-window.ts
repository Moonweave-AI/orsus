/** Per-display hidden click-through transparent overlay windows rendering cursor, labels, teach marks, and edge glow. */

import {
  BrowserWindow,
  screen,
  type BrowserWindowConstructorOptions,
} from 'electron'
import { driverDisplayToDip } from './screen-display-conversion.ts'
import type {
  ScreenMark,
  ScreenOverlayActivity,
  ScreenOverlayBounds,
  ScreenOverlayPoint,
  ScreenState,
} from './host-protocol.ts'
import {
  SCREEN_OVERLAY_HOST,
  SCREEN_OVERLAY_IPC,
  SCREEN_OVERLAY_URL,
  type ScreenOverlayUpdatePayload,
} from './screen-ipc.ts'
import type { ScreenDisplayFacade, ScreenDisplayInfo } from './screen-bar-window.ts'
import { ScreenWindowLevelController, type ScreenWindowLevel } from './screen-window-level.ts'
import { screenWindowTrace, type ScreenWindowTrace } from './screen-window-trace.ts'

/** Minimal `BrowserWindow` surface controlled by {@link ScreenOverlayWindowManager}. */
export interface ScreenOverlayBrowserWindowLike {
  readonly webContents: {
    send(channel: string, ...args: unknown[]): void
    setWindowOpenHandler(handler: (details: { readonly url: string }) => { readonly action: 'deny' }): void
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): unknown
    on(event: 'render-process-gone', listener: (event: unknown, details?: { readonly reason?: string }) => void): unknown
    on(event: 'unresponsive', listener: () => void): unknown
    isDestroyed?(): boolean
    isCrashed?(): boolean
  }
  showInactive(): void
  hide(): void
  restore?(): void
  moveTop?(): void
  destroy(): void
  isDestroyed(): boolean
  isVisible?(): boolean
  isMinimized?(): boolean
  on?(event: 'hide' | 'minimize' | 'closed', listener: () => void): unknown
  setBounds(bounds: ScreenOverlayBounds): void
  setIgnoreMouseEvents(ignore: boolean): void
  setAlwaysOnTop(flag: boolean, level?: ScreenWindowLevel): void
  setVisibleOnAllWorkspaces(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void
  setContentProtection(enable: boolean): void
  loadURL(url: string): Promise<void>
}

/** Inspection summary for one per-display overlay window. */
export interface ScreenOverlayWindowSnapshot {
  readonly displayId: number
  readonly visible: boolean
  readonly bounds: ScreenOverlayBounds
}

/** Options for constructing {@link ScreenOverlayWindowManager}. */
export interface ScreenOverlayWindowManagerOptions {
  /** Absolute path to the compiled `screen-overlay-preload.cjs` bundle. */
  readonly preloadPath: string
  /** Optional document URL override; defaults to {@link SCREEN_OVERLAY_URL}. */
  readonly documentUrl?: string
  /** Target platform; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Injectable window constructor factory; defaults to Electron's `BrowserWindow`. */
  readonly createWindow?: (options: BrowserWindowConstructorOptions) => ScreenOverlayBrowserWindowLike
  /** Injectable `screen` module facade; defaults to Electron's `screen`. */
  readonly screenFacade?: ScreenDisplayFacade
  /** Window trace sink; defaults to the process-wide trace enabled by `ORSUS_SCREEN_WINDOW_TRACE=1`. */
  readonly windowTrace?: ScreenWindowTrace
  /** Optional listener notified when a display is added, removed, or resized. */
  readonly onDisplayChange?: (change: { readonly kind: 'added' | 'removed' | 'metrics-changed'; readonly displayId: number }) => void
  /** Optional listener notified when an overlay window unexpectedly hides, minimizes, closes, or crashes. */
  readonly onWindowAnomaly?: () => void
}

/** Minimal linear gradient object returned by {@link ScreenOverlayCanvas2DContext.createLinearGradient}. */
export interface ScreenOverlayCanvasGradientLike {
  addColorStop(offset: number, color: string): void
}

/** Minimal 2D canvas drawing context required by {@link ScreenOverlayCanvasRenderer} (zero DOM lib dependency). */
export interface ScreenOverlayCanvas2DContext {
  fillStyle: string | ScreenOverlayCanvasGradientLike
  strokeStyle: string | ScreenOverlayCanvasGradientLike
  lineWidth: number
  lineJoin: 'miter' | 'round' | 'bevel'
  lineCap: 'butt' | 'round' | 'square'
  globalAlpha: number
  font: string
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end'
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom'
  clearRect(x: number, y: number, w: number, h: number): void
  save(): void
  restore(): void
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void
  fill(): void
  stroke(): void
  fillRect(x: number, y: number, w: number, h: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  measureText(text: string): { readonly width: number }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): ScreenOverlayCanvasGradientLike
}

/** Animation frame and viewport host driving {@link ScreenOverlayCanvasRenderer}. */
export interface ScreenOverlayAnimationHost {
  requestAnimationFrame(callback: (timestampMs: number) => void): number
  cancelAnimationFrame(handle: number): void
  now(): number
  reducedMotion(): boolean
  viewport(): { readonly width: number; readonly height: number; readonly scaleFactor: number }
  hidden?(): boolean
}

/** Tuning parameters for the 60 fps single-canvas overlay renderer. */
export interface ScreenOverlayRendererConfig {
  /** Cubic-eased cursor glide duration in milliseconds. */
  readonly glideDurationMs: number
  /** Click ripple expansion and fade duration in milliseconds. */
  readonly rippleDurationMs: number
  /** Starting radius of a click ripple in logical display points. */
  readonly rippleStartRadiusPx: number
  /** Ending radius of a click ripple in logical display points. */
  readonly rippleEndRadiusPx: number
  /** Maximum simultaneous click ripples retained to bound frame work. */
  readonly maxActiveRipples: number
  /** Inward edge-glow gradient depth in logical display points. */
  readonly glowDepthPx: number
  /** Perimeter border width of the screen-edge glow in logical display points. */
  readonly glowBorderWidthPx: number
  /** Sinusoidal edge-glow pulse period in milliseconds when motion is enabled. */
  readonly glowPulsePeriodMs: number
}

/** Default animation and visual parameters for {@link ScreenOverlayCanvasRenderer}. */
export const DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG: Readonly<ScreenOverlayRendererConfig> = Object.freeze({
  glideDurationMs: 180,
  rippleDurationMs: 420,
  rippleStartRadiusPx: 6,
  rippleEndRadiusPx: 32,
  maxActiveRipples: 6,
  glowDepthPx: 18,
  glowBorderWidthPx: 3,
  glowPulsePeriodMs: 1800,
})

/** Edge-glow RGB palette keyed to a full-screen session state. */
export interface ScreenOverlayEdgeGlowPalette {
  /** Semantic tone name (`accent`, `amber`, or `blue`). */
  readonly tone: 'accent' | 'amber' | 'blue'
  /** Primary RGB triple string (`"r, g, b"`). */
  readonly rgb: string
  /** Perimeter stroke alpha at peak pulse. */
  readonly borderAlpha: number
  /** Inner edge gradient peak alpha. */
  readonly glowAlpha: number
  /** Whether this state gently pulses when reduced motion is disabled. */
  readonly pulse: boolean
}

/** Runtime inspection metrics returned by {@link ScreenOverlayCanvasRenderer.stats}. */
export interface ScreenOverlayRenderStats {
  readonly frameCount: number
  readonly activeRipples: number
  readonly cursor: ScreenOverlayPoint | null
  readonly isAnimating: boolean
  readonly hasScheduledFrame: boolean
  readonly edgeGlowTone: ScreenOverlayEdgeGlowPalette['tone'] | null
  readonly reducedMotion: boolean
}

interface ActiveRipple {
  readonly x: number
  readonly y: number
  readonly startedAt: number
}

interface CursorGlide {
  readonly fromX: number
  readonly fromY: number
  readonly toX: number
  readonly toY: number
  readonly startedAt: number
}

interface CachedGlowGradients {
  readonly width: number
  readonly height: number
  readonly key: string
  readonly top: ScreenOverlayCanvasGradientLike
  readonly bottom: ScreenOverlayCanvasGradientLike
  readonly left: ScreenOverlayCanvasGradientLike
  readonly right: ScreenOverlayCanvasGradientLike
}

interface OverlayEntry {
  display: ScreenDisplayInfo
  window: ScreenOverlayBrowserWindowLike
  level: ScreenWindowLevelController
  visible: boolean
  rendererGone: boolean
  lastPayloadKey: string | undefined
}

const FONT_LABEL = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const FONT_BADGE = '700 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const AGENT_CURSOR_PALETTE = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899'] as const
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/u

/**
 * Resolve a deterministic `#RRGGBB` accent color for an agent's virtual cursor and name badge.
 * @param agentName - Display name of the operating agent (defaults to `'Orsus'`).
 * @param agentColor - Optional explicit `#RRGGBB` color override.
 * @returns Six-digit hex accent color string.
 */
export function resolveAgentCursorAccent(agentName?: string, agentColor?: string): string {
  if (agentColor !== undefined && HEX_COLOR_PATTERN.test(agentColor)) return agentColor
  const trimmed = agentName?.trim()
  if (trimmed === undefined || trimmed.length === 0 || trimmed === 'Orsus') return AGENT_CURSOR_PALETTE[0]
  let hash = 0
  for (let i = 0; i < trimmed.length; i += 1) {
    hash = ((hash * 31) + trimmed.charCodeAt(i)) >>> 0
  }
  return AGENT_CURSOR_PALETTE[hash % AGENT_CURSOR_PALETTE.length] ?? AGENT_CURSOR_PALETTE[0]
}

/**
 * Evaluate cubic ease-out (`1 - (1 - t)^3`) clamped to `[0, 1]`.
 * @param t - Normalized progress in `[0, 1]`.
 * @returns Smoothly decelerated interpolation factor in `[0, 1]`.
 */
export function cubicEaseOut(t: number): number {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t
  const inv = 1 - clamped
  return 1 - inv * inv * inv
}

/**
 * Map a full-screen session state kind to its screen-edge glow palette.
 * Accent while `working`, amber while `review`, blue while the person has control (`paused`) and while `teaching`
 * (subtle blue while `ready`),
 * and `null` when idle or finished.
 * @param kind - Active screen session state kind.
 * @returns Edge-glow palette, or `null` when the border should remain clear.
 */
export function resolveOverlayEdgeGlowColor(kind: ScreenState['kind']): ScreenOverlayEdgeGlowPalette | null {
  switch (kind) {
    case 'working':
      return { tone: 'accent', rgb: '99, 102, 241', borderAlpha: 0.86, glowAlpha: 0.24, pulse: true }
    case 'paused':
      // Blue means the person has control; nothing pulses while the agent stands still.
      return { tone: 'blue', rgb: '14, 165, 233', borderAlpha: 0.95, glowAlpha: 0.28, pulse: false }
    case 'review':
      return { tone: 'amber', rgb: '245, 158, 11', borderAlpha: 0.92, glowAlpha: 0.26, pulse: true }
    case 'teaching':
      return { tone: 'blue', rgb: '59, 130, 246', borderAlpha: 0.88, glowAlpha: 0.24, pulse: true }
    case 'ready':
      return { tone: 'blue', rgb: '59, 130, 246', borderAlpha: 0.42, glowAlpha: 0.1, pulse: false }
    case 'idle':
    case 'finished':
      return null
  }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return value < min ? min : value > max ? max : value
}

function traceRoundedRect(
  ctx: ScreenOverlayCanvas2DContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawContrastPill(
  ctx: ScreenOverlayCanvas2DContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
  innerStroke: string,
): void {
  traceRoundedRect(ctx, x, y, width, height, radius)
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.86)'
  ctx.lineWidth = 3.5
  ctx.stroke()
  ctx.fillStyle = fill
  ctx.fill()
  ctx.strokeStyle = innerStroke
  ctx.lineWidth = 1.15
  ctx.stroke()
}

function drawLeaderArrow(
  ctx: ScreenOverlayCanvas2DContext,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  color: string,
): void {
  const dx = toX - fromX
  const dy = toY - fromY
  const length = Math.hypot(dx, dy)
  if (length < 4) return
  const ux = dx / length
  const uy = dy / length
  const headLen = 7
  const headWidth = 4
  const baseX = toX - ux * headLen
  const baseY = toY - uy * headLen
  const px = -uy * headWidth
  const py = ux * headWidth

  // Dark contrast halo for legibility on light and dark wallpapers.
  ctx.beginPath()
  ctx.moveTo(fromX, fromY)
  ctx.lineTo(baseX, baseY)
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.8)'
  ctx.lineWidth = 4
  ctx.lineCap = 'round'
  ctx.stroke()

  ctx.beginPath()
  ctx.moveTo(fromX, fromY)
  ctx.lineTo(baseX, baseY)
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  ctx.stroke()

  ctx.beginPath()
  ctx.moveTo(toX, toY)
  ctx.lineTo(baseX + px, baseY + py)
  ctx.lineTo(baseX - px, baseY - py)
  ctx.closePath()
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.8)'
  ctx.lineWidth = 2
  ctx.lineJoin = 'round'
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
}

function normalizeMarkDimensions(mark: ScreenMark): { readonly width: number; readonly height: number } {
  const record = mark as ScreenMark & { readonly w?: number; readonly h?: number }
  const width = typeof mark.width === 'number' && Number.isFinite(mark.width)
    ? Math.max(0, mark.width)
    : typeof record.w === 'number' && Number.isFinite(record.w)
      ? Math.max(0, record.w)
      : 0
  const height = typeof mark.height === 'number' && Number.isFinite(mark.height)
    ? Math.max(0, mark.height)
    : typeof record.h === 'number' && Number.isFinite(record.h)
      ? Math.max(0, record.h)
      : 0
  return { width, height }
}

/** Activities that may arrive without a position of their own. */
const POSITIONLESS_KINDS: ReadonlySet<ScreenOverlayActivity['kind']> = new Set(['type', 'scroll', 'capture', 'idle', 'think', 'read'])

/** One pass of the line moving down what the agent reads. */
const READ_PERIOD_MS = 1800

/** Length of the screenshot viewfinder flash. */
const CAPTURE_FLASH_MS = 500

/**
 * Single-canvas 60 fps overlay renderer driving cursor glide, click ripples, dark-outlined labels,
 * numbered teach circles/arrows/callout badges, and state-keyed screen-edge glow.
 * Stops its `requestAnimationFrame` loop completely when idle, hidden, or settled under `prefers-reduced-motion`.
 */
export class ScreenOverlayCanvasRenderer {
  private capturedAt: number | null = null
  private readonly config: ScreenOverlayRendererConfig
  private current: ScreenOverlayUpdatePayload = {
    displayId: 0,
    scaleFactor: 1,
    state: { kind: 'idle' },
    activity: { kind: 'idle' },
  }
  private cursor: ScreenOverlayPoint | null = null
  private glide: CursorGlide | null = null
  private readonly ripples: ActiveRipple[] = []
  private cachedGlow: CachedGlowGradients | null = null
  private rafId: number | null = null
  private hidden = false
  private reducedMotionOverride: boolean | undefined
  private animating = false
  private framesRendered = 0
  private disposed = false

  /**
   * @param ctx - 2D canvas drawing context.
   * @param host - Animation frame scheduler, clock, viewport, and reduced-motion host.
   * @param config - Optional visual and animation timing overrides.
   */
  constructor(
    private readonly ctx: ScreenOverlayCanvas2DContext,
    private readonly host: ScreenOverlayAnimationHost,
    config: Partial<ScreenOverlayRendererConfig> = {},
  ) {
    this.config = { ...DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG, ...config }
    this.hidden = host.hidden?.() ?? false
  }

  /**
   * Apply a new overlay state/activity payload and batch drawing into the single animation loop.
   * @param payload - Compact state and activity update for this display.
   */
  applyUpdate(payload: ScreenOverlayUpdatePayload): void {
    if (this.disposed) return
    const now = this.host.now()
    const reduced = this.isReducedMotion()
    this.current = payload

    const point = payload.activity.point
    if (point === undefined) {
      this.cursor = null
      this.glide = null
    } else if (reduced || this.cursor === null) {
      this.cursor = { x: point.x, y: point.y }
      this.glide = null
    } else {
      const currentPos = this.sampleCursorPosition(now)
      const dist = Math.hypot(point.x - currentPos.x, point.y - currentPos.y)
      if (dist < 0.75) {
        this.cursor = { x: point.x, y: point.y }
        this.glide = null
      } else {
        this.cursor = currentPos
        this.glide = {
          fromX: currentPos.x,
          fromY: currentPos.y,
          toX: point.x,
          toY: point.y,
          startedAt: now,
        }
      }
    }

    if (payload.activity.kind === 'capture' && !reduced) this.capturedAt = now

    if (payload.activity.kind === 'click' && point !== undefined && !reduced) {
      this.ripples.push({ x: point.x, y: point.y, startedAt: now })
      while (this.ripples.length > this.config.maxActiveRipples) {
        this.ripples.shift()
      }
    } else if (reduced || payload.state.kind === 'idle' || payload.state.kind === 'finished') {
      this.ripples.length = 0
    }

    this.scheduleFrame()
  }

  /**
   * Update `prefers-reduced-motion` dynamically; enabling reduced motion snaps the cursor,
   * clears ripples, and paints a single static frame.
   * @param reduced - `true` when reduced motion is active.
   */
  setReducedMotion(reduced: boolean): void {
    if (this.disposed) return
    this.reducedMotionOverride = reduced
    if (reduced) {
      if (this.glide !== null) {
        this.cursor = { x: this.glide.toX, y: this.glide.toY }
        this.glide = null
      }
      this.ripples.length = 0
    }
    this.scheduleFrame()
  }

  /**
   * Toggle document visibility; hiding cancels any pending animation frame immediately (`0%` CPU).
   * @param hidden - `true` when the overlay window or document is hidden.
   */
  setHidden(hidden: boolean): void {
    if (this.disposed || this.hidden === hidden) return
    this.hidden = hidden
    if (hidden) {
      this.cancelScheduledFrame()
      this.animating = false
    } else {
      this.scheduleFrame()
    }
  }

  /**
   * Render one deterministic animation frame at `nowMs` and return whether another frame is required.
   * @param nowMs - Frame timestamp in milliseconds.
   * @returns `true` when continuous animation (glide, ripple, or pulsing glow) requires another frame.
   */
  renderFrame(nowMs: number): boolean {
    if (this.disposed) return false
    const { width, height, scaleFactor } = this.host.viewport()
    const dpr = Math.max(1, scaleFactor || this.current.scaleFactor || 1)
    const ctx = this.ctx
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const reduced = this.isReducedMotion()
    const glow = resolveOverlayEdgeGlowColor(this.current.state.kind)
    const activity = this.current.activity
    const marks = this.resolveMarks()

    const hasContent = glow !== null
      || activity.bounds !== undefined
      || marks.length > 0
      || this.cursor !== null
      || this.ripples.length > 0
      || this.capturedAt !== null

    // Reading indicator shows only while the agent has the screen.
    const reading = this.current.state.kind === 'working' && activity.kind === 'read'

    if (!hasContent) {
      this.framesRendered += 1
      this.animating = false
      return false
    }

    if (glow !== null) {
      this.drawEdgeGlow(ctx, width, height, glow, nowMs, reduced)
    }

    if (activity.bounds !== undefined) {
      this.drawTargetBounds(ctx, activity.bounds, glow)
    }

    if (marks.length > 0) {
      this.drawTeachMarks(ctx, width, height, marks)
    }

    const activeRipples = reduced ? false : this.drawRipples(ctx, nowMs)
    const flashing = !reduced && this.drawCaptureFlash(ctx, width, height, nowMs)

    if (reading) {
      const region = activity.bounds ?? { x: 0, y: 0, width, height }
      this.drawReading(ctx, region, resolveAgentCursorAccent(activity.agentName, activity.agentColor),
        reduced ? 0.5 : (nowMs % READ_PERIOD_MS) / READ_PERIOD_MS)
    }

    let moving = false
    if (this.cursor !== null) {
      if (this.glide !== null) {
        if (reduced) {
          this.cursor = { x: this.glide.toX, y: this.glide.toY }
          this.glide = null
        } else {
          const t = (nowMs - this.glide.startedAt) / this.config.glideDurationMs
          if (t >= 1) {
            this.cursor = { x: this.glide.toX, y: this.glide.toY }
            this.glide = null
          } else {
            const eased = cubicEaseOut(t)
            this.cursor = {
              x: this.glide.fromX + (this.glide.toX - this.glide.fromX) * eased,
              y: this.glide.fromY + (this.glide.toY - this.glide.fromY) * eased,
            }
            moving = true
          }
        }
      }
      const accent = resolveAgentCursorAccent(activity.agentName, activity.agentColor)
      const badgeName = activity.agentName !== undefined && activity.agentName.trim().length > 0
        ? activity.agentName.trim()
        : 'Orsus'
      this.drawActivityMark(ctx, this.cursor.x, this.cursor.y, accent, activity.kind, reduced ? 0 : (nowMs % 900) / 900)
      // While the person has control the agent's cursor fades, so the two pointers are told apart.
      ctx.save()
      if (this.current.state.kind === 'paused') ctx.globalAlpha = 0.45
      this.drawAgentCursor(ctx, this.cursor.x, this.cursor.y, accent)
      ctx.restore()
      this.drawAgentNameBadge(ctx, width, height, this.cursor.x, this.cursor.y, badgeName, accent)
    }

    if (activity.label !== undefined && activity.label.length > 0) {
      const anchor = this.cursor ?? (activity.bounds === undefined
        ? null
        : { x: activity.bounds.x + activity.bounds.width, y: activity.bounds.y })
      if (anchor !== null) {
        this.drawActionLabel(ctx, width, height, anchor.x, anchor.y, activity.label)
      }
    }

    this.framesRendered += 1
    const pulsingGlow = !reduced && glow !== null && glow.pulse
    const needsNextFrame = !this.hidden && (moving || activeRipples || flashing || pulsingGlow || (reading && !reduced))
    this.animating = needsNextFrame
    return needsNextFrame
  }

  /**
   * Read a snapshot of renderer metrics for diagnostics and unit tests.
   * @returns Immutable render statistics.
   */
  stats(): ScreenOverlayRenderStats {
    const glow = resolveOverlayEdgeGlowColor(this.current.state.kind)
    return {
      frameCount: this.framesRendered,
      activeRipples: this.ripples.length,
      cursor: this.cursor === null ? null : { x: this.cursor.x, y: this.cursor.y },
      isAnimating: this.animating,
      hasScheduledFrame: this.rafId !== null,
      edgeGlowTone: glow?.tone ?? null,
      reducedMotion: this.isReducedMotion(),
    }
  }

  /** Cancel any pending animation frame and release cached gradients; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelScheduledFrame()
    this.ripples.length = 0
    this.cachedGlow = null
    this.animating = false
  }

  private isReducedMotion(): boolean {
    return this.reducedMotionOverride ?? this.host.reducedMotion()
  }

  private sampleCursorPosition(nowMs: number): ScreenOverlayPoint {
    if (this.glide === null) {
      return this.cursor ?? { x: 0, y: 0 }
    }
    const eased = cubicEaseOut((nowMs - this.glide.startedAt) / this.config.glideDurationMs)
    return {
      x: this.glide.fromX + (this.glide.toX - this.glide.fromX) * eased,
      y: this.glide.fromY + (this.glide.toY - this.glide.fromY) * eased,
    }
  }

  private resolveMarks(): readonly ScreenMark[] {
    if (this.current.activity.marks !== undefined && this.current.activity.marks.length > 0) {
      return this.current.activity.marks
    }
    if (this.current.state.kind === 'teaching') {
      return this.current.state.marks
    }
    return []
  }

  private scheduleFrame(): void {
    if (this.disposed || this.hidden || this.rafId !== null) return
    this.rafId = this.host.requestAnimationFrame((timestampMs) => {
      this.rafId = null
      if (this.disposed || this.hidden) return
      const keepGoing = this.renderFrame(timestampMs)
      if (keepGoing) {
        this.scheduleFrame()
      }
    })
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      this.host.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  private getGlowGradients(
    ctx: ScreenOverlayCanvas2DContext,
    width: number,
    height: number,
    glow: ScreenOverlayEdgeGlowPalette,
  ): CachedGlowGradients {
    const key = `${glow.rgb}:${String(glow.glowAlpha)}`
    if (this.cachedGlow !== null
      && this.cachedGlow.width === width
      && this.cachedGlow.height === height
      && this.cachedGlow.key === key) {
      return this.cachedGlow
    }
    const depth = this.config.glowDepthPx
    const peak = `rgba(${glow.rgb}, ${String(glow.glowAlpha)})`
    const zero = `rgba(${glow.rgb}, 0)`

    const top = ctx.createLinearGradient(0, 0, 0, depth)
    top.addColorStop(0, peak)
    top.addColorStop(1, zero)

    const bottom = ctx.createLinearGradient(0, height, 0, Math.max(0, height - depth))
    bottom.addColorStop(0, peak)
    bottom.addColorStop(1, zero)

    const left = ctx.createLinearGradient(0, 0, depth, 0)
    left.addColorStop(0, peak)
    left.addColorStop(1, zero)

    const right = ctx.createLinearGradient(width, 0, Math.max(0, width - depth), 0)
    right.addColorStop(0, peak)
    right.addColorStop(1, zero)

    this.cachedGlow = { width, height, key, top, bottom, left, right }
    return this.cachedGlow
  }

  private drawEdgeGlow(
    ctx: ScreenOverlayCanvas2DContext,
    width: number,
    height: number,
    glow: ScreenOverlayEdgeGlowPalette,
    nowMs: number,
    reducedMotion: boolean,
  ): void {
    const pulse = reducedMotion || !glow.pulse
      ? 1
      : 0.76 + 0.24 * Math.sin((nowMs / this.config.glowPulsePeriodMs) * Math.PI * 2)
    const gradients = this.getGlowGradients(ctx, width, height, glow)
    const depth = this.config.glowDepthPx
    const border = this.config.glowBorderWidthPx
    const inset = border / 2

    ctx.save()
    ctx.globalAlpha = pulse
    ctx.fillStyle = gradients.top
    ctx.fillRect(0, 0, width, depth)
    ctx.fillStyle = gradients.bottom
    ctx.fillRect(0, Math.max(0, height - depth), width, depth)
    ctx.fillStyle = gradients.left
    ctx.fillRect(0, 0, depth, height)
    ctx.fillStyle = gradients.right
    ctx.fillRect(Math.max(0, width - depth), 0, depth, height)

    ctx.strokeStyle = `rgba(${glow.rgb}, ${String(glow.borderAlpha)})`
    ctx.lineWidth = border
    ctx.strokeRect(inset, inset, Math.max(0, width - border), Math.max(0, height - border))
    ctx.restore()
  }

  private drawTargetBounds(
    ctx: ScreenOverlayCanvas2DContext,
    bounds: ScreenOverlayBounds,
    glow: ScreenOverlayEdgeGlowPalette | null,
  ): void {
    const rgb = glow?.rgb ?? '99, 102, 241'
    ctx.save()
    traceRoundedRect(ctx, bounds.x, bounds.y, bounds.width, bounds.height, 8)
    ctx.fillStyle = `rgba(${rgb}, 0.14)`
    ctx.fill()
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.72)'
    ctx.lineWidth = 4
    ctx.stroke()
    ctx.strokeStyle = `rgba(${rgb}, 0.94)`
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()
  }

  private drawTeachMarks(
    ctx: ScreenOverlayCanvas2DContext,
    width: number,
    height: number,
    marks: readonly ScreenMark[],
  ): void {
    ctx.save()
    for (const mark of marks) {
      const { width: mw, height: mh } = normalizeMarkDimensions(mark)
      const radius = Math.min(12, Math.max(4, Math.min(mw, mh) / 2))

      // Target circle or rounded highlight ring with dark contrast halo.
      if (mw > 0 && mh > 0) {
        traceRoundedRect(ctx, mark.x, mark.y, mw, mh, radius)
        ctx.fillStyle = 'rgba(59, 130, 246, 0.14)'
        ctx.fill()
        ctx.strokeStyle = 'rgba(2, 6, 23, 0.78)'
        ctx.lineWidth = 4.5
        ctx.stroke()
        ctx.strokeStyle = '#3b82f6'
        ctx.lineWidth = 2.25
        ctx.stroke()
      }

      // Numbered circular badge anchored cleanly to the target's top-left corner.
      const badgeRadius = 13
      const bx = clamp(mark.x + (mw > 0 ? 0 : badgeRadius), badgeRadius + 6, width - badgeRadius - 6)
      const by = clamp(mark.y + (mh > 0 ? 0 : badgeRadius), badgeRadius + 6, height - badgeRadius - 6)

      ctx.beginPath()
      ctx.arc(bx, by, badgeRadius, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.fillStyle = '#2563eb'
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.stroke()

      ctx.fillStyle = '#ffffff'
      ctx.font = FONT_BADGE
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(mark.n), bx, by)

      // Crisp dark-outlined callout badge with directional arrow pointing to target.
      if (mark.label.length > 0) {
        ctx.font = FONT_LABEL
        const labelWidth = ctx.measureText(mark.label).width
        const pillW = Math.ceil(labelWidth) + 18
        const pillH = 24
        const gap = 12
        const targetCenterX = mark.x + mw / 2
        const preferBelow = mark.y + mh + gap + pillH <= height - 10
        const pillX = clamp(targetCenterX - pillW / 2, 10, width - pillW - 10)
        const pillY = preferBelow
          ? clamp(mark.y + mh + gap, 10, height - pillH - 10)
          : clamp(mark.y - gap - pillH, 10, height - pillH - 10)

        const arrowFromX = clamp(targetCenterX, pillX + 10, pillX + pillW - 10)
        const arrowFromY = preferBelow ? pillY : pillY + pillH
        const arrowToX = clamp(targetCenterX, mark.x, mark.x + mw)
        const arrowToY = preferBelow ? mark.y + mh : mark.y
        drawLeaderArrow(ctx, arrowFromX, arrowFromY, arrowToX, arrowToY, '#3b82f6')

        drawContrastPill(ctx, pillX, pillY, pillW, pillH, 12, 'rgba(15, 23, 42, 0.94)', 'rgba(147, 197, 253, 0.95)')
        ctx.fillStyle = '#f8fafc'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(mark.label, pillX + 9, pillY + pillH / 2)
      }
    }
    ctx.restore()
  }

  private drawRipples(ctx: ScreenOverlayCanvas2DContext, nowMs: number): boolean {
    if (this.ripples.length === 0) return false
    ctx.save()
    let writeIndex = 0
    for (let i = 0; i < this.ripples.length; i += 1) {
      const ripple = this.ripples[i]
      if (ripple === undefined) continue
      const elapsed = nowMs - ripple.startedAt
      const progress = elapsed / this.config.rippleDurationMs
      if (progress >= 1) continue
      const clampedProgress = progress < 0 ? 0 : progress
      const eased = cubicEaseOut(clampedProgress)
      const radius = this.config.rippleStartRadiusPx
        + (this.config.rippleEndRadiusPx - this.config.rippleStartRadiusPx) * eased
      const alpha = (1 - clampedProgress) * 0.9

      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.arc(ripple.x, ripple.y, radius, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.72)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = '#6366f1'
      ctx.lineWidth = 2
      ctx.stroke()

      this.ripples[writeIndex] = ripple
      writeIndex += 1
    }
    this.ripples.length = writeIndex
    ctx.restore()
    return this.ripples.length > 0
  }

  private drawAgentCursor(ctx: ScreenOverlayCanvas2DContext, x: number, y: number, accent: string): void {
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + 15, y + 12)
    ctx.lineTo(x + 8.5, y + 12.8)
    ctx.lineTo(x + 11.8, y + 19.2)
    ctx.lineTo(x + 9, y + 20.5)
    ctx.lineTo(x + 5.7, y + 14.1)
    ctx.lineTo(x + 0.8, y + 18.4)
    ctx.closePath()
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.82)'
    ctx.lineWidth = 4.2
    ctx.stroke()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2.2
    ctx.stroke()
    ctx.fillStyle = accent
    ctx.fill()
    ctx.restore()
  }

  /** A line with a short trail moving down what the agent reads; `phase` runs 0 to 1. */
  private drawReading(
    ctx: ScreenOverlayCanvas2DContext,
    region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    accent: string,
    phase: number,
  ): void {
    ctx.save()
    ctx.strokeStyle = accent
    ctx.lineWidth = 2
    for (const [behind, alpha] of [[0, 0.55], [8, 0.25], [16, 0.1]] as const) {
      const y = region.y + region.height * phase - behind
      if (y < region.y) continue
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.moveTo(region.x, y)
      ctx.lineTo(region.x + region.width, y)
      ctx.stroke()
    }
    ctx.restore()
  }

  /** Corner brackets closing in once after a screenshot; `true` while the flash still needs frames. */
  private drawCaptureFlash(ctx: ScreenOverlayCanvas2DContext, width: number, height: number, nowMs: number): boolean {
    if (this.capturedAt === null) return false
    const progress = (nowMs - this.capturedAt) / CAPTURE_FLASH_MS
    if (progress >= 1) {
      this.capturedAt = null
      return false
    }
    const inset = 14 + 18 * cubicEaseOut(Math.max(0, progress))
    const arm = 36
    ctx.save()
    ctx.globalAlpha = 1 - Math.max(0, progress)
    ctx.strokeStyle = '#f8fafc'
    ctx.lineWidth = 3
    for (const [x, y, dx, dy] of [[inset, inset, 1, 1], [width - inset, inset, -1, 1],
      [inset, height - inset, 1, -1], [width - inset, height - inset, -1, -1]] as const) {
      ctx.beginPath()
      ctx.moveTo(x + dx * arm, y)
      ctx.lineTo(x, y)
      ctx.lineTo(x, y + dy * arm)
      ctx.stroke()
    }
    ctx.restore()
    return true
  }

  /** Halo at the cursor tip plus a moving mark for typing, scrolling, and dragging; `phase` runs 0 to 1. */
  private drawActivityMark(
    ctx: ScreenOverlayCanvas2DContext,
    x: number,
    y: number,
    accent: string,
    kind: ScreenOverlayUpdatePayload['activity']['kind'],
    phase: number,
  ): void {
    ctx.save()
    ctx.fillStyle = `${accent}2e`
    ctx.beginPath()
    ctx.arc(x, y, 13, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = accent
    ctx.strokeStyle = accent
    ctx.lineWidth = 2
    if (kind === 'type') {
      for (let dot = 0; dot < 3; dot += 1) {
        const lift = Math.max(0, Math.sin((phase - dot * 0.16) * Math.PI * 2)) * 4
        ctx.beginPath()
        ctx.arc(x + 20 + dot * 7, y - 6 - lift, 2.4, 0, Math.PI * 2)
        ctx.fill()
      }
    } else if (kind === 'scroll') {
      for (let step = 0; step < 2; step += 1) {
        const top = y - 14 + ((phase + step / 2) % 1) * 12
        ctx.beginPath()
        ctx.moveTo(x - 20, top)
        ctx.lineTo(x - 15, top + 5)
        ctx.lineTo(x - 10, top)
        ctx.stroke()
      }
    } else if (kind === 'drag') {
      ctx.beginPath()
      ctx.arc(x, y, 16 + Math.sin(phase * Math.PI * 2) * 2, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
  }

  private drawAgentNameBadge(
    ctx: ScreenOverlayCanvas2DContext,
    width: number,
    height: number,
    cursorX: number,
    cursorY: number,
    agentName: string,
    accent: string,
  ): void {
    ctx.save()
    ctx.font = FONT_BADGE
    const textWidth = ctx.measureText(agentName).width
    const pillW = Math.ceil(textWidth) + 18
    const pillH = 22
    const px = clamp(cursorX + 14, 10, width - pillW - 10)
    const py = clamp(cursorY + 18, 10, height - pillH - 10)
    drawContrastPill(ctx, px, py, pillW, pillH, 11, accent, 'rgba(255, 255, 255, 0.92)')
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(agentName, px + 9, py + pillH / 2)
    ctx.restore()
  }

  private drawActionLabel(
    ctx: ScreenOverlayCanvas2DContext,
    width: number,
    height: number,
    anchorX: number,
    anchorY: number,
    label: string,
  ): void {
    ctx.save()
    ctx.font = FONT_LABEL
    const textWidth = ctx.measureText(label).width
    const pillW = Math.ceil(textWidth) + 18
    const pillH = 24
    const px = clamp(anchorX + 18, 10, width - pillW - 10)
    const py = clamp(anchorY - 12, 10, height - pillH - 10)
    drawContrastPill(ctx, px, py, pillW, pillH, 12, 'rgba(15, 23, 42, 0.94)', 'rgba(255, 255, 255, 0.9)')
    ctx.fillStyle = '#f8fafc'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, px + 9, py + pillH / 2)
    ctx.restore()
  }
}

function isAllowedOverlayUrl(candidate: string, expectedHref: string): boolean {
  try {
    return new URL(candidate).href === expectedHref
  } catch (_error) {
    // Custom schemes can share an opaque origin with unrelated documents.
    return false
  }
}

/**
 * Whether the full-display overlay is shown. `ready` (waiting for the person) and `idle`/`finished` show it only
 * when marks are drawn, so an idle session never covers the display.
 */
function overlayShouldBeVisible(state: ScreenState, activity: ScreenOverlayActivity): boolean {
  if (state.kind === 'teaching') return true
  if (state.kind === 'working' || state.kind === 'paused' || state.kind === 'review') return true
  return (activity.marks?.length ?? 0) > 0
}

const OVERLAY_CANVAS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Orsus Screen Overlay</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; pointer-events: none; }
  canvas { display: block; width: 100vw; height: 100vh; pointer-events: none; }
</style>
</head>
<body>
<canvas id="overlay"></canvas>
<script>
(() => {
  const canvas = document.getElementById('overlay')
  const ctx = canvas ? canvas.getContext('2d') : null
  const bridge = window.orsusScreenOverlay
  if (!canvas || !ctx || !bridge) return

  const CONFIG = {
    glideDurationMs: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.glideDurationMs)},
    rippleDurationMs: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.rippleDurationMs)},
    rippleStartRadiusPx: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.rippleStartRadiusPx)},
    rippleEndRadiusPx: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.rippleEndRadiusPx)},
    maxActiveRipples: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.maxActiveRipples)},
    glowDepthPx: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.glowDepthPx)},
    glowBorderWidthPx: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.glowBorderWidthPx)},
    glowPulsePeriodMs: ${String(DEFAULT_SCREEN_OVERLAY_RENDERER_CONFIG.glowPulsePeriodMs)},
  }
  const FONT_LABEL = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const FONT_BADGE = '700 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const AGENT_PALETTE = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899']

  function resolveAccent(agentName, agentColor) {
    if (typeof agentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(agentColor)) return agentColor
    const trimmed = typeof agentName === 'string' ? agentName.trim() : ''
    if (!trimmed || trimmed === 'Orsus') return AGENT_PALETTE[0]
    let hash = 0
    for (let i = 0; i < trimmed.length; i += 1) {
      hash = ((hash * 31) + trimmed.charCodeAt(i)) >>> 0
    }
    return AGENT_PALETTE[hash % AGENT_PALETTE.length] || AGENT_PALETTE[0]
  }

  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  let reducedMotion = motionQuery ? motionQuery.matches : false
  let hidden = Boolean(document.hidden)
  let current = { displayId: 0, scaleFactor: window.devicePixelRatio || 1, state: { kind: 'idle' }, activity: { kind: 'idle' } }
  let cursor = null
  let glide = null
  const ripples = []
  let capturedAt = null
  let cachedGlow = null
  let rafId = 0

  function cubicEaseOut(t) {
    const c = t <= 0 ? 0 : t >= 1 ? 1 : t
    const inv = 1 - c
    return 1 - inv * inv * inv
  }

  function clamp(v, min, max) {
    if (max < min) return min
    return v < min ? min : v > max ? max : v
  }

  function glowPalette(kind) {
    if (kind === 'working') return { rgb: '99, 102, 241', borderAlpha: 0.86, glowAlpha: 0.24, pulse: true }
    if (kind === 'paused') return { rgb: '14, 165, 233', borderAlpha: 0.95, glowAlpha: 0.28, pulse: false }
    if (kind === 'review') return { rgb: '245, 158, 11', borderAlpha: 0.92, glowAlpha: 0.26, pulse: true }
    if (kind === 'teaching') return { rgb: '59, 130, 246', borderAlpha: 0.88, glowAlpha: 0.24, pulse: true }
    if (kind === 'ready') return { rgb: '59, 130, 246', borderAlpha: 0.42, glowAlpha: 0.1, pulse: false }
    return null
  }

  function resizeCanvas() {
    const dpr = Math.max(1, window.devicePixelRatio || current.scaleFactor || 1)
    const width = Math.max(1, window.innerWidth)
    const height = Math.max(1, window.innerHeight)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    cachedGlow = null
  }

  function traceRoundedRect(x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + rad, y)
    ctx.lineTo(x + w - rad, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad)
    ctx.lineTo(x + w, y + h - rad)
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
    ctx.lineTo(x + rad, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad)
    ctx.lineTo(x, y + rad)
    ctx.quadraticCurveTo(x, y, x + rad, y)
    ctx.closePath()
  }

  function drawContrastPill(x, y, w, h, r, fill, innerStroke) {
    traceRoundedRect(x, y, w, h, r)
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.86)'
    ctx.lineWidth = 3.5
    ctx.stroke()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = innerStroke
    ctx.lineWidth = 1.15
    ctx.stroke()
  }

  function drawLeaderArrow(fromX, fromY, toX, toY, color) {
    const dx = toX - fromX
    const dy = toY - fromY
    const len = Math.hypot(dx, dy)
    if (len < 4) return
    const ux = dx / len
    const uy = dy / len
    const bx = toX - ux * 7
    const by = toY - uy * 7
    const px = -uy * 4
    const py = ux * 4
    ctx.beginPath()
    ctx.moveTo(fromX, fromY)
    ctx.lineTo(bx, by)
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.8)'
    ctx.lineWidth = 4
    ctx.lineCap = 'round'
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(fromX, fromY)
    ctx.lineTo(bx, by)
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(toX, toY)
    ctx.lineTo(bx + px, by + py)
    ctx.lineTo(bx - px, by - py)
    ctx.closePath()
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.8)'
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.fillStyle = color
    ctx.fill()
  }

  function getGlowGradients(width, height, glow) {
    const key = glow.rgb + ':' + glow.glowAlpha
    if (cachedGlow && cachedGlow.width === width && cachedGlow.height === height && cachedGlow.key === key) {
      return cachedGlow
    }
    const d = CONFIG.glowDepthPx
    const peak = 'rgba(' + glow.rgb + ', ' + glow.glowAlpha + ')'
    const zero = 'rgba(' + glow.rgb + ', 0)'
    const top = ctx.createLinearGradient(0, 0, 0, d)
    top.addColorStop(0, peak); top.addColorStop(1, zero)
    const bottom = ctx.createLinearGradient(0, height, 0, Math.max(0, height - d))
    bottom.addColorStop(0, peak); bottom.addColorStop(1, zero)
    const left = ctx.createLinearGradient(0, 0, d, 0)
    left.addColorStop(0, peak); left.addColorStop(1, zero)
    const right = ctx.createLinearGradient(width, 0, Math.max(0, width - d), 0)
    right.addColorStop(0, peak); right.addColorStop(1, zero)
    cachedGlow = { width, height, key, top, bottom, left, right }
    return cachedGlow
  }

  function sampleCursor(now) {
    if (!glide) return cursor || { x: 0, y: 0 }
    const eased = cubicEaseOut((now - glide.startedAt) / CONFIG.glideDurationMs)
    return {
      x: glide.fromX + (glide.toX - glide.fromX) * eased,
      y: glide.fromY + (glide.toY - glide.fromY) * eased,
    }
  }

  function draw(now) {
    rafId = 0
    if (hidden) return
    const width = Math.max(1, window.innerWidth)
    const height = Math.max(1, window.innerHeight)
    const dpr = Math.max(1, window.devicePixelRatio || current.scaleFactor || 1)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const glow = glowPalette(current.state.kind)
    const activity = current.activity || { kind: 'idle' }
    const marks = (activity.marks && activity.marks.length > 0)
      ? activity.marks
      : (current.state.kind === 'teaching' ? (current.state.marks || []) : [])

    const reading = current.state.kind === 'working' && activity.kind === 'read'
    if (!glow && !activity.bounds && marks.length === 0 && !cursor && ripples.length === 0 && capturedAt === null) {
      return
    }

    if (glow) {
      const pulse = (reducedMotion || !glow.pulse) ? 1 : 0.76 + 0.24 * Math.sin((now / CONFIG.glowPulsePeriodMs) * Math.PI * 2)
      const g = getGlowGradients(width, height, glow)
      const d = CONFIG.glowDepthPx
      const bw = CONFIG.glowBorderWidthPx
      const inset = bw / 2
      ctx.save()
      ctx.globalAlpha = pulse
      ctx.fillStyle = g.top; ctx.fillRect(0, 0, width, d)
      ctx.fillStyle = g.bottom; ctx.fillRect(0, Math.max(0, height - d), width, d)
      ctx.fillStyle = g.left; ctx.fillRect(0, 0, d, height)
      ctx.fillStyle = g.right; ctx.fillRect(Math.max(0, width - d), 0, d, height)
      ctx.strokeStyle = 'rgba(' + glow.rgb + ', ' + glow.borderAlpha + ')'
      ctx.lineWidth = bw
      ctx.strokeRect(inset, inset, Math.max(0, width - bw), Math.max(0, height - bw))
      ctx.restore()
    }

    if (activity.bounds) {
      const rgb = glow ? glow.rgb : '99, 102, 241'
      ctx.save()
      traceRoundedRect(activity.bounds.x, activity.bounds.y, activity.bounds.width, activity.bounds.height, 8)
      ctx.fillStyle = 'rgba(' + rgb + ', 0.14)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.72)'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = 'rgba(' + rgb + ', 0.94)'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.restore()
    }

    if (marks.length > 0) {
      ctx.save()
      for (const mark of marks) {
        const mw = typeof mark.width === 'number' ? Math.max(0, mark.width) : (typeof mark.w === 'number' ? Math.max(0, mark.w) : 0)
        const mh = typeof mark.height === 'number' ? Math.max(0, mark.height) : (typeof mark.h === 'number' ? Math.max(0, mark.h) : 0)
        const radius = Math.min(12, Math.max(4, Math.min(mw, mh) / 2))
        if (mw > 0 && mh > 0) {
          traceRoundedRect(mark.x, mark.y, mw, mh, radius)
          ctx.fillStyle = 'rgba(59, 130, 246, 0.14)'
          ctx.fill()
          ctx.strokeStyle = 'rgba(2, 6, 23, 0.78)'
          ctx.lineWidth = 4.5
          ctx.stroke()
          ctx.strokeStyle = '#3b82f6'
          ctx.lineWidth = 2.25
          ctx.stroke()
        }
        const badgeR = 13
        const bx = clamp(mark.x + (mw > 0 ? 0 : badgeR), badgeR + 6, width - badgeR - 6)
        const by = clamp(mark.y + (mh > 0 ? 0 : badgeR), badgeR + 6, height - badgeR - 6)
        ctx.beginPath()
        ctx.arc(bx, by, badgeR, 0, Math.PI * 2)
        ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)'
        ctx.lineWidth = 4
        ctx.stroke()
        ctx.fillStyle = '#2563eb'
        ctx.fill()
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.font = FONT_BADGE
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(String(mark.n), bx, by)

        if (mark.label) {
          ctx.font = FONT_LABEL
          const pillW = Math.ceil(ctx.measureText(mark.label).width) + 18
          const pillH = 24
          const gap = 12
          const tcx = mark.x + mw / 2
          const preferBelow = mark.y + mh + gap + pillH <= height - 10
          const pillX = clamp(tcx - pillW / 2, 10, width - pillW - 10)
          const pillY = preferBelow
            ? clamp(mark.y + mh + gap, 10, height - pillH - 10)
            : clamp(mark.y - gap - pillH, 10, height - pillH - 10)
          drawLeaderArrow(
            clamp(tcx, pillX + 10, pillX + pillW - 10),
            preferBelow ? pillY : pillY + pillH,
            clamp(tcx, mark.x, mark.x + mw),
            preferBelow ? mark.y + mh : mark.y,
            '#3b82f6',
          )
          drawContrastPill(pillX, pillY, pillW, pillH, 12, 'rgba(15, 23, 42, 0.94)', 'rgba(147, 197, 253, 0.95)')
          ctx.fillStyle = '#f8fafc'
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillText(mark.label, pillX + 9, pillY + pillH / 2)
        }
      }
      ctx.restore()
    }

    let activeRipples = false
    if (!reducedMotion && ripples.length > 0) {
      ctx.save()
      let writeIdx = 0
      for (let i = 0; i < ripples.length; i += 1) {
        const rip = ripples[i]
        const p = (now - rip.startedAt) / CONFIG.rippleDurationMs
        if (p >= 1) continue
        const cp = p < 0 ? 0 : p
        const radius = CONFIG.rippleStartRadiusPx + (CONFIG.rippleEndRadiusPx - CONFIG.rippleStartRadiusPx) * cubicEaseOut(cp)
        ctx.globalAlpha = (1 - cp) * 0.9
        ctx.beginPath()
        ctx.arc(rip.x, rip.y, radius, 0, Math.PI * 2)
        ctx.strokeStyle = 'rgba(2, 6, 23, 0.72)'
        ctx.lineWidth = 4
        ctx.stroke()
        ctx.strokeStyle = '#6366f1'
        ctx.lineWidth = 2
        ctx.stroke()
        ripples[writeIdx++] = rip
      }
      ripples.length = writeIdx
      ctx.restore()
      activeRipples = ripples.length > 0
    }

    let flashing = false
    if (capturedAt !== null) {
      const progress = Math.max(0, (now - capturedAt) / 500)
      if (progress >= 1 || reducedMotion) capturedAt = null
      else {
        const inset = 14 + 18 * cubicEaseOut(progress)
        ctx.save()
        ctx.globalAlpha = 1 - progress
        ctx.strokeStyle = '#f8fafc'
        ctx.lineWidth = 3
        for (const [x, y, dx, dy] of [[inset, inset, 1, 1], [width - inset, inset, -1, 1],
          [inset, height - inset, 1, -1], [width - inset, height - inset, -1, -1]]) {
          ctx.beginPath()
          ctx.moveTo(x + dx * 36, y)
          ctx.lineTo(x, y)
          ctx.lineTo(x, y + dy * 36)
          ctx.stroke()
        }
        ctx.restore()
        flashing = true
      }
    }

    if (reading) {
      const region = activity.bounds || { x: 0, y: 0, width: width, height: height }
      const phase = reducedMotion ? 0.5 : (now % 1800) / 1800
      ctx.save()
      ctx.strokeStyle = resolveAccent(activity.agentName, activity.agentColor)
      ctx.lineWidth = 2
      for (const [behind, alpha] of [[0, 0.55], [8, 0.25], [16, 0.1]]) {
        const y = region.y + region.height * phase - behind
        if (y < region.y) continue
        ctx.globalAlpha = alpha
        ctx.beginPath()
        ctx.moveTo(region.x, y)
        ctx.lineTo(region.x + region.width, y)
        ctx.stroke()
      }
      ctx.restore()
    }

    let moving = false
    if (cursor) {
      if (glide) {
        if (reducedMotion) {
          cursor = { x: glide.toX, y: glide.toY }
          glide = null
        } else {
          const t = (now - glide.startedAt) / CONFIG.glideDurationMs
          if (t >= 1) {
            cursor = { x: glide.toX, y: glide.toY }
            glide = null
          } else {
            const eased = cubicEaseOut(t)
            cursor = {
              x: glide.fromX + (glide.toX - glide.fromX) * eased,
              y: glide.fromY + (glide.toY - glide.fromY) * eased,
            }
            moving = true
          }
        }
      }
      const accent = resolveAccent(activity.agentName, activity.agentColor)
      const badgeName = (typeof activity.agentName === 'string' && activity.agentName.trim().length > 0)
        ? activity.agentName.trim()
        : 'Orsus'
      const phase = reducedMotion ? 0 : (now % 900) / 900
      ctx.save()
      ctx.fillStyle = accent + '2e'
      ctx.beginPath()
      ctx.arc(cursor.x, cursor.y, 13, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = accent
      ctx.strokeStyle = accent
      ctx.lineWidth = 2
      if (activity.kind === 'type') {
        for (let dot = 0; dot < 3; dot += 1) {
          const lift = Math.max(0, Math.sin((phase - dot * 0.16) * Math.PI * 2)) * 4
          ctx.beginPath()
          ctx.arc(cursor.x + 20 + dot * 7, cursor.y - 6 - lift, 2.4, 0, Math.PI * 2)
          ctx.fill()
        }
      } else if (activity.kind === 'scroll') {
        for (let step = 0; step < 2; step += 1) {
          const top = cursor.y - 14 + ((phase + step / 2) % 1) * 12
          ctx.beginPath()
          ctx.moveTo(cursor.x - 20, top)
          ctx.lineTo(cursor.x - 15, top + 5)
          ctx.lineTo(cursor.x - 10, top)
          ctx.stroke()
        }
      } else if (activity.kind === 'drag') {
        ctx.beginPath()
        ctx.arc(cursor.x, cursor.y, 16 + Math.sin(phase * Math.PI * 2) * 2, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.restore()
      ctx.save()
      if (current.state.kind === 'paused') ctx.globalAlpha = 0.45
      ctx.beginPath()
      ctx.moveTo(cursor.x, cursor.y)
      ctx.lineTo(cursor.x + 15, cursor.y + 12)
      ctx.lineTo(cursor.x + 8.5, cursor.y + 12.8)
      ctx.lineTo(cursor.x + 11.8, cursor.y + 19.2)
      ctx.lineTo(cursor.x + 9, cursor.y + 20.5)
      ctx.lineTo(cursor.x + 5.7, cursor.y + 14.1)
      ctx.lineTo(cursor.x + 0.8, cursor.y + 18.4)
      ctx.closePath()
      ctx.lineJoin = 'round'
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.82)'
      ctx.lineWidth = 4.2
      ctx.stroke()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2.2
      ctx.stroke()
      ctx.fillStyle = accent
      ctx.fill()
      ctx.restore()
      ctx.save()
      ctx.font = FONT_BADGE
      const badgeW = Math.ceil(ctx.measureText(badgeName).width) + 18
      const badgeH = 22
      const bx = clamp(cursor.x + 14, 10, width - badgeW - 10)
      const by = clamp(cursor.y + 18, 10, height - badgeH - 10)
      drawContrastPill(bx, by, badgeW, badgeH, 11, accent, 'rgba(255, 255, 255, 0.92)')
      ctx.fillStyle = '#ffffff'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(badgeName, bx + 9, by + badgeH / 2)
      ctx.restore()
    }

    if (activity.label) {
      const anchor = cursor || (activity.bounds ? { x: activity.bounds.x + activity.bounds.width, y: activity.bounds.y } : null)
      if (anchor) {
        ctx.save()
        ctx.font = FONT_LABEL
        const pillW = Math.ceil(ctx.measureText(activity.label).width) + 18
        const pillH = 24
        const px = clamp(anchor.x + 18, 10, width - pillW - 10)
        const py = clamp(anchor.y - 12, 10, height - pillH - 10)
        drawContrastPill(px, py, pillW, pillH, 12, 'rgba(15, 23, 42, 0.94)', 'rgba(255, 255, 255, 0.9)')
        ctx.fillStyle = '#f8fafc'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(activity.label, px + 9, py + pillH / 2)
        ctx.restore()
      }
    }

    if (!hidden && (moving || activeRipples || flashing || (!reducedMotion && ((glow !== null && glow.pulse) || reading)))) {
      rafId = window.requestAnimationFrame(draw)
    }
  }

  function scheduleFrame() {
    if (hidden || rafId !== 0) return
    rafId = window.requestAnimationFrame(draw)
  }

  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', (event) => {
      reducedMotion = Boolean(event.matches)
      if (reducedMotion) {
        if (glide) { cursor = { x: glide.toX, y: glide.toY }; glide = null }
        ripples.length = 0
      }
      scheduleFrame()
    })
  }

  document.addEventListener('visibilitychange', () => {
    hidden = Boolean(document.hidden)
    if (hidden) {
      if (rafId !== 0) { window.cancelAnimationFrame(rafId); rafId = 0 }
    } else {
      scheduleFrame()
    }
  })

  window.addEventListener('resize', () => { resizeCanvas(); scheduleFrame() })
  resizeCanvas()
  bridge.subscribe((payload) => {
    const now = performance.now()
    current = payload
    const point = payload && payload.activity && payload.activity.point ? payload.activity.point : null
    if (!point) {
      cursor = null
      glide = null
    } else if (reducedMotion || !cursor) {
      cursor = { x: point.x, y: point.y }
      glide = null
    } else {
      const pos = sampleCursor(now)
      if (Math.hypot(point.x - pos.x, point.y - pos.y) < 0.75) {
        cursor = { x: point.x, y: point.y }
        glide = null
      } else {
        cursor = pos
        glide = { fromX: pos.x, fromY: pos.y, toX: point.x, toY: point.y, startedAt: now }
      }
    }
    if (payload && payload.activity && payload.activity.kind === 'capture' && !reducedMotion) capturedAt = now
    if (payload && payload.activity && payload.activity.kind === 'click' && point && !reducedMotion) {
      ripples.push({ x: point.x, y: point.y, startedAt: now })
      while (ripples.length > CONFIG.maxActiveRipples) ripples.shift()
    } else if (reducedMotion || !payload || !payload.state || payload.state.kind === 'idle' || payload.state.kind === 'finished') {
      ripples.length = 0
    }
    scheduleFrame()
  })
})()
</script>
</body>
</html>
`

/**
 * Serve the lightweight single-canvas `requestAnimationFrame` overlay page for `orsus-app://screen-overlay/`.
 * @param request - Incoming custom-protocol request targeting the `screen-overlay` host.
 * @returns HTTP response with strict CSP headers.
 */
export function serveScreenOverlayDocument(request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const url = new URL(request.url)
  if (url.hostname !== SCREEN_OVERLAY_HOST || (url.pathname !== '/' && url.pathname !== '/index.html')) {
    return new Response(null, { status: 404 })
  }
  return new Response(request.method === 'HEAD' ? null : OVERLAY_CANVAS_HTML, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'",
    },
  })
}

/**
 * Manages one hidden, click-through, transparent full-display overlay `BrowserWindow` per connected display.
 */
export class ScreenOverlayWindowManager {
  private readonly platform: NodeJS.Platform
  private readonly preloadPath: string
  private readonly documentUrl: string
  private readonly documentHref: string
  private readonly createWindow: (options: BrowserWindowConstructorOptions) => ScreenOverlayBrowserWindowLike
  private readonly screenFacade: ScreenDisplayFacade
  private readonly onDisplayChange: ScreenOverlayWindowManagerOptions['onDisplayChange']
  private readonly onWindowAnomaly: ScreenOverlayWindowManagerOptions['onWindowAnomaly']
  private readonly windowTrace: ScreenWindowTrace
  private readonly entries = new Map<number, OverlayEntry>()
  private readonly handleDisplayAdded: (...args: unknown[]) => void
  private readonly handleDisplayRemoved: (...args: unknown[]) => void
  private readonly handleDisplayMetricsChanged: (...args: unknown[]) => void
  private state: ScreenState = { kind: 'idle' }
  private activity: ScreenOverlayActivity = { kind: 'idle' }
  private activeDisplayId: number | undefined
  private agentName = 'Orsus'
  private suppressHide = false
  private suppressClosed = false
  private disposed = false

  /** @param options - Preload path, platform, and display/window factories. */
  constructor(options: ScreenOverlayWindowManagerOptions) {
    this.platform = options.platform ?? process.platform
    this.preloadPath = options.preloadPath
    this.documentUrl = options.documentUrl ?? SCREEN_OVERLAY_URL
    this.documentHref = new URL(this.documentUrl).href
    this.createWindow = options.createWindow ?? (windowOptions => new BrowserWindow(windowOptions))
    this.screenFacade = options.screenFacade ?? screen
    this.onDisplayChange = options.onDisplayChange
    this.onWindowAnomaly = options.onWindowAnomaly
    this.windowTrace = options.windowTrace ?? screenWindowTrace

    for (const display of this.screenFacade.getAllDisplays()) {
      this.createOverlayForDisplay(display)
    }

    this.handleDisplayAdded = (...args: unknown[]) => {
      if (this.disposed) return
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display === undefined) return
      this.createOverlayForDisplay(display)
      this.syncOverlays(true)
      this.notifyDisplayChange('added', display.id)
    }
    this.handleDisplayRemoved = (...args: unknown[]) => {
      if (this.disposed) return
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display === undefined) return
      this.removeOverlayForDisplay(display.id)
      if (this.activeDisplayId === display.id || (this.activeDisplayId !== undefined && !this.entries.has(this.activeDisplayId))) {
        this.activeDisplayId = this.screenFacade.getPrimaryDisplay().id
      }
      this.syncOverlays(true)
      this.notifyDisplayChange('removed', display.id)
    }
    this.handleDisplayMetricsChanged = (...args: unknown[]) => {
      if (this.disposed) return
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display === undefined) return
      const entry = this.entries.get(display.id)
      if (entry === undefined) {
        this.createOverlayForDisplay(display)
      } else {
        entry.display = display
        if (!entry.window.isDestroyed()) entry.window.setBounds(display.bounds)
      }
      this.syncOverlays(true)
      this.notifyDisplayChange('metrics-changed', display.id)
    }

    this.screenFacade.on('display-added', this.handleDisplayAdded)
    this.screenFacade.on('display-removed', this.handleDisplayRemoved)
    this.screenFacade.on('display-metrics-changed', this.handleDisplayMetricsChanged)
  }

  /** Number of managed per-display overlay windows. */
  get size(): number { return this.entries.size }

  /**
   * Snapshot every managed overlay window for inspection and testing, reading real window visibility.
   * @returns Ordered list of overlay window snapshots.
   */
  snapshots(): readonly ScreenOverlayWindowSnapshot[] {
    return [...this.entries.values()].map(entry => ({
      displayId: entry.display.id,
      visible: this.isEntryReallyVisible(entry),
      bounds: entry.display.bounds,
    }))
  }

  /**
   * Check whether `candidate` is one of the managed per-display overlay windows.
   * @param candidate - Window instance to test.
   * @returns `true` when `candidate` is currently owned as an overlay window.
   */
  ownsWindow(candidate: unknown): boolean {
    for (const entry of this.entries.values()) {
      if (entry.window === candidate) return true
    }
    return false
  }

  /**
   * Retrieve the overlay window assigned to a specific display id.
   * @param displayId - Display identifier.
   * @returns Overlay window, or `undefined` when not present.
   */
  windowForDisplay(displayId: number): ScreenOverlayBrowserWindowLike | undefined {
    return this.entries.get(displayId)?.window
  }

  /**
   * Record target display and agent display name prior to reconciling overlay visibility.
   * @param displayId - Optional active display id for the session.
   * @param agentName - Optional display name rendered beside the agent's virtual cursor.
   */
  setTargetMetadata(displayId?: number, agentName?: string): void {
    if (this.disposed) return
    if (displayId !== undefined) this.activeDisplayId = displayId
    if (agentName !== undefined && agentName.trim().length > 0) {
      this.agentName = agentName.trim()
    }
  }

  /**
   * Record one `cua/activity` update without changing window visibility directly; call {@link ensure} to reconcile.
   * @param activity - Compact overlay activity update.
   */
  recordActivity(activity: ScreenOverlayActivity): void {
    if (this.disposed) return
    if (activity.agentName !== undefined && activity.agentName.trim().length > 0) {
      this.agentName = activity.agentName.trim()
    }
    const previousDisplayId = this.activeDisplayId
    let local = this.toDisplayLocal(activity)
    // Typing, scrolling or a screenshot without a position happens where the agent's cursor already is.
    if (POSITIONLESS_KINDS.has(local.kind) && local.point === undefined && local.bounds === undefined
      && this.activity.point !== undefined && (local.displayId === undefined || local.displayId === previousDisplayId)) {
      // Thinking follows an action at once; its target stays outlined and named until the next one.
      const target = local.kind !== 'think' ? {} : {
        ...(this.activity.bounds === undefined ? {} : { bounds: this.activity.bounds }),
        ...(this.activity.label === undefined ? {} : { label: this.activity.label }),
      }
      local = {
        ...target,
        ...local,
        point: this.activity.point,
        ...(local.agentColor === undefined && this.activity.agentColor !== undefined ? { agentColor: this.activity.agentColor } : {}),
      }
    }
    this.activity = local.point !== undefined && local.agentName === undefined
      ? { ...local, agentName: this.agentName }
      : local
    if (activity.displayId !== undefined) this.activeDisplayId = activity.displayId
  }

  /**
   * Reconcile per-display overlay windows against `state`: recreates destroyed or crashed overlay windows,
   * falls back to the primary display when `activeDisplayId` has no entry, restores/shows/raises the target
   * display's overlay, and hides all other overlays.
   * @param state - Desired overlay session state (`{ kind: 'idle' }` hides all overlays).
   * @param options - Optional target display, agent name, and forced topmost re-assertion.
   */
  ensure(
    state: ScreenState,
    options: { readonly displayId?: number; readonly agentName?: string; readonly force?: boolean } = {},
  ): void {
    if (this.disposed) return
    this.state = state
    this.setTargetMetadata(options.displayId, options.agentName)
    if (state.kind === 'idle' || state.kind === 'finished') {
      this.activity = { kind: 'idle' }
      this.activeDisplayId = undefined
    }
    this.syncOverlays(options.force === true)
    // Repainting state or resizing a display must not replay the click ripple or capture flash.
    if (this.activity.kind === 'click') this.activity = { ...this.activity, kind: 'move' }
    if (this.activity.kind === 'capture') this.activity = { ...this.activity, kind: 'idle' }
  }

  /**
   * Update the mirrored `screen/state` driving edge glow and overlay visibility.
   * @param state - Latest full-screen session state.
   * @param displayId - Optional active display id for the session.
   * @param agentName - Optional display name rendered beside the agent's virtual cursor.
   */
  updateState(state: ScreenState, displayId?: number, agentName?: string): void {
    this.ensure(state, {
      ...(displayId === undefined ? {} : { displayId }),
      ...(agentName === undefined ? {} : { agentName }),
    })
  }

  /**
   * Push one `cua/activity` update (cursor point, target bounds, label, teach marks) to the target display overlay.
   * @param activity - Compact overlay activity update.
   * @param state - Optional updated session state accompanying the activity.
   */
  updateActivity(activity: ScreenOverlayActivity, state?: ScreenState): void {
    if (this.disposed) return
    this.recordActivity(activity)
    this.ensure(state ?? this.state)
  }

  /**
   * Computer operations report positions across all screens; each overlay draws from its own top-left corner.
   * The display holding the point becomes the target.
   */
  private toDisplayLocal(activity: ScreenOverlayActivity): ScreenOverlayActivity {
    const { displayOrigin, ...rest } = activity
    if (displayOrigin !== undefined) return this.onDisplayAt(displayOrigin, rest)
    const { point, bounds } = activity
    const probe = point ?? bounds
    // A caller that names the display already gives positions inside it.
    if (probe === undefined || activity.displayId !== undefined) return activity
    const display = this.screenFacade.getAllDisplays().find(item =>
      probe.x >= item.bounds.x && probe.x < item.bounds.x + item.bounds.width
      && probe.y >= item.bounds.y && probe.y < item.bounds.y + item.bounds.height)
    if (display === undefined) return activity
    this.activeDisplayId = display.id
    const { x, y } = display.bounds
    return {
      ...activity,
      displayId: display.id,
      ...(point === undefined ? {} : { point: { x: point.x - x, y: point.y - y } }),
      ...(bounds === undefined ? {} : { bounds: { ...bounds, x: bounds.x - x, y: bounds.y - y } }),
    }
  }

  /**
   * Positions that arrive with their display's origin are already inside that display. Choose the display the origin
   * names, or else the one holding the position.
   */
  private onDisplayAt(origin: ScreenOverlayPoint, activity: ScreenOverlayActivity): ScreenOverlayActivity {
    const displays = this.screenFacade.getAllDisplays()
    const facade = this.screenFacade
    const match = driverDisplayToDip(origin, displays, this.platform,
      facade.dipToScreenPoint === undefined ? undefined : point => facade.dipToScreenPoint?.({ ...point }) ?? point)
    const { point, bounds } = activity
    if (match !== undefined) {
      const { display, pointScale: k } = match
      this.activeDisplayId = display.id
      return {
        ...activity,
        displayId: display.id,
        ...(point === undefined ? {} : { point: { x: point.x * k, y: point.y * k } }),
        ...(bounds === undefined ? {} : {
          bounds: { x: bounds.x * k, y: bounds.y * k, width: bounds.width * k, height: bounds.height * k } }),
      }
    }
    const probe = point ?? bounds
    const x = origin.x + (probe?.x ?? 0)
    const y = origin.y + (probe?.y ?? 0)
    const display = displays.find(item => x >= item.bounds.x && x < item.bounds.x + item.bounds.width
      && y >= item.bounds.y && y < item.bounds.y + item.bounds.height)
    if (display === undefined) return activity
    this.activeDisplayId = display.id
    return { ...activity, displayId: display.id }
  }

  /** Destroy every overlay window and detach all display-change listeners; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.screenFacade.off('display-added', this.handleDisplayAdded)
    this.screenFacade.off('display-removed', this.handleDisplayRemoved)
    this.screenFacade.off('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.suppressClosed = true
    try {
      for (const entry of this.entries.values()) {
        entry.visible = false
        if (!entry.window.isDestroyed()) {
          entry.level.restore(entry.window)
          entry.window.destroy()
        }
      }
    } finally {
      this.suppressClosed = false
    }
    this.entries.clear()
  }

  private isEntryDead(entry: OverlayEntry): boolean {
    return entry.window.isDestroyed()
      || entry.rendererGone
      || entry.window.webContents.isDestroyed?.() === true
      || entry.window.webContents.isCrashed?.() === true
  }

  private isEntryReallyVisible(entry: OverlayEntry): boolean {
    if (this.isEntryDead(entry) || entry.window.isMinimized?.() === true) return false
    return typeof entry.window.isVisible === 'function' ? entry.window.isVisible() : entry.visible
  }

  private buildOverlayWindow(display: ScreenDisplayInfo, getEntry: () => OverlayEntry | undefined): ScreenOverlayBrowserWindowLike {
    const window = this.createWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      show: false,
      transparent: true,
      frame: false,
      focusable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: this.platform !== 'darwin',
      hasShadow: false,
      resizable: false,
      movable: false,
      // A macOS panel also draws over another app's full-screen Space.
      ...(this.platform === 'darwin' ? { enableLargerThanScreen: true, type: 'panel' } : {}),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    window.setIgnoreMouseEvents(true)
    if (this.platform === 'darwin') {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    } else if (this.platform === 'linux') {
      window.setVisibleOnAllWorkspaces(true)
    }
    window.setContentProtection(true)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedOverlayUrl(url, this.documentHref)) event.preventDefault()
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      const entry = getEntry()
      if (this.disposed || entry === undefined || entry.window !== window || details?.reason === 'clean-exit') return
      entry.rendererGone = true
      entry.visible = false
      entry.lastPayloadKey = undefined
      this.traceEntry(entry, 'render-process-gone')
      this.notifyWindowAnomaly()
    })
    window.webContents.on('unresponsive', () => {
      const entry = getEntry()
      if (this.disposed || entry === undefined || entry.window !== window) return
      entry.rendererGone = true
      entry.visible = false
      entry.lastPayloadKey = undefined
      this.traceEntry(entry, 'unresponsive')
      this.notifyWindowAnomaly()
    })
    window.on?.('hide', () => {
      const entry = getEntry()
      if (this.disposed || this.suppressHide || entry === undefined || entry.window !== window) return
      if (entry.visible) {
        entry.visible = false
        this.traceEntry(entry, 'external-hide')
        this.notifyWindowAnomaly()
      }
    })
    window.on?.('minimize', () => {
      const entry = getEntry()
      if (this.disposed || entry === undefined || entry.window !== window) return
      if (entry.visible) {
        this.traceEntry(entry, 'external-minimize')
        this.notifyWindowAnomaly()
      }
    })
    window.on?.('closed', () => {
      const entry = getEntry()
      if (this.disposed || this.suppressClosed || entry === undefined || entry.window !== window) return
      entry.visible = false
      entry.lastPayloadKey = undefined
      this.traceEntry(entry, 'closed')
      this.notifyWindowAnomaly()
    })
    void window.loadURL(this.documentUrl).then(() => {
      const entry = getEntry()
      // The first activity or recreated state may have arrived before the canvas subscribed.
      if (!this.disposed && entry !== undefined && entry.window === window && entry.visible) {
        entry.lastPayloadKey = undefined
        this.syncOverlays()
      }
    }).catch((error: unknown) => {
      if (!this.disposed) console.warn(`screen overlay: failed loading document for display ${display.id}`, error)
    })
    return window
  }

  private createOverlayForDisplay(display: ScreenDisplayInfo): void {
    const existing = this.entries.get(display.id)
    if (existing !== undefined) {
      existing.display = display
      if (!this.isEntryDead(existing)) existing.window.setBounds(display.bounds)
      return
    }
    const created: { entry?: OverlayEntry } = {}
    const window = this.buildOverlayWindow(display, () => created.entry)
    const entry: OverlayEntry = {
      display,
      window,
      level: new ScreenWindowLevelController(),
      visible: false,
      rendererGone: false,
      lastPayloadKey: undefined,
    }
    created.entry = entry
    this.entries.set(display.id, entry)
  }

  private recreateOverlayEntry(entry: OverlayEntry): void {
    if (!entry.window.isDestroyed()) {
      this.suppressClosed = true
      try {
        entry.level.restore(entry.window)
        entry.window.destroy()
      } finally {
        this.suppressClosed = false
      }
    }
    entry.window = this.buildOverlayWindow(entry.display, () => this.entries.get(entry.display.id))
    entry.level = new ScreenWindowLevelController()
    entry.visible = false
    entry.rendererGone = false
    entry.lastPayloadKey = undefined
    this.traceEntry(entry, 'recreate')
  }

  private removeOverlayForDisplay(displayId: number): void {
    const entry = this.entries.get(displayId)
    if (entry === undefined) return
    this.entries.delete(displayId)
    entry.visible = false
    if (!entry.window.isDestroyed()) {
      this.suppressClosed = true
      try {
        entry.level.restore(entry.window)
        entry.window.destroy()
      } finally {
        this.suppressClosed = false
      }
    }
  }

  private traceEntry(entry: OverlayEntry, event: string): void {
    if (!this.windowTrace.enabled) return
    this.windowTrace.record({
      at: Date.now(),
      role: 'overlay',
      event,
      level: entry.level.level ?? 'normal',
      visible: entry.visible,
      focused: false,
      focusable: false,
      bounds: entry.display.bounds,
      stateKind: this.state.kind,
    })
  }

  private syncDisplayEntries(): void {
    const displays = this.screenFacade.getAllDisplays()
    const presentIds = new Set<number>()
    for (const display of displays) {
      presentIds.add(display.id)
      const existing = this.entries.get(display.id)
      if (existing === undefined) {
        this.createOverlayForDisplay(display)
      } else {
        existing.display = display
      }
    }
    for (const id of [...this.entries.keys()]) {
      if (!presentIds.has(id)) {
        this.removeOverlayForDisplay(id)
      }
    }
  }

  private resolveTargetDisplayId(): number {
    if (this.activeDisplayId !== undefined && this.entries.has(this.activeDisplayId)) {
      return this.activeDisplayId
    }
    const primaryId = this.screenFacade.getPrimaryDisplay().id
    if (this.entries.has(primaryId)) return primaryId
    const first = this.entries.keys().next()
    return first.done ? primaryId : first.value
  }

  private syncOverlays(force = false): void {
    if (this.disposed) return
    this.syncDisplayEntries()
    const targetDisplayId = this.resolveTargetDisplayId()
    const visible = overlayShouldBeVisible(this.state, this.activity)
    const displayState: ScreenState = this.state.kind === 'review'
      ? { kind: 'review', approval: this.state.approval }
      : this.state
    for (const entry of this.entries.values()) {
      const isTarget = visible && entry.display.id === targetDisplayId
      if (this.isEntryDead(entry)) {
        if (!isTarget) {
          entry.visible = false
          entry.lastPayloadKey = undefined
          continue
        }
        this.recreateOverlayEntry(entry)
      }
      const wasMinimized = entry.window.isMinimized?.() === true
      const reallyVisible = !wasMinimized && (typeof entry.window.isVisible === 'function' ? entry.window.isVisible() : entry.visible)
      if (!isTarget && !entry.visible && !reallyVisible) continue

      const payload: ScreenOverlayUpdatePayload = {
        displayId: entry.display.id,
        scaleFactor: entry.display.scaleFactor,
        state: isTarget ? displayState : { kind: 'idle' },
        activity: isTarget ? this.activity : { kind: 'idle' },
      }
      const payloadKey = JSON.stringify(payload)
      if (payloadKey !== entry.lastPayloadKey || !reallyVisible || !entry.visible) {
        entry.window.webContents.send(SCREEN_OVERLAY_IPC.update, payload)
        entry.lastPayloadKey = payloadKey
      }

      if (isTarget) {
        if (wasMinimized) entry.window.restore?.()
        if (!entry.visible || !reallyVisible) {
          const raised = entry.level.apply(entry.window, this.state, force || entry.visible)
          entry.window.showInactive()
          entry.window.setBounds(entry.display.bounds)
          entry.window.moveTop?.()
          entry.visible = true
          this.traceEntry(entry, 'show')
          void raised
        } else {
          if (force) entry.window.setBounds(entry.display.bounds)
          const raised = entry.level.apply(entry.window, this.state, force)
          if (raised) this.traceEntry(entry, 'level')
          if (force || raised) entry.window.moveTop?.()
        }
      } else if (entry.visible || reallyVisible) {
        this.suppressHide = true
        try {
          entry.window.hide()
        } finally {
          this.suppressHide = false
        }
        entry.level.restore(entry.window)
        entry.visible = false
        entry.lastPayloadKey = undefined
        this.traceEntry(entry, 'hide')
      }
    }
  }

  private notifyWindowAnomaly(): void {
    try {
      this.onWindowAnomaly?.()
    } catch (error) {
      console.error('screen overlay: window anomaly listener failed', error)
    }
  }

  private notifyDisplayChange(kind: 'added' | 'removed' | 'metrics-changed', displayId: number): void {
    try {
      this.onDisplayChange?.({ kind, displayId })
    } catch (error) {
      console.error('screen overlay: display change listener failed', error)
    }
  }
}
