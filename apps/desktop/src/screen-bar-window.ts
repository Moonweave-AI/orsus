/** Pre-created hidden frameless screen bar window with focus discipline, snapping, permissions, and binary audio IPC. */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
  type ScreenLiveActivityWire,
  type ScreenReplyWire,
  type ScreenOverlayBounds,
  type ScreenPermissionKind,
  type ScreenPermissionsReport,
  type ScreenState,
  type ScreenVoiceProviderWire,
  type ScreenVoiceReadinessEventWire,
} from './host-protocol.ts'
import {
  ScreenBarDock,
  resolveScreenBarDockConfig,
  type ScreenBarDockConfigInput,
  type ScreenBarDockTimers,
} from './screen-bar-dock.ts'
import type { ScreenBarFirstUseState, ScreenBarVoiceEvent } from './screen-bar-preload.ts'
import {
  SCREEN_BAR_HOST,
  SCREEN_BAR_IPC,
  SCREEN_BAR_URL,
  type ScreenBarStateSnapshot,
} from './screen-ipc.ts'
import {
  DEFAULT_PERMISSIONS_POLL_INTERVAL_MS,
  openScreenPermissionSettings,
  probeScreenPermissions,
  promptScreenPermission,
  ScreenPermissionsPoller,
  SharedScreenPermissionProbe,
  type ScreenPermissionsProbeOptions,
} from './screen-permissions.ts'
import { ScreenWindowLevelController, type ScreenWindowLevel } from './screen-window-level.ts'
import { screenWindowTrace, type ScreenWindowTrace } from './screen-window-trace.ts'

const EXTENDED_BAR_IPC = {
  permissionsGet: 'orsus-screen-bar:permissions-get',
  permissionsChanged: 'orsus-screen-bar:permissions-changed',
  permissionsAction: 'orsus-screen-bar:permissions-action',
  permissionsPoll: 'orsus-screen-bar:permissions-poll',
  firstUse: 'orsus-screen-bar:first-use',
  firstUseChanged: 'orsus-screen-bar:first-use-changed',
  voiceEvent: 'orsus-screen-bar:voice-event',
  reply: 'orsus-screen-bar:reply',
  answerAction: 'orsus-screen-bar:answer-action',
  audioPort: 'orsus-screen-bar:audio-port',
  focusRequest: 'orsus-screen-bar:focus-request',
  dragMove: 'orsus-screen-bar:drag-move',
  dragEnd: 'orsus-screen-bar:drag-end',
  orbMode: 'orsus-screen-bar:orb-mode',
  dockExpand: 'orsus-screen-bar:dock-expand',
  dockCollapse: 'orsus-screen-bar:dock-collapse',
  dockHold: 'orsus-screen-bar:dock-hold',
} as const

const SCREEN_BAR_ORB_SIZE = 56
/** A drag that stopped sending moves for this long no longer owns the window's place. */
const DRAG_HOLD_MS = 1_500

const VALID_PERMISSION_KINDS = new Set<string>(['screen-recording', 'accessibility', 'input-monitoring', 'microphone'])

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

/** Default bar window width in display points: the 390 point bar plus 8 points of shadow on each side. */
export const DEFAULT_SCREEN_BAR_PILL_WIDTH = 406

/** Default bar window height without a sheet in display points: the 54 point bar plus its shadow. */
export const DEFAULT_SCREEN_BAR_PILL_HEIGHT = 64

/** Default maximum expandable sheet height below the bar in display points. */
export const DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT = 480

/** Longest time in milliseconds one action of the agent needs to pass through the bar. */
export const DEFAULT_SCREEN_BAR_INPUT_THROUGH_MS = 2_000

/** Milliseconds in which the system still delivers the events of an action that was sent. */
const INPUT_DELIVERY_MS = 120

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
  /** Pointer position in screen coordinates; without it the bar docks only when collapsed explicitly. */
  getCursorScreenPoint?(): { readonly x: number; readonly y: number }
  /** Electron's DIP to physical conversion; Windows and Linux only. */
  dipToScreenPoint?(point: { x: number; y: number }): { readonly x: number; readonly y: number }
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
    on(event: 'render-process-gone', listener: (event: unknown, details?: { readonly reason?: string }) => void): unknown
    on(event: 'unresponsive', listener: () => void): unknown
    isDestroyed?(): boolean
    isCrashed?(): boolean
  }
  show(): void
  showInactive(): void
  hide(): void
  restore?(): void
  focus(): void
  blur?(): void
  moveTop?(): void
  destroy(): void
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized?(): boolean
  isFocused?(): boolean
  isFocusable?(): boolean
  /** Subscribes to window lifecycle events; absent in minimal test doubles. */
  on?(
    event: 'focus' | 'hide' | 'minimize' | 'close' | 'closed',
    listener: (event?: { preventDefault?: () => void }) => void,
  ): unknown
  setBounds(bounds: ScreenOverlayBounds): void
  setAlwaysOnTop(flag: boolean, level?: ScreenWindowLevel): void
  setVisibleOnAllWorkspaces(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void
  setContentProtection(enable: boolean): void
  /** Lets the pointer reach the window below; absent in minimal test doubles. */
  setIgnoreMouseEvents?(ignore: boolean): void
  loadURL(url: string): Promise<void>
}

