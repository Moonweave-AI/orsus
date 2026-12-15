/** Pre-created hidden frameless screen bar window with focus discipline, per-display snapping, and binary audio IPC. */

import {
  BrowserWindow,
  ipcMain,
  screen,
  type BrowserWindowConstructorOptions,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import {
  encodeScreenAudioFrame,
  parseScreenAudioFrameMetadata,
  parseScreenBarCommand,
  type ScreenBarCommand,
  type ScreenBarSnapPosition,
  type ScreenCommandMessage,
  type ScreenOverlayBounds,
  type ScreenState,
} from './host-protocol.ts'
import {
  SCREEN_BAR_HOST,
  SCREEN_BAR_IPC,
  SCREEN_BAR_URL,
  type ScreenBarStateSnapshot,
} from './screen-ipc.ts'

/** Validated layout geometry defaults for the floating screen bar window. */
export interface ScreenBarLayoutConfig {
  readonly pillWidth: number
  readonly pillHeight: number
  readonly maxSheetHeight: number
  readonly topMargin: number
  readonly edgeMargin: number
}

/** Optional overrides supplied to {@link resolveScreenBarLayoutConfig}. */
export interface ScreenBarLayoutConfigInput {
  readonly pillWidth?: number
  readonly pillHeight?: number
  readonly maxSheetHeight?: number
  readonly topMargin?: number
  readonly edgeMargin?: number
}

/** Default floating bar pill width in display points. */
export const DEFAULT_SCREEN_BAR_PILL_WIDTH = 560

/** Default floating bar pill height in display points. */
export const DEFAULT_SCREEN_BAR_PILL_HEIGHT = 56

/** Default maximum expandable sheet height below the bar in display points. */
export const DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT = 360

/** Default vertical margin from the display work area top in display points. */
export const DEFAULT_SCREEN_BAR_TOP_MARGIN = 16

/** Default horizontal inset for left/right snapped bar positions in display points. */
export const DEFAULT_SCREEN_BAR_EDGE_MARGIN = 16

/** Display metrics subset needed to position and track the bar across monitors. */
export interface ScreenDisplayInfo {
  readonly id: number
  readonly bounds: ScreenOverlayBounds
  readonly workArea: ScreenOverlayBounds
  readonly scaleFactor: number
}

/** Minimal `screen` module facade injected for deterministic display tests. */
export interface ScreenDisplayFacade {
  getPrimaryDisplay(): ScreenDisplayInfo
  getAllDisplays(): readonly ScreenDisplayInfo[]
  on(event: 'display-added' | 'display-removed' | 'display-metrics-changed', listener: (...args: unknown[]) => void): unknown
  off(event: 'display-added' | 'display-removed' | 'display-metrics-changed', listener: (...args: unknown[]) => void): unknown
}

/** Minimal `BrowserWindow` surface controlled by {@link ScreenBarWindow}. */
export interface ScreenBarBrowserWindowLike {
  readonly webContents: {
    readonly mainFrame: { readonly url: string }
    send(channel: string, ...args: unknown[]): void
    setWindowOpenHandler(handler: (details: { readonly url: string }) => { readonly action: 'deny' }): void
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): unknown
    isDestroyed?(): boolean
  }
  show(): void
  showInactive(): void
  hide(): void
  focus(): void
  destroy(): void
  isDestroyed(): boolean
  isVisible(): boolean
  setBounds(bounds: ScreenOverlayBounds): void
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void
  setVisibleOnAllWorkspaces(visible: boolean, options?: { readonly visibleOnFullScreen?: boolean }): void
  setContentProtection(enable: boolean): void
  loadURL(url: string): Promise<void>
}

