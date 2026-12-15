/** Per-display hidden click-through transparent overlay windows rendering cursor, bounds, teach marks, and edge glow. */

import {
  BrowserWindow,
  screen,
  type BrowserWindowConstructorOptions,
} from 'electron'
import type {
  ScreenOverlayActivity,
  ScreenOverlayBounds,
  ScreenState,
} from './host-protocol.ts'
import {
  SCREEN_OVERLAY_HOST,
  SCREEN_OVERLAY_IPC,
  SCREEN_OVERLAY_URL,
  type ScreenOverlayUpdatePayload,
} from './screen-ipc.ts'
import type { ScreenDisplayFacade, ScreenDisplayInfo } from './screen-bar-window.ts'

/** Minimal `BrowserWindow` surface controlled by {@link ScreenOverlayWindowManager}. */
export interface ScreenOverlayBrowserWindowLike {
  readonly webContents: {
    send(channel: string, ...args: unknown[]): void
    setWindowOpenHandler(handler: (details: { readonly url: string }) => { readonly action: 'deny' }): void
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): unknown
  }
  showInactive(): void
  hide(): void
  destroy(): void
  isDestroyed(): boolean
  setBounds(bounds: ScreenOverlayBounds): void
  setIgnoreMouseEvents(ignore: boolean): void
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void
  setVisibleOnAllWorkspaces(visible: boolean, options?: { readonly visibleOnFullScreen?: boolean }): void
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
  /** Optional listener notified when a display is added, removed, or resized. */
  readonly onDisplayChange?: (change: { readonly kind: 'added' | 'removed' | 'metrics-changed'; readonly displayId: number }) => void
}

interface OverlayEntry {
  display: ScreenDisplayInfo
  readonly window: ScreenOverlayBrowserWindowLike
  visible: boolean
}

function isAllowedOverlayUrl(candidate: string, expectedOrigin: string): boolean {
  try {
    return new URL(candidate).origin === expectedOrigin
  } catch (_error) {
    // Reject malformed URLs before comparing origins.
    return false
  }
}