/** Minimal `ipcMain` facade injected for deterministic unit tests. */
export interface ScreenBarIpcMainFacade {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown
  off(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown
}

/** Minimal transferred `MessagePortMain` interface accepted from renderer audio worklets. */
export interface ScreenBarAudioPortLike {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown
  start(): void
  close(): void
}

/** Optional bundle directory served by {@link serveScreenBarDocument}. */
export interface ServeScreenBarDocumentOptions {
  /** Absolute directory containing optional prebuilt `index.html`, `bar.js`, and `bar.css` assets. */
  readonly bundleDir?: string
}

/** Options for constructing {@link ScreenBarWindow}. */
export interface ScreenBarWindowOptions {
  /** Absolute path to the compiled `screen-bar-preload.cjs` bundle. */
  readonly preloadPath: string
  /** Initial UI dictionary from Desktop preferences. */
  readonly locale?: 'en' | 'zh'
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
  /** Live permission probe called for the onboarding sheet and polling ticks. */
  readonly probePermissions?: (options?: ScreenPermissionsProbeOptions) => Promise<ScreenPermissionsReport>
  /** Show the running app bundle in Finder (macOS permission instructions). */
  readonly revealApp?: () => void
  /** Quit and reopen Orsus after the user asks, so a Screen Recording grant takes effect. */
  readonly relaunchApp?: () => void
  /** Put text on the system clipboard. */
  readonly copyText?: (text: string) => Promise<void>
  /** Open a validated web or mail address outside Orsus. */
  readonly openLink?: (url: string) => Promise<void>
  /** Called when the bar window gains focus. */
  readonly onFocus?: () => void
  /** Window trace sink; defaults to the process-wide trace enabled by `ORSUS_SCREEN_WINDOW_TRACE=1`. */
  readonly windowTrace?: ScreenWindowTrace
  /** Open OS Settings pane for one permission kind. */
  readonly openPermissionSettings?: (kind: ScreenPermissionKind) => Promise<boolean>
  /** Trigger native OS permission prompt for Accessibility or Microphone. */
  readonly promptPermission?: (kind: ScreenPermissionKind) => Promise<unknown>
  /** Polling interval in milliseconds while the permissions/first-use sheet is visible (default 1000). */
  readonly permissionsPollIntervalMs?: number
  /** Initial persisted first-use completion flag; defaults to `false`. */
  readonly firstUseCompleted?: boolean
  /** Receives first-use onboarding completion or `"Show again"` transitions. */
  readonly onFirstUseChange?: (state: ScreenBarFirstUseState) => void
  /** Hover docking timing overrides. */
  readonly dock?: ScreenBarDockConfigInput
  /** Timer functions for hover docking; tests inject fake timers. */
  readonly dockTimers?: ScreenBarDockTimers
  /** Called after the bar opens from or rests as its icon because of the pointer. */
  readonly onPresentationChange?: () => void
  /** Milliseconds {@link ScreenBarWindow.letInputThrough} lasts; defaults to {@link DEFAULT_SCREEN_BAR_INPUT_THROUGH_MS}. */
  readonly inputThroughMs?: number
  /** Called when the bar window unexpectedly hides, minimizes, closes, or loses its renderer. */
  readonly onWindowAnomaly?: (reason: 'hide' | 'minimize' | 'close' | 'closed' | 'render-process-gone' | 'unresponsive') => void
}

/** Optional metadata and presentation flags updated alongside {@link ScreenBarWindow.setState}. */
export interface ScreenBarStateOptions {
  readonly sessionId?: string
  readonly displayId?: number
  readonly barVisible?: boolean
  readonly focusInput?: boolean
  readonly orbMode?: boolean
  readonly agentName?: string
  readonly stopHint?: boolean
  readonly shortcutLabel?: string
  readonly voiceProvider?: ScreenVoiceProviderWire
  readonly speechReadiness?: ScreenVoiceReadinessEventWire
  readonly live?: ScreenLiveActivityWire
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
  const workWidth = Math.max(1, Math.round(display.workArea.width))
  const workHeight = Math.max(1, Math.round(display.workArea.height))
  const width = Math.min(layout.pillWidth, workWidth)
  const minPillHeight = Math.min(layout.pillHeight, workHeight)
  // A small screen at 150-200% scaling is shorter than the pill plus the tallest sheet.
  const height = Math.min(layout.pillHeight + clampedSheet, Math.max(minPillHeight, workHeight - layout.topMargin))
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
  const minY = Math.round(display.workArea.y)
  const maxY = Math.max(minY, Math.round(display.workArea.y + display.workArea.height - height))
  const y = Math.max(minY, Math.min(maxY, Math.round(display.workArea.y + layout.topMargin)))
  return { x, y, width, height }
}

const RUNNING_BAR_STATES: ReadonlySet<ScreenState['kind']> = new Set(['working', 'paused', 'review', 'teaching'])

function boundsEqual(a: ScreenOverlayBounds, b: ScreenOverlayBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function stateAllowsFocus(state: ScreenState, focusInput: boolean): boolean {
  switch (state.kind) {
    case 'review':
      return true
    case 'ready':
    case 'teaching':
      // Only an explicit request (shortcut, sidebar entry, or a click into the text field) may take focus;
      // a state change alone must not steal focus from the app the person is typing in.
      return focusInput
    case 'working':
    case 'paused':
    case 'finished':
    case 'idle':
      return false
  }
}

function isAllowedBarDocumentUrl(candidate: string, expectedHref: string): boolean {
  try {
    return new URL(candidate).href === expectedHref
  } catch (_error) {
    // Custom schemes can share an opaque origin with unrelated documents.
    return false
  }
}

function isPermissionKind(value: unknown): value is ScreenPermissionKind {
  return typeof value === 'string' && VALID_PERMISSION_KINDS.has(value)
}

function parsePermissionAction(value: unknown): { readonly action: 'refresh' | 'reveal-app' | 'relaunch' }
  | { readonly action: 'open-settings' | 'prompt'; readonly kind: ScreenPermissionKind }
  | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.action === 'refresh' || record.action === 'reveal-app' || record.action === 'relaunch') {
    return { action: record.action }
  }
  if ((record.action === 'open-settings' || record.action === 'prompt') && isPermissionKind(record.kind)) {
    return { action: record.action, kind: record.kind }
  }
  return undefined
}

function parseFirstUseAction(value: unknown): 'get' | 'complete' | 'reset' | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const action = (value as Record<string, unknown>).action
  return action === 'get' || action === 'complete' || action === 'reset' ? action : undefined
}

function parseDragPayload(value: unknown): { readonly screenX: number; readonly grabOffsetX: number } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.screenX !== 'number' || !Number.isFinite(record.screenX)) return undefined
  if (typeof record.grabOffsetX !== 'number' || !Number.isFinite(record.grabOffsetX)) return undefined
  return { screenX: record.screenX, grabOffsetX: record.grabOffsetX }
}

const ANSWER_LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

/** An answer is model text, so only addresses that a browser or a mail program opens are accepted. */
function parseAnswerAction(value: unknown):
  | { readonly action: 'copy'; readonly text: string }
  | { readonly action: 'open'; readonly url: string }
  | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.action === 'copy') return typeof record.text === 'string' ? { action: 'copy', text: record.text } : undefined
  if (record.action !== 'open' || typeof record.url !== 'string' || !URL.canParse(record.url)) return undefined
  const url = new URL(record.url)
  return ANSWER_LINK_PROTOCOLS.has(url.protocol) ? { action: 'open', url: url.href } : undefined
}

function extractTransferredPort(event: IpcMainEvent): ScreenBarAudioPortLike | undefined {
  const ports = (event as { readonly ports?: readonly unknown[] }).ports
  if (!Array.isArray(ports) || ports.length === 0) return undefined
  const first: unknown = ports[0]
  if (typeof first !== 'object' || first === null) return undefined
  const candidate = first as Partial<ScreenBarAudioPortLike>
  if (typeof candidate.on === 'function' && typeof candidate.start === 'function' && typeof candidate.close === 'function') {
    return candidate as ScreenBarAudioPortLike
  }
  return undefined
}

const FALLBACK_BAR_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orsus Screen Bar</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: clip; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  #root { width: 100%; height: 100%; display: flex; align-items: flex-start; justify-content: center; box-sizing: border-box; }
  .pill { width: 390px; height: 56px; border-radius: 999px; background: rgba(20, 22, 28, 0.88); color: #f8fafc; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; box-sizing: border-box; border: 1px solid rgba(255, 255, 255, 0.14); }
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

const BUNDLED_ASSETS: Readonly<Record<string, { readonly file: string; readonly contentType: string }>> = {
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/bar.js': { file: 'bar.js', contentType: 'text/javascript; charset=utf-8' },
  '/bar.css': { file: 'bar.css', contentType: 'text/css; charset=utf-8' },
}

/**
 * Serve the screen-bar document (and optional prebuilt `client-ui-screen-bar` assets) for `orsus-app://screen-bar/`.
 * Falls back cleanly to the minimal built-in HTML shell when no prebuilt asset directory is present.
 * @param request - Incoming custom-protocol request targeting the `screen-bar` host.
 * @param options - Optional prebuilt asset directory for `client-ui-screen-bar`.
 * @returns HTTP response with strict CSP headers.
 */
export function serveScreenBarDocument(
  request: Request,
  options: ServeScreenBarDocumentOptions = {},
): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const url = new URL(request.url)
  if (url.hostname !== SCREEN_BAR_HOST) {
    return new Response(null, { status: 404 })
  }
  const asset = BUNDLED_ASSETS[url.pathname]
  if (asset === undefined) {
    return new Response(null, { status: 404 })
  }
  if (options.bundleDir !== undefined) {
    const resolvedDir = resolve(options.bundleDir)
    const filePath = join(resolvedDir, asset.file)
    if (existsSync(filePath)) {
      const body = request.method === 'HEAD' ? null : readFileSync(filePath)
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': asset.contentType,
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'none'",
        },
      })
    }
  }
  if (url.pathname !== '/' && url.pathname !== '/index.html') {
    return new Response(null, { status: 404 })
  }
  return new Response(request.method === 'HEAD' ? null : FALLBACK_BAR_HTML, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'none'",
    },
  })
}