/** Minimal `ipcMain` facade injected for deterministic unit tests. */
export interface ScreenBarIpcMainFacade {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown
  off(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown
}

/** Options for constructing {@link ScreenBarWindow}. */
export interface ScreenBarWindowOptions {
  /** Absolute path to the compiled `screen-bar-preload.cjs` bundle. */
  readonly preloadPath: string
  /** Optional document URL override (for example `client-ui-screen-bar`); defaults to {@link SCREEN_BAR_URL}. */
  readonly documentUrl?: string
  /** Optional layout geometry overrides resolved via {@link resolveScreenBarLayoutConfig}. */
  readonly layout?: ScreenBarLayoutConfigInput
  /** Target platform; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Injectable window constructor factory; defaults to Electron's `BrowserWindow`. */
  readonly createWindow?: (options: BrowserWindowConstructorOptions) => ScreenBarBrowserWindowLike
  /** Injectable `screen` module facade; defaults to Electron's `screen`. */
  readonly screenFacade?: ScreenDisplayFacade
  /** Injectable `ipcMain` facade; defaults to Electron's `ipcMain`. */
  readonly ipcMainFacade?: ScreenBarIpcMainFacade
  /** Clock used to timestamp forwarded bar commands; defaults to `Date.now`. */
  readonly now?: () => number
  /** Receives validated bar commands to forward to the Host. */
  readonly onCommand?: (message: ScreenCommandMessage) => void
  /** Receives binary-framed PCM audio packets without JSON stringification. */
  readonly onAudioFrame?: (packet: Uint8Array) => void
  /** Receives bar visibility changes so tray labels stay synchronized. */
  readonly onVisibilityChange?: (visible: boolean) => void
}

function assertPositiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`screen bar layout: ${name} must be a positive finite number`)
  }
  return Math.round(value)
}

function assertNonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`screen bar layout: ${name} must be a non-negative finite number`)
  }
  return Math.round(value)
}

/**
 * Resolve and validate layout geometry for the floating screen bar window.
 * @param input - Optional layout dimension overrides.
 * @returns Validated complete layout configuration.
 */
export function resolveScreenBarLayoutConfig(input: ScreenBarLayoutConfigInput = {}): ScreenBarLayoutConfig {
  return {
    pillWidth: assertPositiveFinite(input.pillWidth ?? DEFAULT_SCREEN_BAR_PILL_WIDTH, 'pillWidth'),
    pillHeight: assertPositiveFinite(input.pillHeight ?? DEFAULT_SCREEN_BAR_PILL_HEIGHT, 'pillHeight'),
    maxSheetHeight: assertNonNegativeFinite(input.maxSheetHeight ?? DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT, 'maxSheetHeight'),
    topMargin: assertNonNegativeFinite(input.topMargin ?? DEFAULT_SCREEN_BAR_TOP_MARGIN, 'topMargin'),
    edgeMargin: assertNonNegativeFinite(input.edgeMargin ?? DEFAULT_SCREEN_BAR_EDGE_MARGIN, 'edgeMargin'),
  }
}

/**
 * Compute snapped window bounds for one display work area and sheet height.
 * @param display - Target display metrics.
 * @param snap - Horizontal snap position (`left`, `center`, or `right`).
 * @param sheetHeight - Unclamped requested sheet height below the pill.
 * @param layout - Validated layout configuration.
 * @returns Clamped window rectangle in display points.
 */
export function computeScreenBarBounds(
  display: ScreenDisplayInfo,
  snap: ScreenBarSnapPosition,
  sheetHeight: number,
  layout: ScreenBarLayoutConfig,
): ScreenOverlayBounds {
  const clampedSheet = Math.max(0, Math.min(layout.maxSheetHeight, Math.round(Number.isFinite(sheetHeight) ? sheetHeight : 0)))
  const width = Math.min(layout.pillWidth, Math.max(1, Math.round(display.workArea.width)))
  const height = layout.pillHeight + clampedSheet
  const minX = Math.round(display.workArea.x)
  const maxX = Math.max(minX, Math.round(display.workArea.x + display.workArea.width - width))
  let rawX: number
  switch (snap) {
    case 'left':
      rawX = Math.round(display.workArea.x + layout.edgeMargin)
      break
    case 'center':
      rawX = Math.round(display.workArea.x + (display.workArea.width - width) / 2)
      break
    case 'right':
      rawX = Math.round(display.workArea.x + display.workArea.width - width - layout.edgeMargin)
      break
  }
  const x = Math.max(minX, Math.min(maxX, rawX))
  const y = Math.round(display.workArea.y + layout.topMargin)
  return { x, y, width, height }
}