function overlayShouldBeVisible(state: ScreenState, activity: ScreenOverlayActivity): boolean {
  if (state.kind === 'teaching') return true
  if (state.kind === 'working' || state.kind === 'paused' || state.kind === 'review' || state.kind === 'ready') return true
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

  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  let reducedMotion = motionQuery ? motionQuery.matches : false
  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', (event) => { reducedMotion = event.matches; scheduleFrame() })
  }

  let current = { displayId: 0, scaleFactor: window.devicePixelRatio || 1, state: { kind: 'idle' }, activity: { kind: 'idle' } }
  let cursor = null
  let targetCursor = null
  let rafId = 0

  function resizeCanvas() {
    const dpr = Math.max(1, window.devicePixelRatio || current.scaleFactor || 1)
    const width = Math.max(1, window.innerWidth)
    const height = Math.max(1, window.innerHeight)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  function glowColor(kind) {
    if (kind === 'working') return 'rgba(99, 102, 241, 0.72)'
    if (kind === 'paused' || kind === 'review') return 'rgba(245, 158, 11, 0.78)'
    if (kind === 'teaching' || kind === 'ready') return 'rgba(59, 130, 246, 0.68)'
    return null
  }

  function draw(now) {
    rafId = 0
    const width = window.innerWidth
    const height = window.innerHeight
    ctx.clearRect(0, 0, width, height)

    const color = glowColor(current.state.kind)
    const pulse = reducedMotion ? 1 : 0.78 + 0.22 * Math.sin(now / 550)
    if (color) {
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = 6
      ctx.globalAlpha = pulse
      ctx.strokeRect(3, 3, Math.max(0, width - 6), Math.max(0, height - 6))
      ctx.restore()
    }

    const activity = current.activity || { kind: 'idle' }
    if (activity.bounds) {
      ctx.save()
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.92)'
      ctx.fillStyle = 'rgba(99, 102, 241, 0.14)'
      ctx.lineWidth = 2
      ctx.fillRect(activity.bounds.x, activity.bounds.y, activity.bounds.width, activity.bounds.height)
      ctx.strokeRect(activity.bounds.x, activity.bounds.y, activity.bounds.width, activity.bounds.height)
      ctx.restore()
    }

    const marks = (activity.marks && activity.marks.length > 0)
      ? activity.marks
      : (current.state.kind === 'teaching' ? current.state.marks : [])
    for (const mark of marks || []) {
      const cx = mark.x + mark.width / 2
      const cy = mark.y + mark.height / 2
      ctx.save()
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.95)'
      ctx.lineWidth = 2
      ctx.strokeRect(mark.x, mark.y, mark.width, mark.height)
      ctx.fillStyle = '#2563eb'
      ctx.beginPath()
      ctx.arc(cx, cy, 13, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(mark.n), cx, cy)
      ctx.restore()
    }

    let moving = false
    if (targetCursor) {
      if (!cursor || reducedMotion) {
        cursor = { x: targetCursor.x, y: targetCursor.y }
      } else {
        const dx = targetCursor.x - cursor.x
        const dy = targetCursor.y - cursor.y
        if (Math.hypot(dx, dy) < 0.75) {
          cursor = { x: targetCursor.x, y: targetCursor.y }
        } else {
          cursor = { x: cursor.x + dx * 0.35, y: cursor.y + dy * 0.35 }
          moving = true
        }
      }
      ctx.save()
      ctx.fillStyle = '#4f46e5'
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cursor.x, cursor.y, 7, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      if (activity.label) {
        ctx.font = '500 12px -apple-system, BlinkMacSystemFont, sans-serif'
        const textWidth = ctx.measureText(activity.label).width
        const px = Math.min(width - textWidth - 24, cursor.x + 14)
        const py = Math.max(12, cursor.y - 12)
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)'
        ctx.fillRect(px, py, textWidth + 14, 22)
        ctx.fillStyle = '#f8fafc'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(activity.label, px + 7, py + 11)
      }
      ctx.restore()
    }

    if ((!reducedMotion && color !== null) || moving) {
      rafId = window.requestAnimationFrame(draw)
    }
  }

  function scheduleFrame() {
    if (rafId !== 0) return
    rafId = window.requestAnimationFrame(draw)
  }

  window.addEventListener('resize', () => { resizeCanvas(); scheduleFrame() })
  resizeCanvas()
  bridge.subscribe((payload) => {
    current = payload
    targetCursor = payload && payload.activity && payload.activity.point ? payload.activity.point : null
    if (!targetCursor) cursor = null
    if (rafId !== 0) { window.cancelAnimationFrame(rafId); rafId = 0 }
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
  private readonly documentOrigin: string
  private readonly createWindow: (options: BrowserWindowConstructorOptions) => ScreenOverlayBrowserWindowLike
  private readonly screenFacade: ScreenDisplayFacade
  private readonly onDisplayChange: ScreenOverlayWindowManagerOptions['onDisplayChange']
  private readonly entries = new Map<number, OverlayEntry>()
  private readonly handleDisplayAdded: (...args: unknown[]) => void
  private readonly handleDisplayRemoved: (...args: unknown[]) => void
  private readonly handleDisplayMetricsChanged: (...args: unknown[]) => void
  private state: ScreenState = { kind: 'idle' }
  private activity: ScreenOverlayActivity = { kind: 'idle' }
  private activeDisplayId: number | undefined
  private disposed = false

  /** @param options - Preload path, platform, and display/window factories. */
  constructor(options: ScreenOverlayWindowManagerOptions) {
    this.platform = options.platform ?? process.platform
    this.preloadPath = options.preloadPath
    this.documentUrl = options.documentUrl ?? SCREEN_OVERLAY_URL
    this.documentOrigin = new URL(this.documentUrl).origin
    this.createWindow = options.createWindow ?? (windowOptions => new BrowserWindow(windowOptions))
    this.screenFacade = options.screenFacade ?? screen
    this.onDisplayChange = options.onDisplayChange

    for (const display of this.screenFacade.getAllDisplays()) {
      this.createOverlayForDisplay(display)
    }

    this.handleDisplayAdded = (...args: unknown[]) => {
      if (this.disposed) return
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display === undefined) return
      this.createOverlayForDisplay(display)
      this.notifyDisplayChange('added', display.id)
    }
    this.handleDisplayRemoved = (...args: unknown[]) => {
      if (this.disposed) return
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display === undefined) return
      this.removeOverlayForDisplay(display.id)
      if (this.activeDisplayId === display.id) {
        this.activeDisplayId = this.screenFacade.getPrimaryDisplay().id
        this.syncOverlays()
      }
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
      this.syncOverlays()
      this.notifyDisplayChange('metrics-changed', display.id)
    }

    this.screenFacade.on('display-added', this.handleDisplayAdded)
    this.screenFacade.on('display-removed', this.handleDisplayRemoved)
    this.screenFacade.on('display-metrics-changed', this.handleDisplayMetricsChanged)
  }

  /** Number of managed per-display overlay windows. */
  get size(): number { return this.entries.size }

  /**
   * Snapshot every managed overlay window for inspection and testing.
   * @returns Ordered list of overlay window snapshots.
   */
  snapshots(): readonly ScreenOverlayWindowSnapshot[] {
    return [...this.entries.values()].map(entry => ({
      displayId: entry.display.id,
      visible: entry.visible,
      bounds: entry.display.bounds,
    }))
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
   * Update the mirrored `screen/state` driving edge glow and overlay visibility.
   * @param state - Latest full-screen session state.
   * @param displayId - Optional active display id for the session.
   */
  updateState(state: ScreenState, displayId?: number): void {
    if (this.disposed) return
    this.state = state
    if (displayId !== undefined) this.activeDisplayId = displayId
    if (state.kind === 'idle' || state.kind === 'finished') {
      this.activity = { kind: 'idle' }
    }
    this.syncOverlays()
  }

  /**
   * Push one `cua/activity` update (cursor point, target bounds, label, teach marks) to the target display overlay.
   * @param activity - Compact overlay activity update.
   * @param state - Optional updated session state accompanying the activity.
   */
  updateActivity(activity: ScreenOverlayActivity, state?: ScreenState): void {
    if (this.disposed) return
    this.activity = activity
    if (state !== undefined) this.state = state
    if (activity.displayId !== undefined) this.activeDisplayId = activity.displayId
    this.syncOverlays()
  }

  /** Destroy every overlay window and detach all display-change listeners; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.screenFacade.off('display-added', this.handleDisplayAdded)
    this.screenFacade.off('display-removed', this.handleDisplayRemoved)
    this.screenFacade.off('display-metrics-changed', this.handleDisplayMetricsChanged)
    for (const entry of this.entries.values()) {
      entry.visible = false
      if (!entry.window.isDestroyed()) entry.window.destroy()
    }
    this.entries.clear()
  }

  private createOverlayForDisplay(display: ScreenDisplayInfo): void {
    const existing = this.entries.get(display.id)
    if (existing !== undefined) {
      existing.display = display
      if (!existing.window.isDestroyed()) existing.window.setBounds(display.bounds)
      return
    }
    const window = this.createWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      show: false,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    window.setIgnoreMouseEvents(true)
    window.setAlwaysOnTop(true, 'screen-saver')
    if (this.platform === 'darwin') {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    window.setContentProtection(true)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedOverlayUrl(url, this.documentOrigin)) event.preventDefault()
    })
    const entry: OverlayEntry = { display, window, visible: false }
    this.entries.set(display.id, entry)
    void window.loadURL(this.documentUrl).catch((error: unknown) => {
      if (!this.disposed) console.warn(`screen overlay: failed loading document for display ${display.id}`, error)
    })
  }

  private removeOverlayForDisplay(displayId: number): void {
    const entry = this.entries.get(displayId)
    if (entry === undefined) return
    this.entries.delete(displayId)
    entry.visible = false
    if (!entry.window.isDestroyed()) entry.window.destroy()
  }

  private syncOverlays(): void {
    const targetDisplayId = this.activeDisplayId ?? this.screenFacade.getPrimaryDisplay().id
    const visible = overlayShouldBeVisible(this.state, this.activity)
    for (const entry of this.entries.values()) {
      if (entry.window.isDestroyed()) continue
      const isTarget = visible && entry.display.id === targetDisplayId
      const payload: ScreenOverlayUpdatePayload = {
        displayId: entry.display.id,
        scaleFactor: entry.display.scaleFactor,
        state: isTarget ? this.state : { kind: 'idle' },
        activity: isTarget ? this.activity : { kind: 'idle' },
      }
      entry.window.webContents.send(SCREEN_OVERLAY_IPC.update, payload)
      if (isTarget) {
        if (!entry.visible) {
          entry.window.showInactive()
          entry.visible = true
        }
      } else if (entry.visible) {
        entry.window.hide()
        entry.visible = false
      }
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