/**
 * Owns the pre-created hidden frameless screen bar `BrowserWindow`, per-display snap memory,
 * strict focus discipline, live permissions polling, first-use state, and sandboxed binary/MessagePort IPC.
 */
export class ScreenBarWindow {
  private readonly preloadPath: string
  private readonly layout: ScreenBarLayoutConfig
  private locale: 'en' | 'zh' | undefined
  private readonly platform: NodeJS.Platform
  private readonly createWindowFn: (options: BrowserWindowConstructorOptions) => ScreenBarBrowserWindowLike
  private readonly screenFacade: ScreenDisplayFacade
  private readonly ipcMainFacade: ScreenBarIpcMainFacade
  private readonly now: () => number
  private readonly onCommand: ((message: ScreenCommandMessage) => void) | undefined
  private readonly onAudioFrame: ((packet: Uint8Array) => void) | undefined
  private readonly onVisibilityChange: ((visible: boolean) => void) | undefined
  private readonly onFocusFn: (() => void) | undefined
  private readonly onWindowAnomaly: ScreenBarWindowOptions['onWindowAnomaly']
  private readonly probePermissionsFn: (options?: ScreenPermissionsProbeOptions) => Promise<ScreenPermissionsReport>
  private readonly revealAppFn: (() => void) | undefined
  private readonly relaunchAppFn: (() => void) | undefined
  private readonly copyTextFn: ScreenBarWindowOptions['copyText']
  private readonly openLinkFn: ScreenBarWindowOptions['openLink']
  private readonly windowTrace: ScreenWindowTrace
  private readonly levelController = new ScreenWindowLevelController()
  private readonly openPermissionSettingsFn: (kind: ScreenPermissionKind) => Promise<boolean>
  private readonly promptPermissionFn: (kind: ScreenPermissionKind) => Promise<unknown>
  private readonly onFirstUseChange: ((state: ScreenBarFirstUseState) => void) | undefined
  private readonly permissionsPoller: ScreenPermissionsPoller
  private readonly documentUrl: string
  private readonly documentHref: string
  private readonly snapByDisplay = new Map<number, ScreenBarSnapPosition>()
  private readonly handleAudioFrameIpc: (event: IpcMainEvent, metadata: unknown, bytes: unknown) => void
  private readonly handleAudioPortIpc: (event: IpcMainEvent) => void
  private readonly handleContentHeightIpc: (event: IpcMainEvent, sheetHeight: unknown) => void
  private readonly handlePermissionsPollIpc: (event: IpcMainEvent, active: unknown) => void
  private readonly handleDragMoveIpc: (event: IpcMainEvent, payload: unknown) => void
  private readonly handleOrbModeIpc: (event: IpcMainEvent, orbMode: unknown) => void
  private readonly handleDockExpandIpc: (event: IpcMainEvent) => void
  private readonly handleDockCollapseIpc: (event: IpcMainEvent) => void
  private readonly handleDockHoldIpc: (event: IpcMainEvent, held: unknown) => void
  private readonly dock: ScreenBarDock
  private readonly onPresentationChange: (() => void) | undefined
  private readonly handleDisplayMetricsChanged: (...args: unknown[]) => void
  private readonly handleDisplayRemoved: (...args: unknown[]) => void
  private activeAudioPort: ScreenBarAudioPortLike | undefined
  private window: ScreenBarBrowserWindowLike | undefined
  private rendererGone = false
  private suppressHideAnomaly = false
  private suppressClosedAnomaly = false
  /** Until this time a drag owns the window's place; a drag that lost its release ends by itself. */
  private dragHoldUntil = 0
  private pendingBlur = false
  private needsReviewFocus = false
  private pendingMoveTop = false
  private stateDirty = false
  private speechReadiness: ScreenVoiceReadinessEventWire | undefined
  private state: ScreenState = { kind: 'idle' }
  private firstUse: ScreenBarFirstUseState
  private sessionId: string | undefined
  private orbMode: boolean | undefined
  private agentName: string | undefined
  private stopHint: boolean | undefined
  private shortcutLabel: string | undefined
  private voiceProvider: ScreenVoiceProviderWire | undefined
  private live: ScreenLiveActivityWire | undefined
  private reply: ScreenReplyWire | undefined
  private displayId: number
  private sheetHeight = 0
  private visible = false
  private readonly inputThroughMs: number
  private inputThroughTimer: ReturnType<typeof setTimeout> | undefined
  private currentBounds: ScreenOverlayBounds
  private disposed = false