function stateAllowsFocus(state: ScreenState, focusInput: boolean): boolean {
  switch (state.kind) {
    case 'review':
      return true
    case 'ready':
    case 'teaching':
      return focusInput || state.inputMode === 'text'
    case 'working':
    case 'paused':
    case 'finished':
    case 'idle':
      return false
  }
}

function isAllowedBarDocumentUrl(candidate: string, expectedOrigin: string): boolean {
  try {
    return new URL(candidate).origin === expectedOrigin
  } catch (_error) {
    // Reject malformed URLs before comparing origins.
    return false
  }
}

const FALLBACK_BAR_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orsus Screen Bar</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  #root { width: 100%; height: 100%; display: flex; align-items: flex-start; justify-content: center; box-sizing: border-box; }
  .pill { width: 560px; height: 56px; border-radius: 999px; background: rgba(20, 22, 28, 0.88); color: #f8fafc; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; box-sizing: border-box; border: 1px solid rgba(255, 255, 255, 0.14); }
  .status { font-size: 13px; font-weight: 500; letter-spacing: 0.01em; }
</style>
</head>
<body>
<div id="root"><div class="pill" data-screen-bar-fallback="true"><span class="status" id="status">Orsus Screen</span></div></div>
<script>
(() => {
  const bridge = window.orsusScreenBar
  const statusEl = document.getElementById('status')
  if (!bridge || !statusEl) return
  const render = (snapshot) => {
    if (!snapshot || !snapshot.state) return
    statusEl.textContent = snapshot.state.kind
  }
  void bridge.screen.state.get().then(render).catch(() => undefined)
  bridge.screen.state.subscribe(render)
})()
</script>
</body>
</html>
`

/**
 * Serve the minimal fallback screen-bar shell document for `orsus-app://screen-bar/`.
 * Ready for `client-ui-screen-bar` to replace while booting cleanly with zero console errors.
 * @param request - Incoming custom-protocol request targeting the `screen-bar` host.
 * @returns HTTP response with strict CSP headers.
 */
export function serveScreenBarDocument(request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const url = new URL(request.url)
  if (url.hostname !== SCREEN_BAR_HOST || (url.pathname !== '/' && url.pathname !== '/index.html')) {
    return new Response(null, { status: 404 })
  }
  return new Response(request.method === 'HEAD' ? null : FALLBACK_BAR_HTML, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'",
    },
  })
}

/**
 * Owns the pre-created hidden frameless screen bar `BrowserWindow`, per-display snap memory,
 * strict focus discipline, and sandboxed IPC handlers.
 */
export class ScreenBarWindow {
  private readonly layout: ScreenBarLayoutConfig
  private readonly platform: NodeJS.Platform
  private readonly screenFacade: ScreenDisplayFacade
  private readonly ipcMainFacade: ScreenBarIpcMainFacade
  private readonly now: () => number
  private readonly onCommand: ((message: ScreenCommandMessage) => void) | undefined
  private readonly onAudioFrame: ((packet: Uint8Array) => void) | undefined
  private readonly onVisibilityChange: ((visible: boolean) => void) | undefined
  private readonly documentUrl: string
  private readonly documentOrigin: string
  private readonly snapByDisplay = new Map<number, ScreenBarSnapPosition>()
  private readonly handleAudioFrameIpc: (event: IpcMainEvent, metadata: unknown, bytes: unknown) => void
  private readonly handleContentHeightIpc: (event: IpcMainEvent, sheetHeight: unknown) => void
  private readonly handleDisplayMetricsChanged: (...args: unknown[]) => void
  private readonly handleDisplayRemoved: (...args: unknown[]) => void
  private window: ScreenBarBrowserWindowLike | undefined
  private state: ScreenState = { kind: 'idle' }
  private sessionId: string | undefined
  private displayId: number
  private sheetHeight = 0
  private visible = false
  private currentBounds: ScreenOverlayBounds
  private disposed = false

  /** @param options - Preload path, layout config, platform/window facades, and host callbacks. */
  constructor(options: ScreenBarWindowOptions) {
    this.layout = resolveScreenBarLayoutConfig(options.layout)
    this.platform = options.platform ?? process.platform
    this.screenFacade = options.screenFacade ?? screen
    this.ipcMainFacade = options.ipcMainFacade ?? ipcMain
    this.now = options.now ?? (() => Date.now())
    this.onCommand = options.onCommand
    this.onAudioFrame = options.onAudioFrame
    this.onVisibilityChange = options.onVisibilityChange
    this.documentUrl = options.documentUrl ?? SCREEN_BAR_URL
    this.documentOrigin = new URL(this.documentUrl).origin

    const primary = this.screenFacade.getPrimaryDisplay()
    this.displayId = primary.id
    this.currentBounds = computeScreenBarBounds(primary, 'center', 0, this.layout)

    const createWindow = options.createWindow ?? (windowOptions => new BrowserWindow(windowOptions))
    const window = createWindow({
      x: this.currentBounds.x,
      y: this.currentBounds.y,
      width: this.currentBounds.width,
      height: this.currentBounds.height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    window.setAlwaysOnTop(true, 'screen-saver')
    if (this.platform === 'darwin') {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    window.setContentProtection(true)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedBarDocumentUrl(url, this.documentOrigin)) event.preventDefault()
    })
    this.window = window

    this.ipcMainFacade.handle(SCREEN_BAR_IPC.stateGet, (event) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      return this.snapshot()
    })
    this.ipcMainFacade.handle(SCREEN_BAR_IPC.command, (event, rawCommand: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const command = parseScreenBarCommand(rawCommand)
      if (command === undefined) throw new Error('screen bar: invalid command payload')
      this.applyRendererCommand(command)
    })