  /** @param options - Preload path, layout config, platform/window facades, permissions probes, and host callbacks. */
  constructor(options: ScreenBarWindowOptions) {
    this.preloadPath = options.preloadPath
    this.layout = resolveScreenBarLayoutConfig(options.layout)
    this.locale = options.locale
    this.platform = options.platform ?? process.platform
    this.createWindowFn = options.createWindow ?? (windowOptions => new BrowserWindow(windowOptions))
    this.screenFacade = options.screenFacade ?? screen
    this.ipcMainFacade = options.ipcMainFacade ?? ipcMain
    this.now = options.now ?? (() => Date.now())
    this.onCommand = options.onCommand
    this.onAudioFrame = options.onAudioFrame
    this.onVisibilityChange = options.onVisibilityChange
    this.onFocusFn = options.onFocus
    this.inputThroughMs = options.inputThroughMs ?? DEFAULT_SCREEN_BAR_INPUT_THROUGH_MS
    this.onWindowAnomaly = options.onWindowAnomaly
    const fallbackProbe = new SharedScreenPermissionProbe({
      probe: () => probeScreenPermissions({ platform: this.platform }),
      now: this.now,
    })
    this.probePermissionsFn = options.probePermissions ?? (probeOptions => fallbackProbe.get(probeOptions))
    this.revealAppFn = options.revealApp
    this.relaunchAppFn = options.relaunchApp
    this.copyTextFn = options.copyText
    this.openLinkFn = options.openLink
    this.windowTrace = options.windowTrace ?? screenWindowTrace
    this.openPermissionSettingsFn = options.openPermissionSettings
      ?? (kind => openScreenPermissionSettings(kind, { platform: this.platform }))
    this.promptPermissionFn = options.promptPermission ?? (kind => promptScreenPermission(kind, { platform: this.platform }))
    this.onFirstUseChange = options.onFirstUseChange
    const completed = options.firstUseCompleted === true
    this.firstUse = { completed, show: !completed }
    this.permissionsPoller = new ScreenPermissionsPoller({
      intervalMs: options.permissionsPollIntervalMs ?? DEFAULT_PERMISSIONS_POLL_INTERVAL_MS,
      probe: () => this.probePermissionsFn({ force: true }),
      onChange: (report) => { this.pushPermissionsReport(report) },
    })
    this.documentUrl = options.documentUrl ?? SCREEN_BAR_URL
    this.documentHref = new URL(this.documentUrl).href

    const primary = this.screenFacade.getPrimaryDisplay()
    this.displayId = primary.id
    this.currentBounds = computeScreenBarBounds(primary, 'center', 0, this.layout)
    this.onPresentationChange = options.onPresentationChange
    const readCursor = this.screenFacade.getCursorScreenPoint?.bind(this.screenFacade)
    this.dock = new ScreenBarDock({
      config: resolveScreenBarDockConfig(options.dock),
      ...(readCursor === undefined ? {} : { cursorPoint: readCursor }),
      bounds: () => this.currentBounds,
      now: this.now,
      ...(options.dockTimers === undefined ? {} : { timers: options.dockTimers }),
      onChange: () => { this.applyDockPresentation() },
    })

    this.window = this.createBarBrowserWindow()

    this.ipcMainFacade.handle(SCREEN_BAR_IPC.stateGet, (event) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      if (this.speechReadiness !== undefined) {
        this.liveWindow()?.webContents.send(EXTENDED_BAR_IPC.voiceEvent, this.speechReadiness)
      }
      return this.snapshot()
    })
    this.ipcMainFacade.handle(SCREEN_BAR_IPC.command, (event, rawCommand: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const command = parseScreenBarCommand(rawCommand)
      if (command === undefined) throw new Error('screen bar: invalid command payload')
      this.applyRendererCommand(command)
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.answerAction, async (event, rawAction: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const parsed = parseAnswerAction(rawAction)
      if (parsed === undefined) throw new Error('screen bar: invalid answer action payload')
      if (parsed.action === 'copy') await this.copyTextFn?.(parsed.text)
      else await this.openLinkFn?.(parsed.url)
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.focusRequest, (event) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      return this.requestInputFocus()
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.permissionsGet, async (event) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      return await this.probePermissionsFn()
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.permissionsAction, async (event, rawAction: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const parsed = parsePermissionAction(rawAction)
      if (parsed === undefined) throw new Error('screen bar: invalid permissions action payload')
      if (parsed.action === 'open-settings') {
        await this.openPermissionSettingsFn(parsed.kind)
      } else if (parsed.action === 'prompt') {
        await this.promptPermissionFn(parsed.kind)
      } else if (parsed.action === 'reveal-app') {
        this.revealAppFn?.()
      } else if (parsed.action === 'relaunch') {
        this.relaunchAppFn?.()
      }
      const report = await this.probePermissionsFn({ force: true })
      this.pushPermissionsReport(report)
      return report
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.firstUse, (event, rawPayload: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const action = parseFirstUseAction(rawPayload)
      if (action === undefined) throw new Error('screen bar: invalid first-use payload')
      if (action === 'complete') return this.completeFirstUse()
      if (action === 'reset') return this.showFirstUseAgain()
      return this.firstUse
    })
    this.ipcMainFacade.handle(EXTENDED_BAR_IPC.dragEnd, (event, rawPayload: unknown) => {
      this.assertOwnedSender(event.sender, event.senderFrame)
      const parsed = parseDragPayload(rawPayload)
      if (parsed === undefined) throw new Error('screen bar: invalid drag payload')
      return this.finishTopRailDrag(parsed.screenX, parsed.grabOffsetX)
    })

    this.handleAudioFrameIpc = (event, rawMetadata: unknown, rawBytes: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      this.forwardRawAudioFrame(rawMetadata, rawBytes)
    }
    this.handleAudioPortIpc = (event) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      const port = extractTransferredPort(event)
      if (port === undefined) return
      this.closeActiveAudioPort()
      this.activeAudioPort = port
      if (!this.isVisible) {
        this.closeActiveAudioPort()
        return
      }
      port.on('message', (messageEvent) => {
        if (this.disposed || this.activeAudioPort !== port) return
        const data = messageEvent.data
        if (typeof data !== 'object' || data === null) return
        const record = data as Record<string, unknown>
        this.forwardRawAudioFrame(record.metadata, record.pcm)
      })
      port.start()
    }
    this.handleContentHeightIpc = (event, rawHeight: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight) || rawHeight < 0) return
      this.setSheetHeight(rawHeight)
    }
    this.handlePermissionsPollIpc = (event, rawVisible: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      if (rawVisible === true && this.isVisible) {
        this.permissionsPoller.start()
      } else if (rawVisible === false) {
        this.permissionsPoller.stop()
      }
    }
    this.handleDragMoveIpc = (event, rawPayload: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      const parsed = parseDragPayload(rawPayload)
      if (parsed === undefined) return
      this.dragAlongTopRail(parsed.screenX, parsed.grabOffsetX)
    }
    this.handleOrbModeIpc = (event, rawOrbMode: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      if (typeof rawOrbMode !== 'boolean') return
      this.setOrbMode(rawOrbMode)
    }
    this.ipcMainFacade.on(SCREEN_BAR_IPC.audioFrame, this.handleAudioFrameIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.audioPort, this.handleAudioPortIpc)
    this.ipcMainFacade.on(SCREEN_BAR_IPC.contentHeight, this.handleContentHeightIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.permissionsPoll, this.handlePermissionsPollIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.dragMove, this.handleDragMoveIpc)
    this.handleDockExpandIpc = (event) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      this.expandDock()
    }
    this.handleDockCollapseIpc = (event) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      this.collapseDock()
    }
    this.handleDockHoldIpc = (event, rawHeld: unknown) => {
      if (!this.isOwnedSender(event.sender, event.senderFrame)) return
      if (typeof rawHeld !== 'boolean') return
      this.dock.hold(rawHeld)
    }
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.orbMode, this.handleOrbModeIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.dockExpand, this.handleDockExpandIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.dockCollapse, this.handleDockCollapseIpc)
    this.ipcMainFacade.on(EXTENDED_BAR_IPC.dockHold, this.handleDockHoldIpc)

    this.handleDisplayMetricsChanged = (...args: unknown[]) => {
      const display = args[1] as ScreenDisplayInfo | undefined
      if (display !== undefined && display.id === this.displayId) {
        this.repositionOnDisplay(display)
      }
    }
    this.handleDisplayRemoved = (...args: unknown[]) => {
      const removed = args[1] as ScreenDisplayInfo | undefined
      const stillPresent = this.screenFacade.getAllDisplays().some(display => display.id === this.displayId)
      if ((removed !== undefined && removed.id === this.displayId) || !stillPresent) {
        const fallback = this.screenFacade.getPrimaryDisplay()
        this.displayId = fallback.id
        this.repositionOnDisplay(fallback)
        this.pushState()
      }
    }
    this.screenFacade.on('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenFacade.on('display-removed', this.handleDisplayRemoved)
  }

  /** Whether the bar window currently exists, has a live renderer, is visible on screen, and is not minimized. */
  get isVisible(): boolean {
    const window = this.liveWindow()
    return window !== undefined && this.visible && window.isVisible() && window.isMinimized?.() !== true
  }

  /**
   * Report whether the bar window is currently alive and focused.
   * @returns `true` when the underlying window exists, is not destroyed, and holds OS focus.
   */
  isFocused(): boolean {
    return this.window !== undefined && !this.window.isDestroyed() && this.window.isFocused?.() === true
  }

  /** Display id currently hosting the bar window. */
  get currentDisplayId(): number { return this.displayId }

  /** Latest computed bounds of the bar window. */
  get bounds(): ScreenOverlayBounds { return this.currentBounds }

  /** Latest session state mirrored to the bar window. */
  get currentState(): ScreenState { return this.state }

  /** Latest task, thought, and operation mirrored to the bar window. */
  get liveActivity(): ScreenLiveActivityWire | undefined { return this.live }

  /** Whether the person or Host collapsed the bar to its icon. */
  get isOrbMode(): boolean { return this.orbMode === true }

  /** Whether the bar currently rests as its icon, collapsed explicitly or because the pointer is elsewhere. */
  get isCompact(): boolean { return this.dock.docked }

  /** Whether pointer reads for hover docking are running. */
  get isTrackingPointer(): boolean { return this.dock.isTracking }

  /** Current first-use onboarding completion and visibility state. */
  get firstUseState(): ScreenBarFirstUseState { return this.firstUse }

  /** Whether live permission re-check polling is currently active. */
  get isPollingPermissions(): boolean { return this.permissionsPoller.isRunning }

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
   * Refresh translated labels in place without reopening the window or changing focus.
   * @param locale - Active Desktop dictionary.
   */
  setLocale(locale: 'en' | 'zh'): void {
    if (this.disposed || this.locale === locale) return
    this.locale = locale
    this.pushState()
  }

  /**
   * Return the current state snapshot exposed to the bar renderer and inspection handle.
   * @returns Immutable bar state snapshot.
   */
  snapshot(): ScreenBarStateSnapshot {
    return {
      ...(this.locale === undefined ? {} : { locale: this.locale }),
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      displayId: this.displayId,
      visible: this.isVisible,
      snapPosition: this.snapPositionForDisplay(this.displayId),
      state: this.state,
      ...(this.orbMode === undefined ? {} : { orbMode: this.orbMode }),
      docked: this.dock.docked,
      ...(this.agentName === undefined ? {} : { agentName: this.agentName }),
      ...(this.stopHint === undefined ? {} : { stopHint: this.stopHint }),
      ...(this.shortcutLabel === undefined ? {} : { shortcutLabel: this.shortcutLabel }),
      ...(this.voiceProvider === undefined ? {} : { voiceProvider: this.voiceProvider }),
      ...(this.speechReadiness === undefined ? {} : { speechReadiness: this.speechReadiness }),
      ...(this.live === undefined ? {} : { live: this.live }),
      ...(this.reply === undefined ? {} : { reply: this.reply }),
    }
  }

  /**
   * Update session state and metadata without changing window visibility; pair with {@link ensure}.
   * Records `blur()` when leaving `review` and focus demand when entering a new `review` approval.
   * @param nextState - Next full-screen session state.
   * @param options - Optional session id, display id, collapsed flag, and live metadata.
   */
  applyStateMetadata(nextState: ScreenState, options: ScreenBarStateOptions = {}): void {
    const previous = this.state
    if (previous.kind === 'review' && nextState.kind !== 'review') {
      this.pendingBlur = true
    }
    if (nextState.kind === 'review') {
      if (previous.kind !== 'review' || previous.approval !== nextState.approval) {
        this.needsReviewFocus = true
      }
    } else {
      this.needsReviewFocus = false
    }
    if (previous.kind !== nextState.kind) {
      this.pendingMoveTop = true
    }
    this.state = nextState
    this.stateDirty = true
    const fresh = nextState.kind === 'ready' && (previous.kind === 'idle' || previous.kind === 'finished')
    const sessionChanged = options.sessionId !== undefined && options.sessionId !== this.sessionId
    if (options.live !== undefined) this.live = options.live
    else if (nextState.kind === 'idle' || nextState.kind === 'ready' || nextState.kind === 'finished' || sessionChanged) this.live = undefined
    if (nextState.kind === 'idle' || nextState.kind === 'ready' || sessionChanged) this.reply = undefined
    if (nextState.kind === 'idle' || fresh || options.sessionId !== undefined) this.sessionId = options.sessionId
    if (nextState.kind === 'review' || this.firstUse.show) this.orbMode = false
    else if (options.orbMode !== undefined) this.orbMode = options.orbMode
    else if (nextState.kind !== 'working' && nextState.kind !== 'paused' && nextState.kind !== 'teaching') this.orbMode = undefined
    if (nextState.kind === 'idle' || fresh || options.agentName !== undefined) this.agentName = options.agentName
    this.stopHint = options.stopHint
    if (options.shortcutLabel !== undefined) this.shortcutLabel = options.shortcutLabel
    if (options.voiceProvider !== undefined) this.voiceProvider = options.voiceProvider
    if (options.speechReadiness !== undefined) this.speechReadiness = options.speechReadiness
    if (options.displayId !== undefined && this.displayId !== options.displayId) {
      const display = this.resolveDisplay(options.displayId)
      this.displayId = display.id
      this.repositionOnDisplay(display)
    } else if (this.syncDock()) {
      this.repositionOnDisplay(this.resolveDisplay(this.displayId))
    }
  }

  /**
   * Reconcile the real bar `BrowserWindow` with the desired visibility, focusability, bounds, and topmost stacking.
   * Recreates the window and re-pushes current state if it was destroyed or its renderer exited.
   * @param options - Desired visibility, optional forced topmost re-assertion, and explicit input focus request.
   */
  ensure(options: { readonly visible: boolean; readonly force?: boolean; readonly focusInput?: boolean }): void {
    if (this.disposed) return
    if (!options.visible) {
      const live = this.liveWindow()
      if (this.pendingBlur) {
        this.pendingBlur = false
        live?.blur?.()
      }
      this.permissionsPoller.stop()
      this.closeActiveAudioPort()
      const wasVisible = this.visible || (live !== undefined && live.isVisible())
      if (live !== undefined && wasVisible) {
        this.suppressHideAnomaly = true
        try {
          live.hide()
        } finally {
          this.suppressHideAnomaly = false
        }
        this.levelController.restore(live)
      }
      const changed = this.visible
      this.visible = false
      this.stateDirty = false
      const redocked = this.syncDock()
      if (redocked) this.repositionOnDisplay(this.resolveDisplay(this.displayId))
      if (wasVisible) this.traceWindow('hide')
      if (live !== undefined && (changed || redocked)) this.pushState()
      if (changed) this.notifyVisibility(false)
      return
    }

    let recreated = false
    let window = this.liveWindow()
    if (window === undefined) {
      if (this.window !== undefined && !this.window.isDestroyed()) {
        this.suppressClosedAnomaly = true
        try {
          this.levelController.restore(this.window)
          this.window.destroy()
        } finally {
          this.suppressClosedAnomaly = false
        }
      }
      window = this.createBarBrowserWindow()
      this.window = window
      recreated = true
      this.traceWindow('recreate')
    }

    const display = this.resolveDisplay(this.displayId)
    const displayChanged = display.id !== this.displayId
    if (displayChanged) this.displayId = display.id

    const wasTrackedVisible = this.visible
    const wasMinimized = window.isMinimized?.() === true
    const reallyVisible = window.isVisible() && !wasMinimized
    this.visible = true

    const dockChanged = this.syncDock()
    const effectiveLayout = this.activeLayout()
    const effectiveSheet = effectiveLayout.maxSheetHeight === 0 ? 0 : this.sheetHeight
    const nextBounds = computeScreenBarBounds(display, this.snapPositionForDisplay(display.id), effectiveSheet, effectiveLayout)
    // The person is moving the bar: its place follows the pointer until the drag ends.
    const dragging = !recreated && this.now() < this.dragHoldUntil
    const moved = displayChanged || dockChanged || !boundsEqual(this.currentBounds, nextBounds)
    if (!dragging && (recreated || moved || options.force === true)) {
      this.currentBounds = nextBounds
      window.setBounds(nextBounds)
    }

    if (wasMinimized) {
      window.restore?.()
    }

    // Return OS focus to the target application when leaving review before dropping focusability.
    if (this.pendingBlur) {
      this.pendingBlur = false
      if (!recreated) window.blur?.()
    }

    const wantsFocusNow = stateAllowsFocus(this.state, options.focusInput === true)
      && (options.focusInput === true || this.needsReviewFocus || (this.state.kind === 'review' && !reallyVisible))
    if (wantsFocusNow) {
      this.needsReviewFocus = false
      window.show()
      this.levelController.apply(window, this.state, options.force === true || reallyVisible || wasTrackedVisible)
      window.moveTop?.()
      window.focus()
      if (!reallyVisible) this.traceWindow('show')
    } else if (!reallyVisible) {
      window.showInactive()
      this.levelController.apply(window, this.state, options.force === true || wasTrackedVisible)
      window.moveTop?.()
      this.traceWindow('show')
    } else {
      const raised = this.levelController.apply(window, this.state, options.force === true)
      if (raised) this.traceWindow('level')
      if (options.force === true || this.pendingMoveTop || this.state.kind !== 'idle') {
        window.moveTop?.()
      }
    }
    this.pendingMoveTop = false

    if (recreated || !wasTrackedVisible || !reallyVisible || displayChanged || dockChanged || this.stateDirty) {
      this.stateDirty = false
      this.pushState()
      if (recreated) {
        this.pushFirstUse()
        if (this.speechReadiness !== undefined) {
          window.webContents.send(EXTENDED_BAR_IPC.voiceEvent, this.speechReadiness)
        }
      }
    }
    if (!wasTrackedVisible || recreated) {
      this.notifyVisibility(true)
    }
  }

  /**
   * Reveal the bar window, using `show()` + `moveTop()` + `focus()` when the active state
   * accepts focus (`ready`/`teaching` with `focusInput` or `review`), and `showInactive()` otherwise.
   * @param options - Optional target display id and explicit text-input focus request.
   */
  show(options: { readonly displayId?: number; readonly focusInput?: boolean } = {}): void {
    if (options.displayId !== undefined) {
      const display = this.resolveDisplay(options.displayId)
      this.displayId = display.id
      this.repositionOnDisplay(display)
    }
    this.stateDirty = true
    this.ensure({
      visible: true,
      ...(options.focusInput === true ? { focusInput: true } : {}),
    })
  }

  /** Hide the bar window without destroying it, stopping active permission polling and audio port. */
  hide(): void {
    const wasVisible = this.visible
    this.ensure({ visible: false })
    if (wasVisible) this.pushState()
  }

  /**
   * Update the bar's session state, optional display/visibility, and focus discipline.
   * Never calls `focus()` while `working`, `paused`, `finished`, or `idle`.
   * @param nextState - Next full-screen session state.
   * @param options - Optional session id, display id, visibility toggle, text-input focus flag, and live progress.
   *   Live progress stays until the next one arrives, the session changes, or it returns to `ready`, `finished`, or `idle`.
   */
  setState(nextState: ScreenState, options: ScreenBarStateOptions = {}): void {
    this.applyStateMetadata(nextState, options)
    const targetVisible = options.barVisible ?? this.visible
    if (!targetVisible && !this.visible) {
      this.stateDirty = false
      this.pushState()
      return
    }
    const wasVisible = this.visible
    this.ensure({
      visible: targetVisible,
      ...(options.focusInput === true ? { focusInput: true } : {}),
    })
    if (!targetVisible && wasVisible) {
      this.pushState()
    }
  }

  /**
   * Focus the bar window for text input or review card keyboard shortcuts.
   * Strictly ignored when hidden or when the session state is `working`, `paused`, `finished`, or `idle`.
   * @returns `true` if focus was granted, `false` otherwise.
   */
  requestInputFocus(): boolean {
    const window = this.liveWindow()
    if (window === undefined || !this.isVisible) return false
    if (!stateAllowsFocus(this.state, true)) return false
    window.show()
    this.levelController.apply(window, this.state, true)
    window.moveTop?.()
    window.focus()
    return true
  }

  /**
   * Push one updated OS permissions report to the bar renderer.
   * @param report - Cross-platform permissions report.
   */
  pushPermissionsReport(report: ScreenPermissionsReport): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.webContents.send(EXTENDED_BAR_IPC.permissionsChanged, report)
  }

  /**
   * Push one streaming speech transcript or provider metadata event to the bar renderer.
   * @param event - Live voice event from Host `ctx.speechToText.openStream`.
   */
  pushVoiceEvent(event: ScreenBarVoiceEvent): void {
    if (event.kind === 'readiness') {
      this.speechReadiness = event
    } else if (event.kind === 'provider') {
      this.voiceProvider = event.provider
    }
    const window = this.liveWindow()
    if (window === undefined) return
    window.webContents.send(EXTENDED_BAR_IPC.voiceEvent, event)
  }

  /**
   * Show what the agent says under the bar, while it is written and after the turn ended.
   * @param sessionId - Work Session the words belong to; another one than the shown is ignored.
   * @param reply - Current text; an empty one clears the previous answer.
   */
  pushReply(sessionId: string, reply: ScreenReplyWire): void {
    if (sessionId !== this.sessionId) return
    this.reply = reply.text === '' ? undefined : reply
    this.liveWindow()?.webContents.send(EXTENDED_BAR_IPC.reply, this.reply)
  }

  /**
   * Mark first-use onboarding completed and notify the bar renderer.
   * @returns Updated first-use state (`{ completed: true, show: false }`).
   */
  completeFirstUse(): ScreenBarFirstUseState {
    this.firstUse = { completed: true, show: false }
    this.permissionsPoller.stop()
    // Setup forces the full bar, so completing it starts pointer reads without changing the layout.
    this.syncDock()
    this.pushFirstUse()
    this.notifyFirstUse(this.firstUse)
    return this.firstUse
  }

  /**
   * Re-open the first-use onboarding and permissions sheet (`"Show again"` hook for Settings `CU-11` / bar menu).
   * @returns Updated first-use state with `show: true`.
   */
  showFirstUseAgain(): ScreenBarFirstUseState {
    this.firstUse = { completed: this.firstUse.completed, show: true }
    this.setOrbMode(false)
    if (this.syncDock()) {
      this.repositionOnDisplay(this.resolveDisplay(this.displayId))
      this.pushState()
    }
    this.pushFirstUse()
    this.notifyFirstUse(this.firstUse)
    return this.firstUse
  }

  /**
   * Resize the bar window to accommodate the expandable sheet below the bar.
   * Sheet height is clamped to `[0, layout.maxSheetHeight]` (480 px by default).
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
   * Toggle compact top-orb window sizing (`56×56`) vs full top pill (`pillWidth` + sheet), keeping the window
   * docked at the active display's top snap slot so collapsed orb mode leaves the rest of the top edge click-through.
   * @param enabled - `true` to collapse to compact orb bounds, `false` to restore full bar bounds.
   * @returns Updated window bounds.
   */
  setOrbMode(enabled: boolean): ScreenOverlayBounds {
    const effective = enabled && this.state.kind !== 'review' && !this.firstUse.show
    if ((this.orbMode === true) === effective) return this.currentBounds
    this.orbMode = effective ? true : false
    this.syncDock()
    this.repositionOnDisplay(this.resolveDisplay(this.displayId))
    this.pushState()
    return this.currentBounds
  }

  /** Open the bar from its icon now, or keep the open bar, until the pointer has entered it and left again. */
  expandDock(): void {
    if (this.disposed) return
    const wasDocked = this.dock.docked
    this.dock.expand()
    if (wasDocked) this.applyDockPresentation()
  }

  /**
   * Rest the open bar as its icon now. Used when the bar was collapsed explicitly and then opened by hover, so the
   * explicit collapsed flag is already set.
   */
  collapseDock(): void {
    if (this.disposed || this.dock.docked) return
    this.dock.dock()
    this.applyDockPresentation()
  }

  /** Record an agent pointer action so that it does not open the bar from its icon. */
  noteAgentPointer(): void {
    this.dock.noteAgentPointer()
  }

  /**
   * Move the floating bar horizontally along the top edge of the display under `screenX`, keeping `y`
   * magnetically locked to `workArea.y + topMargin`.
   * @param screenX - Pointer X coordinate in virtual screen space.
   * @param grabOffsetX - Offset from the bar window's left edge to the pointer grab point.
   * @returns Updated window bounds clamped to the active display work area.
   */
  dragAlongTopRail(screenX: number, grabOffsetX: number): ScreenOverlayBounds {
    const display = this.resolveDisplayForScreenX(screenX)
    this.displayId = display.id
    const effectiveLayout = this.activeLayout()
    const effectiveSheet = effectiveLayout.maxSheetHeight === 0 ? 0 : this.sheetHeight
    const snapped = computeScreenBarBounds(display, 'left', effectiveSheet, effectiveLayout)
    const minX = Math.round(display.workArea.x)
    const maxX = Math.max(minX, Math.round(display.workArea.x + display.workArea.width - snapped.width))
    const x = Math.max(minX, Math.min(maxX, Math.round(screenX - grabOffsetX)))
    this.currentBounds = { x, y: snapped.y, width: snapped.width, height: snapped.height }
    this.dragHoldUntil = this.now() + DRAG_HOLD_MS
    const window = this.liveWindow()
    if (window !== undefined) window.setBounds(this.currentBounds)
    return this.currentBounds
  }

  /**
   * Finish a top-rail drag and magnetically snap the bar to the top-left, top-center, or top-right slot
   * of the display containing `screenX`.
   * @param screenX - Release pointer X coordinate in virtual screen space.
   * @param grabOffsetX - Offset from the bar window's left edge to the pointer grab point.
   * @returns Chosen horizontal snap position.
   */
  finishTopRailDrag(screenX: number, grabOffsetX: number): ScreenBarSnapPosition {
    this.dragHoldUntil = 0
    const display = this.resolveDisplayForScreenX(screenX)
    const width = Math.min(this.activeLayout().pillWidth, Math.max(1, Math.round(display.workArea.width)))
    const centerX = (screenX - grabOffsetX) + width / 2
    const ratio = (centerX - display.workArea.x) / Math.max(1, display.workArea.width)
    const snap: ScreenBarSnapPosition = ratio < 1 / 3 ? 'left' : ratio > 2 / 3 ? 'right' : 'center'
    this.displayId = display.id
    this.setSnapPosition(snap, display.id)
    try {
      this.onCommand?.({
        type: 'screen.command',
        command: { action: 'snapPosition', position: snap, displayId: display.id },
        timestamp: this.now(),
      })
    } catch (error) {
      console.error('screen bar: drag snap listener failed', error)
    }
    return snap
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

  /**
   * Let an action of the agent reach the window below. The bar stays on screen; only the pointer and the keyboard
   * focus go through it for a moment.
   */
  letInputThrough(): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.setIgnoreMouseEvents?.(true)
    if (window.isFocused?.() === true) window.blur?.()
    this.endInputThroughAfter(this.inputThroughMs)
  }

  /** The action that {@link letInputThrough} made room for was sent: the bar takes the person's clicks again. */
  inputWasSent(): void {
    if (this.inputThroughTimer !== undefined) this.endInputThroughAfter(Math.min(INPUT_DELIVERY_MS, this.inputThroughMs))
  }

  private endInputThroughAfter(ms: number): void {
    clearTimeout(this.inputThroughTimer)
    this.inputThroughTimer = setTimeout(() => { this.endInputThrough() }, ms)
    this.inputThroughTimer.unref()
  }

  private endInputThrough(): void {
    if (this.inputThroughTimer === undefined) return
    clearTimeout(this.inputThroughTimer)
    this.inputThroughTimer = undefined
    this.liveWindow()?.setIgnoreMouseEvents?.(false)
  }

  /** Destroy the pre-created bar window and remove all IPC, polling, audio port, and display listeners; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.visible = false
    this.endInputThrough()
    this.dock.dispose()
    this.permissionsPoller.dispose()
    this.closeActiveAudioPort()
    const window = this.window
    this.window = undefined
    if (window !== undefined && !window.isDestroyed()) {
      this.suppressClosedAnomaly = true
      try {
        this.levelController.restore(window)
        window.destroy()
      } finally {
        this.suppressClosedAnomaly = false
      }
    }
    this.ipcMainFacade.removeHandler(SCREEN_BAR_IPC.stateGet)
    this.ipcMainFacade.removeHandler(SCREEN_BAR_IPC.command)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.answerAction)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.focusRequest)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.permissionsGet)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.permissionsAction)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.firstUse)
    this.ipcMainFacade.removeHandler(EXTENDED_BAR_IPC.dragEnd)
    this.ipcMainFacade.off(SCREEN_BAR_IPC.audioFrame, this.handleAudioFrameIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.audioPort, this.handleAudioPortIpc)
    this.ipcMainFacade.off(SCREEN_BAR_IPC.contentHeight, this.handleContentHeightIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.permissionsPoll, this.handlePermissionsPollIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.dragMove, this.handleDragMoveIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.orbMode, this.handleOrbModeIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.dockExpand, this.handleDockExpandIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.dockCollapse, this.handleDockCollapseIpc)
    this.ipcMainFacade.off(EXTENDED_BAR_IPC.dockHold, this.handleDockHoldIpc)
    this.screenFacade.off('display-metrics-changed', this.handleDisplayMetricsChanged)
    this.screenFacade.off('display-removed', this.handleDisplayRemoved)
  }

  private forwardRawAudioFrame(rawMetadata: unknown, rawBytes: unknown): void {
    if (!this.isVisible) return
    const metadata = parseScreenAudioFrameMetadata(rawMetadata)
    if (metadata === undefined) return
    const pcmBytes = rawBytes instanceof Uint8Array
      ? rawBytes
      : rawBytes instanceof Int16Array
        ? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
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

  private closeActiveAudioPort(): void {
    const port = this.activeAudioPort
    this.activeAudioPort = undefined
    if (port === undefined) return
    try { port.close() } catch (_error) {
      // Closing an already closed MessagePort during hide or dispose is safe to ignore.
    }
  }

  private traceWindow(event: string): void {
    if (!this.windowTrace.enabled) return
    const window = this.liveWindow()
    this.windowTrace.record({
      at: this.now(),
      role: 'bar',
      event,
      level: this.levelController.level ?? 'normal',
      visible: this.visible,
      focused: window?.isFocused?.(),
      focusable: window?.isFocusable?.(),
      bounds: this.currentBounds,
      stateKind: this.state.kind,
    })
  }

  private createBarBrowserWindow(): ScreenBarBrowserWindowLike {
    this.levelController.reset()
    this.rendererGone = false
    const window = this.createWindowFn({
      x: this.currentBounds.x,
      y: this.currentBounds.y,
      width: this.currentBounds.width,
      height: this.currentBounds.height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: this.platform !== 'darwin',
      hasShadow: false,
      focusable: true,
      // A macOS panel joins every Space, including another app's full-screen Space, and takes key focus without activating Orsus.
      ...(this.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    if (this.platform === 'darwin') {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    } else if (this.platform === 'linux') {
      window.setVisibleOnAllWorkspaces(true)
    }
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedBarDocumentUrl(url, this.documentHref)) event.preventDefault()
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.disposed || this.window !== window || details?.reason === 'clean-exit') return
      this.rendererGone = true
      this.closeActiveAudioPort()
      this.traceWindow('render-process-gone')
      this.notifyWindowAnomaly('render-process-gone')
    })
    window.webContents.on('unresponsive', () => {
      if (this.disposed || this.window !== window) return
      this.rendererGone = true
      this.closeActiveAudioPort()
      this.traceWindow('unresponsive')
      this.notifyWindowAnomaly('unresponsive')
    })
    window.on?.('focus', () => {
      if (this.disposed || this.window !== window) return
      this.traceWindow('focus')
      try {
        this.onFocusFn?.()
      } catch (error) {
        console.error('screen bar: focus listener failed', error)
      }
    })
    window.on?.('close', (event) => {
      if (this.disposed || this.window !== window) return
      if (RUNNING_BAR_STATES.has(this.state.kind)) {
        event?.preventDefault?.()
        this.traceWindow('close-prevented')
        this.notifyWindowAnomaly('close')
      }
    })
    window.on?.('closed', () => {
      if (this.disposed || this.suppressClosedAnomaly || this.window !== window) return
      this.closeActiveAudioPort()
      this.window = undefined
      this.visible = false
      this.traceWindow('closed')
      this.notifyWindowAnomaly('closed')
    })
    window.on?.('hide', () => {
      if (this.disposed || this.suppressHideAnomaly || this.window !== window) return
      this.visible = false
      this.traceWindow('external-hide')
      this.notifyWindowAnomaly('hide')
    })
    window.on?.('minimize', () => {
      if (this.disposed || this.window !== window) return
      this.traceWindow('external-minimize')
      this.notifyWindowAnomaly('minimize')
    })
    void window.loadURL(this.documentUrl).then(() => {
      if (this.disposed || this.window !== window) return
      this.pushState()
      this.pushFirstUse()
      if (this.speechReadiness !== undefined) {
        window.webContents.send(EXTENDED_BAR_IPC.voiceEvent, this.speechReadiness)
      }
    }).catch((error: unknown) => {
      if (!this.disposed) console.warn('screen bar: failed loading document', error)
    })
    return window
  }

  private notifyWindowAnomaly(
    reason: 'hide' | 'minimize' | 'close' | 'closed' | 'render-process-gone' | 'unresponsive',
  ): void {
    try {
      this.onWindowAnomaly?.(reason)
    } catch (error) {
      console.error('screen bar: window anomaly listener failed', error)
    }
  }

  private liveWindow(): ScreenBarBrowserWindowLike | undefined {
    if (this.disposed
      || this.window === undefined
      || this.window.isDestroyed()
      || this.rendererGone
      || this.window.webContents.isDestroyed?.() === true
      || this.window.webContents.isCrashed?.() === true) {
      return undefined
    }
    return this.window
  }

  private resolveDisplay(displayId: number): ScreenDisplayInfo {
    const match = this.screenFacade.getAllDisplays().find(display => display.id === displayId)
    return match ?? this.screenFacade.getPrimaryDisplay()
  }

  private resolveDisplayForScreenX(screenX: number): ScreenDisplayInfo {
    const displays = this.screenFacade.getAllDisplays()
    const inWorkArea = displays.find(
      display => screenX >= display.workArea.x && screenX < display.workArea.x + display.workArea.width,
    )
    if (inWorkArea !== undefined) return inWorkArea
    const inBounds = displays.find(
      display => screenX >= display.bounds.x && screenX < display.bounds.x + display.bounds.width,
    )
    if (inBounds !== undefined) return inBounds
    let nearest: ScreenDisplayInfo | undefined
    let bestDistance = Number.POSITIVE_INFINITY
    for (const display of displays) {
      const left = display.workArea.x
      const right = display.workArea.x + display.workArea.width
      const distance = screenX < left ? left - screenX : screenX > right ? screenX - right : 0
      if (distance < bestDistance) {
        bestDistance = distance
        nearest = display
      }
    }
    return nearest ?? this.resolveDisplay(this.displayId)
  }

  private activeLayout(): ScreenBarLayoutConfig {
    if (this.dock.docked) {
      return {
        ...this.layout,
        pillWidth: SCREEN_BAR_ORB_SIZE,
        pillHeight: SCREEN_BAR_ORB_SIZE,
        maxSheetHeight: 0,
      }
    }
    return this.layout
  }

  private repositionOnDisplay(display: ScreenDisplayInfo): void {
    this.dragHoldUntil = 0
    const snap = this.snapPositionForDisplay(display.id)
    const effectiveLayout = this.activeLayout()
    const effectiveSheet = effectiveLayout.maxSheetHeight === 0 ? 0 : this.sheetHeight
    this.currentBounds = computeScreenBarBounds(display, snap, effectiveSheet, effectiveLayout)
    const window = this.liveWindow()
    if (window !== undefined) window.setBounds(this.currentBounds)
  }

  /**
   * Re-apply the dock's eligibility and the explicit collapsed flag.
   * @returns Whether the bar changed between its icon and the full bar.
   */
  private syncDock(): boolean {
    const before = this.dock.docked
    const collapsed = this.orbMode === true
    const eligible = this.visible && this.state.kind !== 'review' && !this.firstUse.show && collapsed
    this.dock.update(eligible, collapsed)
    return before !== this.dock.docked
  }

  private applyDockPresentation(): void {
    this.repositionOnDisplay(this.resolveDisplay(this.displayId))
    this.pushState()
    try {
      this.onPresentationChange?.()
    } catch (error) {
      console.error('screen bar: presentation listener failed', error)
    }
  }

  private pushState(): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.webContents.send(SCREEN_BAR_IPC.stateChanged, this.snapshot())
  }

  private pushFirstUse(): void {
    const window = this.liveWindow()
    if (window === undefined) return
    window.webContents.send(EXTENDED_BAR_IPC.firstUseChanged, this.firstUse)
  }

  private notifyFirstUse(state: ScreenBarFirstUseState): void {
    try {
      this.onFirstUseChange?.(state)
    } catch (error) {
      console.error('screen bar: first-use listener failed', error)
    }
  }

  private canDecideApproval(approvalId: string): boolean {
    if (!this.isVisible || this.state.kind !== 'review' || this.state.approval !== approvalId) return false
    const review = this.state.review
    if (review === undefined) return false
    if ('canDecide' in review && !review.canDecide) return false
    if ('approvalId' in review && review.approvalId !== approvalId) return false
    if ('id' in review && review.id !== approvalId) return false
    if ('kind' in review && review.kind !== 'approval') return false
    return true
  }

  private applyRendererCommand(command: ScreenBarCommand): void {
    if ((command.action === 'approve' || command.action === 'deny') && !this.canDecideApproval(command.approvalId)) {
      this.pushVoiceEvent({ kind: 'error', code: 'review-unavailable', message: 'review-unavailable' })
      return
    }
    if (command.action === 'snapPosition') {
      this.setSnapPosition(command.position, command.displayId ?? this.displayId)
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
      && isAllowedBarDocumentUrl(senderFrame.url, this.documentHref)
  }

  private assertOwnedSender(sender: unknown, senderFrame: { readonly url: string } | null): void {
    if (!this.isOwnedSender(sender, senderFrame)) {
      throw new Error('screen bar: rejected IPC from an unowned renderer')
    }
  }
}