    this.handleAudioFrameIpc = (event, rawMetadata: unknown, rawBytes: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      const metadata = parseScreenAudioFrameMetadata(rawMetadata)
      if (metadata === undefined) return
      const pcmBytes = rawBytes instanceof Uint8Array
        ? rawBytes
        : rawBytes instanceof ArrayBuffer
          ? new Uint8Array(rawBytes)
          : undefined
      if (pcmBytes === undefined) return
      try {
        const packet = encodeScreenAudioFrame({ ...metadata, pcm: pcmBytes })
        this.onAudioFrame?.(packet)
      } catch (error) {
        console.warn('screen bar: dropped invalid binary audio frame', error)
      }
    }
    this.handleContentHeightIpc = (event, rawHeight: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight) || rawHeight < 0) return
      this.setSheetHeight(rawHeight)
    }
    this.ipcMainFacade.on(SCREEN_BAR_IPC.audioFrame, this.handleAudioFrameIpc)
    this.ipcMainFacade.on(SCREEN_BAR_IPC.contentHeight, this.handleContentHeightIpc)

    this.handleDisplayMetricsChanged = (...args: unknown[]) => {
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display !== undefined && display.id === this.displayId) {
        this.repositionOnDisplay(display)
      }
    }
    this.handleDisplayRemoved = (...args: unknown[]) => {
      const removed = args[1] as ScreenDisplayInfo | undefined
      if (removed !== undefined && removed.id === this.displayId) {
        const fallback = this.screenFacade.getPrimaryDisplay()
        this.displayId = fallback.id
        this.repositionOnDisplay(fallback)
      }
    }
    this.screenFacade.on('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenFacade.on('display-removed', this.handleDisplayRemoved)

    void window.loadURL(this.documentUrl).catch((error: unknown) => {
      if (!this.disposed) console.warn('screen bar: failed loading document', error)
    })
  }

  /** Whether the bar window is currently visible. */
  get isVisible(): boolean { return this.visible }

  /** Display id currently hosting the bar window. */
  get currentDisplayId(): number { return this.displayId }

  /** Latest computed bounds of the bar window. */
  get bounds(): ScreenOverlayBounds { return this.currentBounds }

  /** Latest session state mirrored to the bar window. */
  get currentState(): ScreenState { return this.state }

  /** Underlying pre-created window, or `undefined` after disposal. */
  get browserWindow(): ScreenBarBrowserWindowLike | undefined { return this.window }

  /**
   * Read the remembered horizontal snap position for one display.
   * @param displayId - Target display id (defaults to the bar's current display).
   * @returns Remembered snap position, defaulting to `'center'`.
   */
  snapPositionForDisplay(displayId: number = this.displayId): ScreenBarSnapPosition {
    return this.snapByDisplay.get(displayId) ?? 'center'
  }

  /**
   * Return the current state snapshot exposed to the bar renderer and inspection handle.
   * @returns Immutable bar state snapshot.
   */
  snapshot(): ScreenBarStateSnapshot {
    return {
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      displayId: this.displayId,
      visible: this.visible,
      snapPosition: this.snapPositionForDisplay(this.displayId),
      state: this.state,
    }
  }

  /**
   * Reveal the pre-created bar window without stealing focus (`showInactive`).
   * Focuses the window only when the active state requires text input (`ready`/`teaching` with text focus) or `review`.
   * @param options - Optional target display id and explicit text-input focus request.
   */
  show(options: { readonly displayId?: number; readonly focusInput?: boolean } = {}): void {
    const window = this.liveWindow()
    if (window === undefined) return
    if (options.displayId !== undefined) this.moveToDisplay(options.displayId)
    window.showInactive()
    const changed = !this.visible
    this.visible = true
    if (stateAllowsFocus(this.state, options.focusInput === true)) {
      window.focus()
    }
    this.pushState()
    if (changed) this.notifyVisibility(true)
  }

  /** Hide the pre-created bar window without destroying it. */
  hide(): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.hide()
    const changed = this.visible
    this.visible = false
    this.pushState()
    if (changed) this.notifyVisibility(false)
  }

  /**
   * Update the bar's session state, optional display/visibility, and focus discipline.
   * Never calls `focus()` while `working`, `paused`, `finished`, or `idle`.
   * @param nextState - Next full-screen session state.
   * @param options - Optional session id, display id, visibility toggle, and text-input focus flag.
   */
  setState(
    nextState: ScreenState,
    options: {
      readonly sessionId?: string
      readonly displayId?: number
      readonly barVisible?: boolean
      readonly focusInput?: boolean
    } = {},
  ): void {
    this.state = nextState
    if (options.sessionId !== undefined) this.sessionId = options.sessionId
    else if (nextState.kind === 'idle') this.sessionId = undefined
    if (options.displayId !== undefined) this.moveToDisplay(options.displayId)

    if (options.barVisible === true && !this.visible) {
      this.show(options.focusInput === undefined ? {} : { focusInput: options.focusInput })
      return
    }
    if (options.barVisible === false && this.visible) {
      this.hide()
      return
    }
    const window = this.liveWindow()
    if (window !== undefined && this.visible && stateAllowsFocus(nextState, options.focusInput === true)) {
      window.focus()
    }
    this.pushState()
  }

  /**
   * Focus the bar window for text input or review card keyboard shortcuts.
   * Strictly ignored when hidden or when the session state is `working`, `paused`, `finished`, or `idle`.
   * @returns `true` if focus was granted, `false` otherwise.
   */
  requestInputFocus(): boolean {
    const window = this.liveWindow()
    if (window === undefined || !this.visible) return false
    if (!stateAllowsFocus(this.state, true)) return false
    window.focus()
    return true
  }

  /**
   * Resize the bar window to accommodate the expandable sheet below the 560 px pill.
   * Sheet height is clamped to `[0, layout.maxSheetHeight]` (360 px by default).
   * @param sheetHeight - Requested sheet height in display points.
   * @returns Updated window bounds.
   */
  setSheetHeight(sheetHeight: number): ScreenOverlayBounds {
    this.sheetHeight = Math.max(0, Math.min(this.layout.maxSheetHeight, Math.round(Number.isFinite(sheetHeight) ? sheetHeight : 0)))
    const display = this.resolveDisplay(this.displayId)
    this.repositionOnDisplay(display)
    return this.currentBounds
  }

  /**
   * Remember and apply a horizontal snap position for one display.
   * @param position - Target snap position (`left`, `center`, or `right`).
   * @param displayId - Display to update; defaults to the bar's current display.
   * @returns Updated window bounds if the current display changed, or current bounds otherwise.
   */
  setSnapPosition(position: ScreenBarSnapPosition, displayId: number = this.displayId): ScreenOverlayBounds {
    this.snapByDisplay.set(displayId, position)
    if (displayId === this.displayId) {
      this.repositionOnDisplay(this.resolveDisplay(displayId))
      this.pushState()
    }
    return this.currentBounds
  }

  /**
   * Move the bar window to another display, applying that display's remembered snap position.
   * @param displayId - Destination display id; falls back to the primary display if unknown.
   * @returns Updated window bounds on the destination display.
   */
  moveToDisplay(displayId: number): ScreenOverlayBounds {
    const display = this.resolveDisplay(displayId)
    this.displayId = display.id
    this.repositionOnDisplay(display)
    this.pushState()
    return this.currentBounds
  }

  /** Destroy the pre-created bar window and remove all IPC and display listeners; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.visible = false
    this.ipcMainFacade.removeHandler(SCREEN_BAR_IPC.stateGet)
    this.ipcMainFacade.removeHandler(SCREEN_BAR_IPC.command)
    this.ipcMainFacade.off(SCREEN_BAR_IPC.audioFrame, this.handleAudioFrameIpc)
    this.ipcMainFacade.off(SCREEN_BAR_IPC.contentHeight, this.handleContentHeightIpc)
    this.screenFacade.off('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenFacade.off('display-removed', this.handleDisplayRemoved)
    const window = this.window
    this.window = undefined
    if (window !== undefined && !window.isDestroyed()) window.destroy()
  }

  private liveWindow(): ScreenBarBrowserWindowLike | undefined {
    if (this.disposed || this.window === undefined || this.window.isDestroyed()) return undefined
    return this.window
  }

  private resolveDisplay(displayId: number): ScreenDisplayInfo {
    const match = this.screenFacade.getAllDisplays().find(display => display.id === displayId)
    return match ?? this.screenFacade.getPrimaryDisplay()
  }

  private repositionOnDisplay(display: ScreenDisplayInfo): void {
    const snap = this.snapPositionForDisplay(display.id)
    this.currentBounds = computeScreenBarBounds(display, snap, this.sheetHeight, this.layout)
    const window = this.liveWindow()
    if (window !== undefined) window.setBounds(this.currentBounds)
  }

  private pushState(): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.webContents.send(SCREEN_BAR_IPC.stateChanged, this.snapshot())
  }

  private applyRendererCommand(command: ScreenBarCommand): void {
    if (command.action === 'snapPosition') {
      this.setSnapPosition(command.position, command.displayId ?? this.displayId)
    } else if (command.action === 'hide') {
      this.hide()
    } else if (command.action === 'show') {
      this.show()
    }
    try {
      this.onCommand?.({ type: 'screen.command', command, timestamp: this.now() })
    } catch (error) {
      console.error('screen bar: command listener failed', error)
    }
  }

  private notifyVisibility(visible: boolean): void {
    try {
      this.onVisibilityChange?.(visible)
    } catch (error) {
      console.error('screen bar: visibility listener failed', error)
    }
  }

  private isOwnedSender(sender: unknown, senderFrame: { readonly url: string } | null): boolean {
    const window = this.liveWindow()
    return window !== undefined
      && sender === window.webContents
      && senderFrame !== null
      && senderFrame === window.webContents.mainFrame
      && isAllowedBarDocumentUrl(senderFrame.url, this.documentOrigin)
  }

  private assertOwnedSender(sender: unknown, senderFrame: { readonly url: string } | null): void {
    if (!this.isOwnedSender(sender, senderFrame)) {
      throw new Error('screen bar: rejected IPC from an unowned renderer')
    }
  }
}
