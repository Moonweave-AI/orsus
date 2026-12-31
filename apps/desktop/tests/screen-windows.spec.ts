import { EventEmitter } from 'node:events'
import type { BrowserWindowConstructorOptions, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  decodeScreenAudioFrame,
  type ScreenCommandMessage,
} from '../src/host-protocol.ts'
import {
  createScreenBarPreloadApi,
  type ScreenBarIpcRenderer,
} from '../src/screen-bar-preload.ts'
import {
  DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT,
  DEFAULT_SCREEN_BAR_PILL_HEIGHT,
  DEFAULT_SCREEN_BAR_PILL_WIDTH,
  computeScreenBarBounds,
  resolveScreenBarLayoutConfig,
  ScreenBarWindow,
  serveScreenBarDocument,
  type ScreenBarBrowserWindowLike,
  type ScreenBarIpcMainFacade,
  type ScreenDisplayFacade,
  type ScreenDisplayInfo,
} from '../src/screen-bar-window.ts'
import {
  SCREEN_BAR_IPC,
  SCREEN_BAR_URL,
  SCREEN_OVERLAY_IPC,
  SCREEN_OVERLAY_URL,
  type ScreenOverlayUpdatePayload,
} from '../src/screen-ipc.ts'
import { createScreenOverlayPreloadApi } from '../src/screen-overlay-preload.ts'
import {
  DesktopScreenShell,
  type DesktopScreenTimingEntry,
} from '../src/screen-shell.ts'
import {
  SCREEN_WINDOW_LEVEL_BY_STATE,
  screenWindowLevelForState,
} from '../src/screen-window-level.ts'
import {
  createScreenWindowTraceFromEnv,
  SCREEN_WINDOW_TRACE_ENV,
  ScreenWindowTrace,
} from '../src/screen-window-trace.ts'
import {
  ScreenOverlayWindowManager,
  serveScreenOverlayDocument,
  type ScreenOverlayBrowserWindowLike,
} from '../src/screen-overlay-window.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcMain: {},
  ipcRenderer: {},
  screen: {},
}))

class FakeScreenFacade extends EventEmitter implements ScreenDisplayFacade {
  displays: ScreenDisplayInfo[]

  constructor(initial: ScreenDisplayInfo[]) {
    super()
    this.displays = [...initial]
  }

  getPrimaryDisplay(): ScreenDisplayInfo {
    return this.displays[0]!
  }

  getAllDisplays(): readonly ScreenDisplayInfo[] {
    return this.displays
  }
}

type InvokeListener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
type EventListener = (event: IpcMainEvent, ...args: unknown[]) => void

function createFakeIpcMain() {
  const handlers = new Map<string, InvokeListener>()
  const listeners = new Map<string, Set<EventListener>>()
  const facade: ScreenBarIpcMainFacade = {
    handle: vi.fn((channel: string, listener: InvokeListener) => { handlers.set(channel, listener) }),
    removeHandler: vi.fn((channel: string) => { handlers.delete(channel) }),
    on: vi.fn((channel: string, listener: EventListener) => {
      let set = listeners.get(channel)
      if (set === undefined) { set = new Set(); listeners.set(channel, set) }
      set.add(listener)
    }),
    off: vi.fn((channel: string, listener: EventListener) => {
      listeners.get(channel)?.delete(listener)
    }),
  }
  return {
    facade,
    handlers,
    listeners,
    invoke(channel: string, event: { sender: unknown; senderFrame: { url: string } | null }, ...args: unknown[]) {
      const handler = handlers.get(channel)
      if (handler === undefined) throw new Error(`missing IPC handler ${channel}`)
      return handler(event as IpcMainInvokeEvent, ...args)
    },
    emit(channel: string, event: { sender: unknown; senderFrame: { url: string } | null }, ...args: unknown[]) {
      for (const listener of listeners.get(channel) ?? []) {
        listener(event as IpcMainEvent, ...args)
      }
    },
  }
}

class FakeBrowserWindow implements ScreenBarBrowserWindowLike, ScreenOverlayBrowserWindowLike {
  destroyed = false
  visible = false
  minimized = false
  focused = false
  focusable = true
  crashed = false
  readonly loadedUrls: string[] = []
  windowOpenHandler: ((details: { readonly url: string }) => { readonly action: 'deny' }) | undefined
  willNavigateListener: ((event: { preventDefault(): void }, url: string) => void) | undefined
  private readonly webContentsListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  private readonly windowListeners = new Map<string, Set<(event?: { preventDefault?: () => void }) => void>>()
  readonly webContents = {
    mainFrame: { url: SCREEN_BAR_URL },
    send: vi.fn(),
    setWindowOpenHandler: vi.fn((handler: (details: { readonly url: string }) => { readonly action: 'deny' }) => {
      this.windowOpenHandler = handler
    }),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (event === 'will-navigate') {
        this.willNavigateListener = listener
      }
      let set = this.webContentsListeners.get(event)
      if (set === undefined) { set = new Set(); this.webContentsListeners.set(event, set) }
      set.add(listener)
    }),
    isDestroyed: () => this.destroyed,
    isCrashed: () => this.crashed,
  }
  readonly show = vi.fn(() => { this.visible = true; this.minimized = false })
  readonly showInactive = vi.fn(() => { this.visible = true; this.minimized = false })
  readonly hide = vi.fn(() => {
    this.visible = false
    this.focused = false
    this.emitWindow('hide')
  })
  readonly restore = vi.fn(() => { this.minimized = false })
  readonly focus = vi.fn(() => {
    this.focused = true
    this.emitWindow('focus')
  })
  readonly blur = vi.fn(() => { this.focused = false })
  readonly moveTop = vi.fn()
  readonly destroy = vi.fn(() => {
    this.destroyed = true
    this.visible = false
    this.minimized = false
    this.focused = false
    this.emitWindow('closed')
  })
  readonly on = vi.fn((
    event: 'focus' | 'hide' | 'minimize' | 'close' | 'closed',
    listener: (event?: { preventDefault?: () => void }) => void,
  ) => {
    let set = this.windowListeners.get(event)
    if (set === undefined) { set = new Set(); this.windowListeners.set(event, set) }
    set.add(listener)
  })
  readonly setBounds = vi.fn()
  readonly setIgnoreMouseEvents = vi.fn()
  readonly setAlwaysOnTop = vi.fn()
  readonly setVisibleOnAllWorkspaces = vi.fn()
  readonly setContentProtection = vi.fn()
  readonly loadURL = vi.fn(async (url: string) => {
    this.loadedUrls.push(url)
    this.webContents.mainFrame.url = url
  })

  constructor(readonly options: BrowserWindowConstructorOptions) {
    if (typeof options.focusable === 'boolean') this.focusable = options.focusable
  }

  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
  isMinimized(): boolean { return this.minimized }
  isFocused(): boolean { return this.focused }
  isFocusable(): boolean { return this.focusable }

  emitWindow(event: 'focus' | 'hide' | 'minimize' | 'close' | 'closed', payload?: { preventDefault?: () => void }): void {
    for (const listener of this.windowListeners.get(event) ?? []) {
      listener(payload)
    }
  }

  emitWebContents(event: 'render-process-gone' | 'unresponsive', ...args: unknown[]): void {
    for (const listener of this.webContentsListeners.get(event) ?? []) {
      listener({}, ...args)
    }
  }
}

const DISPLAY_PRIMARY: ScreenDisplayInfo = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 24, width: 1920, height: 1056 },
  scaleFactor: 2,
}

const DISPLAY_SECONDARY: ScreenDisplayInfo = {
  id: 2,
  bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
  workArea: { x: 1920, y: 0, width: 2560, height: 1400 },
  scaleFactor: 1,
}

describe('ScreenBarWindow', () => {
  it('pre-creates one hidden frameless transparent window with content protection and no always-on-top level until shown', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    const created: FakeBrowserWindow[] = []
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      platform: 'darwin',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      createWindow: (options) => {
        const win = new FakeBrowserWindow(options)
        created.push(win)
        return win
      },
    })

    expect(created).toHaveLength(1)
    const win = created[0]!
    expect(win.options).toMatchObject({
      width: DEFAULT_SCREEN_BAR_PILL_WIDTH,
      height: DEFAULT_SCREEN_BAR_PILL_HEIGHT,
      type: 'panel',
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: false,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: '/app/lib/screen-bar-preload.cjs',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled()
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    expect(win.loadedUrls).toEqual([SCREEN_BAR_URL])
    expect(bar.isVisible).toBe(false)

    // Blocks external popup windows and cross-origin navigation.
    expect(win.windowOpenHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' })
    const navEvent = { preventDefault: vi.fn() }
    win.willNavigateListener?.(navEvent, 'https://example.com')
    expect(navEvent.preventDefault).toHaveBeenCalledOnce()

    bar.dispose()
    expect(win.destroy).toHaveBeenCalledOnce()
    expect(ipc.handlers.size).toBe(0)
    expect(screen.listenerCount('display-metrics-changed')).toBe(0)
    expect(screen.listenerCount('display-removed')).toBe(0)
  })

  it('uses showInactive and never steals focus while working or paused, focusing only for explicit ready/teaching input requests or review', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      platform: 'win32',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      createWindow: (options) => {
        win = new FakeBrowserWindow(options)
        return win
      },
    })
    expect(win.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
    expect(win.options).not.toHaveProperty('type')

    // Opening in idle/voice-ready uses showInactive and does not steal focus.
    bar.show()
    expect(win.showInactive).toHaveBeenCalledTimes(1)
    expect(win.show).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()

    // While working, neither setState nor requestInputFocus may ever call focus().
    bar.setState({ kind: 'working', step: { label: 'Clicking Save' } }, { focusInput: true })
    expect(bar.requestInputFocus()).toBe(false)
    expect(win.focus).not.toHaveBeenCalled()

    // While paused (person has control), focus must not be stolen.
    bar.setState({ kind: 'paused', by: 'mouse', pinned: false, since: 10 }, { focusInput: true })
    expect(bar.requestInputFocus()).toBe(false)
    expect(win.focus).not.toHaveBeenCalled()

    // Transitioning into review focuses the bar so ⌘↵ / D shortcuts work.
    bar.setState({ kind: 'review', approval: 'appr-1' })
    bar.setState({ kind: 'review', approval: 'appr-1' })
    expect(win.focus).toHaveBeenCalledTimes(1)

    // A ready or teaching state change alone never focuses the bar, even in text input mode.
    bar.setState({ kind: 'ready', inputMode: 'text' })
    expect(win.focus).toHaveBeenCalledTimes(1)
    bar.setState({ kind: 'teaching', marks: [], inputMode: 'text' })
    expect(win.focus).toHaveBeenCalledTimes(1)
    // An explicit request (click into the text field) does.
    expect(bar.requestInputFocus()).toBe(true)
    expect(win.focus).toHaveBeenCalledTimes(2)

    // Finished state never steals focus.
    bar.setState({ kind: 'finished', outcome: 'done' }, { focusInput: true })
    expect(bar.requestInputFocus()).toBe(false)
    expect(win.focus).toHaveBeenCalledTimes(2)

    // Showing with explicit focusInput in ready uses show() + moveTop() + focus() and reports isFocused().
    bar.hide()
    expect(bar.isFocused()).toBe(false)
    bar.setState({ kind: 'ready' }, { barVisible: true, focusInput: true })
    expect(win.show).toHaveBeenCalled()
    expect(win.moveTop).toHaveBeenCalled()
    expect(bar.isFocused()).toBe(true)

    bar.dispose()
  })

  it('caps sheet height at 480 px and remembers snap positions per display across display moves and removals', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY, DISPLAY_SECONDARY])
    const ipc = createFakeIpcMain()
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      createWindow: (options) => {
        win = new FakeBrowserWindow(options)
        return win
      },
    })

    // Default snap on display 1 is center: (1920 - 406) / 2 = 757, y = 24 + 16 = 40.
    expect(bar.bounds).toEqual({ x: 757, y: 40, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })

    // Sheet height caps at 480 px below the bar itself.
    expect(bar.setSheetHeight(999)).toEqual({
      x: 757,
      y: 40,
      width: 406,
      height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT,
    })
    expect(bar.setSheetHeight(120).height).toBe(DEFAULT_SCREEN_BAR_PILL_HEIGHT + 120)

    // Snap left on display 1, snap right on display 2.
    expect(bar.setSnapPosition('left', 1)).toEqual({ x: 16, y: 40, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + 120 })
    bar.setSnapPosition('right', 2)
    expect(bar.snapPositionForDisplay(1)).toBe('left')
    expect(bar.snapPositionForDisplay(2)).toBe('right')

    // Moving to display 2 applies display 2's remembered right snap: 1920 + 2560 - 406 - 16 = 4058.
    expect(bar.moveToDisplay(2)).toEqual({ x: 4058, y: 16, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + 120 })
    expect(bar.currentDisplayId).toBe(2)

    // Removing display 2 returns cleanly to primary display 1 with its remembered left snap.
    screen.displays = [DISPLAY_PRIMARY]
    screen.emit('display-removed', {}, DISPLAY_SECONDARY)
    expect(bar.currentDisplayId).toBe(1)
    expect(bar.bounds).toEqual({ x: 16, y: 40, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + 120 })
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 16, y: 40, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + 120 })

    bar.dispose()
  })

  it('validates preload IPC commands, rejects unowned senders, and forwards binary PCM audio frames', async () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    const commands: ScreenCommandMessage[] = []
    const packets: Uint8Array[] = []
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      now: () => 1234,
      onCommand: (message) => { commands.push(message) },
      onAudioFrame: (packet) => { packets.push(packet) },
      createWindow: (options) => {
        win = new FakeBrowserWindow(options)
        return win
      },
    })

    const ownedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const unownedEvent = { sender: {}, senderFrame: { url: 'https://evil.example/' } }

    expect(() => ipc.invoke(SCREEN_BAR_IPC.stateGet, unownedEvent)).toThrow(/unowned/)
    expect(() => ipc.invoke(SCREEN_BAR_IPC.command, ownedEvent, { action: 'invalid' })).toThrow(/invalid/)

    // Wire preload API directly through the fake IPC transport to verify exact surface and round-trips.
    const ipcRendererListeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>()
    const fakeRendererIpc: ScreenBarIpcRenderer = {
      invoke: async (channel, ...args) => ipc.invoke(channel, ownedEvent, ...args),
      send: (channel, ...args) => { ipc.emit(channel, ownedEvent, ...args) },
      on: (channel, listener) => {
        let set = ipcRendererListeners.get(channel)
        if (set === undefined) { set = new Set(); ipcRendererListeners.set(channel, set) }
        set.add(listener)
      },
      off: (channel, listener) => { ipcRendererListeners.get(channel)?.delete(listener) },
    }
    const api = createScreenBarPreloadApi(fakeRendererIpc)
    expect(Object.keys(api)).toEqual(['screen', 'audio'])
    expect(Object.keys(api.screen)).toEqual(['state', 'command'])
    expect(Object.keys(api.audio)).toEqual(['frames'])

    expect(await api.screen.state.get()).toMatchObject({ visible: false, state: { kind: 'idle' }, docked: false })
    // Without an eligible state the dock messages change nothing.
    api.screen.state.expandDock()
    api.screen.state.collapseDock()
    api.screen.state.setDockHold(true)
    api.screen.state.setDockHold(false)
    expect(bar.isCompact).toBe(false)
    bar.show()
    await api.screen.command.send('Open calendar')
    await api.screen.command.snapPosition('right')
    const evidence = { question: 'Send?', whatGoesOut: { summary: 'Calendar' }, canDecide: true }
    bar.setState({ kind: 'review', approval: 'appr-7' })
    await api.screen.command.approve('appr-7')
    bar.setState({ kind: 'review', approval: 'appr-7', review: { ...evidence, approvalId: 'appr-7', canDecide: false } })
    await api.screen.command.approve('appr-7')
    bar.setState({ kind: 'review', approval: 'appr-7', review: { ...evidence, approvalId: 'appr-7' } })
    await api.screen.command.approve('appr-7')
    bar.setState({ kind: 'review', approval: 'appr-8', review: { ...evidence, approvalId: 'appr-8' } })
    await api.screen.command.approve('appr-7')
    await api.screen.command.deny('appr-8')
    await api.screen.command.pin(true)
    await api.screen.command.openConversation('sess-1')
    await api.screen.command.newTask()
    await api.screen.command.stop()

    expect(commands.map(entry => entry.command)).toEqual([
      { action: 'send', text: 'Open calendar' },
      { action: 'snapPosition', position: 'right' },
      { action: 'approve', approvalId: 'appr-7' },
      { action: 'deny', approvalId: 'appr-8' },
      { action: 'pin', pinned: true },
      { action: 'openConversation', sessionId: 'sess-1' },
      { action: 'newTask' },
      { action: 'stop' },
    ])

    bar.hide()
    const pcm = new Int16Array([100, -250, 32767, -32768])
    api.audio.frames.send(pcm, { streamId: 5, sequence: 0, sampleRate: 16000, channels: 1 })
    expect(packets).toHaveLength(0)
    bar.show()
    api.audio.frames.send(pcm, { streamId: 5, sequence: 1, sampleRate: 16000, channels: 1 })
    expect(packets).toHaveLength(1)
    const decoded = decodeScreenAudioFrame(packets[0]!)
    expect(decoded.streamId).toBe(5)
    expect(decoded.sequence).toBe(1)
    expect(decoded.sampleRate).toBe(16000)
    expect(Array.from(decoded.pcm)).toEqual([100, -250, 32767, -32768])

    // Fallback shell document serves cleanly over custom protocol.
    const doc = serveScreenBarDocument(new Request(SCREEN_BAR_URL))
    expect(doc.status).toBe(200)
    expect(doc.headers.get('content-type')).toContain('text/html')
    expect(await doc.text()).toContain('orsusScreenBar')
    expect(serveScreenBarDocument(new Request(SCREEN_BAR_URL, { method: 'POST' })).status).toBe(405)
    expect(serveScreenBarDocument(new Request('orsus-app://screen-bar/missing.html')).status).toBe(404)

    bar.dispose()
  })

  it('keeps top-rail drag magnetized to workArea top, snaps across full display width, and shrinks to compact 56x56 orb bounds', async () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY, DISPLAY_SECONDARY])
    const ipc = createFakeIpcMain()
    const commands: ScreenCommandMessage[] = []
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      layout: { topMargin: 8 },
      firstUseCompleted: true,
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      now: () => 555,
      onCommand: (message) => { commands.push(message) },
      createWindow: (options) => {
        win = new FakeBrowserWindow(options)
        return win
      },
    })

    // Top-docked at y = workArea.y (24) + topMargin (8) = 32.
    expect(bar.bounds).toEqual({ x: 757, y: 32, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })

    // Drag along the top rail on display 1 -> y stays locked at 32, x clamps inside display 1.
    expect(bar.dragAlongTopRail(150, 20)).toEqual({ x: 130, y: 32, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })
    // Release on the left third -> snaps to left slot (x = 16, y = 32).
    expect(bar.finishTopRailDrag(150, 20)).toBe('left')
    expect(bar.bounds).toEqual({ x: 16, y: 32, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })
    expect(commands.at(-1)?.command).toEqual({ action: 'snapPosition', position: 'left', displayId: 1 })

    // Drag across onto secondary display (workArea x = 1920..4480) right third -> snaps to right of display 2 at y = 0 + 8 = 8.
    expect(bar.finishTopRailDrag(4100, 20)).toBe('right')
    expect(bar.currentDisplayId).toBe(2)
    expect(bar.bounds).toEqual({ x: 4058, y: 8, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })

    // Collapsing to orb mode shrinks window to 56x56 snapped to top-right so rest of top edge is click-through.
    bar.show()
    bar.setState({ kind: 'working' })
    expect(bar.setOrbMode(true)).toEqual({ x: 4408, y: 8, width: 56, height: 56 })
    // Expanding restores full 560px width.
    expect(bar.setOrbMode(false)).toEqual({ x: 4058, y: 8, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT })

    bar.dispose()
  })

  it('rests as a 56x56 icon while the pointer is away and opens to the full bar on hover, hold, or request', () => {
    class PointerScreenFacade extends FakeScreenFacade {
      point = { x: 0, y: 900 }
      getCursorScreenPoint(): { readonly x: number; readonly y: number } { return this.point }
    }
    const screen = new PointerScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    let now = 10_000
    let poll: (() => void) | undefined
    const presentationChanges = vi.fn()
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      firstUseCompleted: true,
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      now: () => now,
      dock: { pollMs: 100, expandDelayMs: 0, collapseDelayMs: 0, agentQuietMs: 500 },
      dockTimers: {
        setInterval: (callback) => { poll = callback; return 'poll' },
        clearInterval: () => { poll = undefined },
      },
      onPresentationChange: presentationChanges,
      createWindow: (options) => {
        win = new FakeBrowserWindow(options)
        return win
      },
    })
    const ownedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const unownedEvent = { sender: {}, senderFrame: { url: 'https://evil.example/' } }
    const tick = (point: { readonly x: number; readonly y: number }): void => {
      screen.point = point
      now += 100
      poll?.()
    }
    const ICON = { x: 932, y: 40, width: 56, height: 56 }
    const FULL = { x: 757, y: 40, width: 406, height: DEFAULT_SCREEN_BAR_PILL_HEIGHT }
    const ON_BAR = { x: 950, y: 60 }
    const AWAY = { x: 10, y: 900 }

    bar.show()
    bar.setState({ kind: 'ready' })
    expect(bar.isTrackingPointer).toBe(false)
    // Open bar stays expanded while working even when the pointer leaves; it only docks when explicitly collapsed.
    bar.setState({ kind: 'working' })
    expect(bar.isTrackingPointer).toBe(false)
    expect(bar.isCompact).toBe(false)
    expect(bar.bounds).toEqual(FULL)
    tick(AWAY)
    expect(bar.isCompact).toBe(false)
    expect(bar.bounds).toEqual(FULL)

    // Explicit collapse enters 56x56 orb mode and starts pointer tracking for hover-expand.
    expect(bar.setOrbMode(true)).toEqual(ICON)
    expect(bar.isTrackingPointer).toBe(true)
    expect(bar.isCompact).toBe(true)
    expect(bar.snapshot()).toMatchObject({ docked: true })
    tick(AWAY)
    tick(ON_BAR)
    expect(bar.isCompact).toBe(false)
    expect(bar.bounds).toEqual(FULL)
    expect(bar.snapshot()).toMatchObject({ docked: false })
    expect(presentationChanges).toHaveBeenCalled()

    // Agent pointer actions do not open the icon until the quiet period ends.
    tick(AWAY)
    bar.noteAgentPointer()
    tick(ON_BAR)
    expect(bar.isCompact).toBe(true)
    now += 500
    tick(ON_BAR)
    expect(bar.isCompact).toBe(false)

    // A draft or focused input holds the open bar; malformed and unowned hold messages are ignored.
    ipc.emit('orsus-screen-bar:dock-hold', ownedEvent, true)
    ipc.emit('orsus-screen-bar:dock-hold', ownedEvent, 'yes')
    ipc.emit('orsus-screen-bar:dock-hold', unownedEvent, false)
    tick(AWAY)
    expect(bar.isCompact).toBe(false)
    ipc.emit('orsus-screen-bar:dock-hold', ownedEvent, false)
    tick(AWAY)
    expect(bar.isCompact).toBe(true)

    // Clicking the icon opens it and keeps it open until the pointer has visited the bar.
    ipc.emit('orsus-screen-bar:dock-expand', unownedEvent)
    expect(bar.isCompact).toBe(true)
    ipc.emit('orsus-screen-bar:dock-expand', ownedEvent)
    expect(bar.isCompact).toBe(false)
    tick(AWAY)
    expect(bar.isCompact).toBe(false)
    bar.expandDock()
    expect(bar.bounds).toEqual(FULL)

    // An explicit collapse stays an icon under the pointer; hover after leaving opens it; collapse docks it again.
    expect(bar.setOrbMode(true)).toEqual(FULL)
    ipc.emit('orsus-screen-bar:dock-collapse', unownedEvent)
    expect(bar.isCompact).toBe(false)
    ipc.emit('orsus-screen-bar:dock-collapse', ownedEvent)
    expect(bar.isCompact).toBe(true)
    bar.collapseDock()
    expect(bar.dragAlongTopRail(980, 28)).toMatchObject({ width: 56, height: 56 })
    expect(bar.setOrbMode(false)).toEqual(FULL)
    expect(bar.isTrackingPointer).toBe(false)
    tick(ON_BAR)
    tick(AWAY)
    expect(bar.isCompact).toBe(false)

    // Setup and hidden bars never dock.
    bar.showFirstUseAgain()
    expect(bar.isCompact).toBe(false)
    expect(bar.isTrackingPointer).toBe(false)
    bar.completeFirstUse()
    expect(bar.isTrackingPointer).toBe(false)
    tick(AWAY)
    expect(bar.isCompact).toBe(false)
    bar.setOrbMode(true)
    expect(bar.isTrackingPointer).toBe(true)
    bar.hide()
    expect(bar.isCompact).toBe(false)
    expect(bar.isTrackingPointer).toBe(false)
    expect(bar.bounds).toEqual(FULL)
    bar.show()
    expect(bar.isTrackingPointer).toBe(true)
    expect(bar.bounds).toEqual(ICON)

    // A failing presentation listener does not stop the window from changing layout.
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    presentationChanges.mockImplementationOnce(() => { throw new Error('tray') })
    tick(AWAY)
    tick(ON_BAR)
    expect(bar.bounds).toEqual(FULL)
    expect(error).toHaveBeenCalledWith('screen bar: presentation listener failed', expect.any(Error))
    error.mockRestore()

    bar.dispose()
    expect(bar.isTrackingPointer).toBe(false)
    expect(ipc.listeners.get('orsus-screen-bar:dock-expand')?.size).toBe(0)
    expect(ipc.listeners.get('orsus-screen-bar:dock-collapse')?.size).toBe(0)
    expect(ipc.listeners.get('orsus-screen-bar:dock-hold')?.size).toBe(0)
    bar.expandDock()
    bar.collapseDock()
  })
})

describe('ScreenOverlayWindowManager', () => {
  it('creates one hidden click-through non-focusable overlay per display and tracks display add/remove/metrics', async () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY, DISPLAY_SECONDARY])
    const created: FakeBrowserWindow[] = []
    const changes: { kind: string; displayId: number }[] = []
    const manager = new ScreenOverlayWindowManager({
      preloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'darwin',
      screenFacade: screen,
      onDisplayChange: (change) => { changes.push(change) },
      createWindow: (options) => {
        const win = new FakeBrowserWindow(options)
        created.push(win)
        return win
      },
    })

    expect(manager.size).toBe(2)
    for (const [index, display] of [DISPLAY_PRIMARY, DISPLAY_SECONDARY].entries()) {
      const win = created[index]!
      expect(win.options).toMatchObject({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        show: false,
        transparent: true,
        frame: false,
        focusable: false,
        skipTaskbar: false,
        hasShadow: false,
        webPreferences: {
          preload: '/app/lib/screen-overlay-preload.cjs',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      })
      expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
      expect(win.setAlwaysOnTop).not.toHaveBeenCalled()
      expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      expect(win.setContentProtection).toHaveBeenCalledWith(true)
      expect(win.loadedUrls).toEqual([SCREEN_OVERLAY_URL])
    }

    // Activity on display 2 reveals ONLY display 2's overlay via showInactive().
    manager.updateActivity(
      { displayId: 2, kind: 'click', point: { x: 400, y: 300 }, label: 'Submit' },
      { kind: 'working' },
    )
    expect(created[0]!.showInactive).not.toHaveBeenCalled()
    expect(created[1]!.showInactive).toHaveBeenCalledTimes(1)
    expect(created[1]!.setAlwaysOnTop).toHaveBeenCalledWith(true, 'status')
    const lastSend = created[1]!.webContents.send.mock.lastCall
    expect(lastSend?.[0]).toBe(SCREEN_OVERLAY_IPC.update)
    const sentPayload = lastSend?.[1] as ScreenOverlayUpdatePayload
    expect(sentPayload).toMatchObject({
      displayId: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', label: 'Submit', point: { x: 400, y: 300 } },
    })

    // State refreshes preserve the latest cursor without replaying click ripples.
    manager.updateState({ kind: 'working', step: { label: 'Submitted' } })
    expect(created[1]!.webContents.send.mock.lastCall?.[1]).toMatchObject({
      activity: { kind: 'move', point: { x: 400, y: 300 } },
    })
    manager.updateState({
      kind: 'review', approval: 'a1',
      review: { approvalId: 'a1', question: 'Send?', whatGoesOut: { summary: 'Private' }, canDecide: true },
    })
    expect(created[1]!.webContents.send.mock.lastCall?.[1]).not.toHaveProperty('state.review')

    // Display added creates a third overlay.
    const thirdDisplay: ScreenDisplayInfo = {
      id: 3,
      bounds: { x: -1280, y: 0, width: 1280, height: 800 },
      workArea: { x: -1280, y: 0, width: 1280, height: 760 },
      scaleFactor: 1,
    }
    screen.displays = [DISPLAY_PRIMARY, DISPLAY_SECONDARY, thirdDisplay]
    screen.emit('display-added', {}, thirdDisplay)
    expect(manager.size).toBe(3)
    const thirdWindow = created[2]!

    // Display metrics changed resizes its overlay window.
    const resizedThird: ScreenDisplayInfo = {
      ...thirdDisplay,
      bounds: { x: -1440, y: 0, width: 1440, height: 900 },
    }
    screen.displays = [DISPLAY_PRIMARY, DISPLAY_SECONDARY, resizedThird]
    screen.emit('display-metrics-changed', {}, resizedThird)
    expect(thirdWindow.setBounds).toHaveBeenCalledWith(resizedThird.bounds)

    // Removing display 2 destroys only display 2's overlay.
    screen.displays = [DISPLAY_PRIMARY, resizedThird]
    screen.emit('display-removed', {}, DISPLAY_SECONDARY)
    expect(manager.size).toBe(2)
    expect(created[1]!.destroy).toHaveBeenCalledOnce()
    expect(changes).toEqual([
      { kind: 'added', displayId: 3 },
      { kind: 'metrics-changed', displayId: 3 },
      { kind: 'removed', displayId: 2 },
    ])

    // Returning to idle hides all overlays.
    manager.updateState({ kind: 'idle' })
    expect(manager.snapshots().every(item => !item.visible)).toBe(true)

    manager.updateState({ kind: 'working' })
    expect(created[0]!.webContents.send.mock.lastCall?.[1]).not.toHaveProperty('activity.point')
    manager.updateState({ kind: 'idle' })

    // Overlay canvas HTML uses requestAnimationFrame and respects prefers-reduced-motion without React.
    const response = serveScreenOverlayDocument(new Request(SCREEN_OVERLAY_URL))
    expect(response.status).toBe(200)
    const source = await response.text()
    expect(source).toContain('requestAnimationFrame')
    expect(source).toContain('prefers-reduced-motion')
    expect(source).not.toContain('React')

    // Preload exposes only subscribe().
    const on = vi.fn()
    const off = vi.fn()
    const overlayApi = createScreenOverlayPreloadApi({ on, off })
    expect(Object.keys(overlayApi)).toEqual(['subscribe'])
    const disposeSub = overlayApi.subscribe(vi.fn())
    expect(on).toHaveBeenCalledWith(SCREEN_OVERLAY_IPC.update, expect.any(Function))
    disposeSub()
    expect(off).toHaveBeenCalledWith(SCREEN_OVERLAY_IPC.update, expect.any(Function))

    manager.dispose()
    expect(manager.size).toBe(0)
    expect(screen.listenerCount('display-added')).toBe(0)
    expect(screen.listenerCount('display-removed')).toBe(0)
    expect(screen.listenerCount('display-metrics-changed')).toBe(0)
  })

  it('emits [orsus-timing] marks only when timingsEnabled is true', () => {
    const callbacks = new Map<string, () => void>()
    const shortcutBackend = {
      register: vi.fn((accelerator: string, callback: () => void) => {
        callbacks.set(accelerator, callback)
        return true
      }),
      unregister: vi.fn((accelerator: string) => { callbacks.delete(accelerator) }),
      isRegistered: vi.fn((accelerator: string) => callbacks.has(accelerator)),
    }
    const timings: DesktopScreenTimingEntry[] = []
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    try {
      const enabledShell = new DesktopScreenShell({
        barPreloadPath: '/tmp/bar-preload.cjs',
        overlayPreloadPath: '/tmp/overlay-preload.cjs',
        platform: 'darwin',
        shortcutBackend,
        screenFacade: new FakeScreenFacade([DISPLAY_PRIMARY]),
        ipcMainFacade: createFakeIpcMain().facade,
        createBarWindow: options => new FakeBrowserWindow(options),
        createOverlayWindow: options => new FakeBrowserWindow(options),
        sendToHost: vi.fn(),
        timingsEnabled: true,
        onTiming: (entry) => { timings.push(entry) },
      })
      enabledShell.start()
      callbacks.get('Control+Alt+Space')?.()
      enabledShell.dispose()

      expect(timings.map(entry => entry.label)).toEqual([
        'screen.shell-start',
        'screen.shortcut-to-bar-show',
      ])
      expect(timings.every(entry => Number.isFinite(entry.durationMs) && entry.durationMs >= 0)).toBe(true)
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[orsus-timing] screen.shell-start'))
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[orsus-timing] screen.shortcut-to-bar-show'))

      timings.length = 0
      infoSpy.mockClear()
      callbacks.clear()

      const quietShell = new DesktopScreenShell({
        barPreloadPath: '/tmp/bar-preload.cjs',
        overlayPreloadPath: '/tmp/overlay-preload.cjs',
        platform: 'darwin',
        shortcutBackend,
        screenFacade: new FakeScreenFacade([DISPLAY_PRIMARY]),
        ipcMainFacade: createFakeIpcMain().facade,
        createBarWindow: options => new FakeBrowserWindow(options),
        createOverlayWindow: options => new FakeBrowserWindow(options),
        sendToHost: vi.fn(),
        timingsEnabled: false,
        onTiming: (entry) => { timings.push(entry) },
      })
      quietShell.start()
      callbacks.get('Control+Alt+Space')?.()
      quietShell.dispose()

      expect(timings).toEqual([])
      expect(infoSpy).not.toHaveBeenCalled()
    } finally {
      infoSpy.mockRestore()
    }
  })
})

describe('screen window level policy', () => {
  const alwaysOnTopLevels = (...windows: FakeBrowserWindow[]): unknown[] =>
    windows.flatMap(win => win.setAlwaysOnTop.mock.calls.map((call: readonly unknown[]): unknown => call.length === 1 ? call[0] : call[1]))

  it('maps every session state to floating except working, which uses status', () => {
    const kinds = ['idle', 'ready', 'teaching', 'working', 'paused', 'review', 'finished'] as const
    expect(Object.fromEntries(kinds.map(kind => [kind, SCREEN_WINDOW_LEVEL_BY_STATE[kind]]))).toEqual({
      idle: 'floating', ready: 'floating', teaching: 'floating', working: 'status',
      paused: 'floating', review: 'floating', finished: 'floating',
    })
    expect(screenWindowLevelForState({ kind: 'working' })).toBe('status')
    expect(screenWindowLevelForState({ kind: 'ready' })).toBe('floating')
  })

  it('keeps a finished bar when Orsus is shown, and draws a point on the screen that holds it', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const screen = new FakeScreenFacade([DISPLAY_PRIMARY, DISPLAY_SECONDARY])
      const created: FakeBrowserWindow[] = []
      const manager = new ScreenOverlayWindowManager({
        preloadPath: '/p', platform, screenFacade: screen,
        createWindow: (options) => { const win = new FakeBrowserWindow(options); created.push(win); return win },
      })
      manager.updateActivity({ kind: 'click', point: { x: 2000, y: 30 } }, { kind: 'working' })
      expect(created[1]!.webContents.send).toHaveBeenLastCalledWith(SCREEN_OVERLAY_IPC.update,
        expect.objectContaining({ activity: expect.objectContaining({ point: { x: 80, y: 30 } }) as object }))
      expect(created[0]!.showInactive).not.toHaveBeenCalled()
      expect(created[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(platform === 'win32' ? 0 : 1)
      manager.dispose()
    }
  })

  it('places display-relative positions on their own screen and keeps the cursor for typing and screenshots', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY, DISPLAY_SECONDARY])
    const created: FakeBrowserWindow[] = []
    const manager = new ScreenOverlayWindowManager({
      preloadPath: '/p', platform: 'win32', screenFacade: screen,
      createWindow: (options) => { const win = new FakeBrowserWindow(options); created.push(win); return win },
    })
    const lastActivity = (window: number): unknown =>
      (created[window]!.webContents.send as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]
    // The origin names the second screen, so a small local position is not mistaken for one on the first.
    manager.updateActivity({ kind: 'click', point: { x: 100, y: 50 }, displayOrigin: { x: 1920, y: 0 } }, { kind: 'working' })
    expect(lastActivity(1)).toMatchObject({ activity: { point: { x: 100, y: 50 } } })
    expect(created[0]!.showInactive).not.toHaveBeenCalled()
    for (const kind of ['type', 'capture'] as const) {
      manager.updateActivity({ kind, displayOrigin: { x: 1920, y: 0 } })
      expect(lastActivity(1)).toMatchObject({ activity: { kind, point: { x: 100, y: 50 } } })
    }
    // Scaled layouts may report another origin than Electron: the screen holding the position is used.
    manager.updateActivity({ kind: 'move', point: { x: 10, y: 10 }, displayOrigin: { x: 2400, y: 0 } })
    expect(lastActivity(1)).toMatchObject({ activity: { point: { x: 10, y: 10 } } })
    manager.dispose()
  })

  it('shows no overlay in ready unless marks exist, raises it while working, and lowers it when finished', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const created: FakeBrowserWindow[] = []
    const manager = new ScreenOverlayWindowManager({
      preloadPath: '/p', platform: 'darwin', screenFacade: screen,
      createWindow: (options) => { const win = new FakeBrowserWindow(options); created.push(win); return win },
    })
    const overlay = created[0]!
    manager.updateState({ kind: 'ready' })
    expect(overlay.showInactive).not.toHaveBeenCalled()
    expect(manager.snapshots()[0]?.visible).toBe(false)

    manager.updateActivity({ kind: 'annotate', marks: [{ n: 1, x: 1, y: 1, width: 2, height: 2, label: 'a' }] }, { kind: 'ready' })
    expect(overlay.showInactive).toHaveBeenCalledTimes(1)
    expect(alwaysOnTopLevels(overlay)).toEqual(['floating'])

    manager.updateActivity({ kind: 'idle' }, { kind: 'ready' })
    expect(manager.snapshots()[0]?.visible).toBe(false)

    manager.updateState({ kind: 'working' })
    expect(manager.snapshots()[0]?.visible).toBe(true)
    expect(alwaysOnTopLevels(overlay).at(-1)).toBe('status')

    manager.updateState({ kind: 'finished', outcome: 'done' })
    expect(manager.snapshots()[0]?.visible).toBe(false)
    expect(overlay.hide).toHaveBeenCalled()
    expect(alwaysOnTopLevels(overlay).at(-1)).toBe(false)
    expect(alwaysOnTopLevels(overlay)).not.toContain('screen-saver')
    manager.dispose()
  })

  it('raises the bar only while working, lowers it on every other state and on hide, and never uses screen-saver', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/p', platform: 'darwin', screenFacade: screen, ipcMainFacade: createFakeIpcMain().facade,
      createWindow: (options) => { win = new FakeBrowserWindow(options); return win },
    })
    bar.setState({ kind: 'ready' }, { barVisible: true })
    expect(win.focus).not.toHaveBeenCalled()
    expect(alwaysOnTopLevels(win)).toEqual(['floating'])
    bar.setState({ kind: 'working' })
    expect(alwaysOnTopLevels(win).at(-1)).toBe('status')
    bar.setState({ kind: 'review', approval: 'a' })
    expect(alwaysOnTopLevels(win).at(-1)).toBe('floating')
    bar.setState({ kind: 'working' })
    bar.hide()
    expect(alwaysOnTopLevels(win).at(-1)).toBe(false)
    bar.show()
    expect(alwaysOnTopLevels(win).at(-1)).toBe('status')
    bar.dispose()
    expect(alwaysOnTopLevels(win).at(-1)).toBe(false)
    expect(alwaysOnTopLevels(win)).not.toContain('screen-saver')
    expect(alwaysOnTopLevels(win)).not.toContain('pop-up-menu')
  })

  it('hides the overlay and bar on stop, failure, cancel, and quit', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const windows: FakeBrowserWindow[] = []
    const sendToHost = vi.fn()
    const shell = new DesktopScreenShell({
      barPreloadPath: '/tmp/bar.cjs', overlayPreloadPath: '/tmp/overlay.cjs', platform: 'win32', firstUseCompleted: true,
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => false },
      screenFacade: screen, ipcMainFacade: createFakeIpcMain().facade,
      createBarWindow: (options) => { const win = new FakeBrowserWindow(options); windows.push(win); return win },
      createOverlayWindow: (options) => { const win = new FakeBrowserWindow(options); windows.push(win); return win },
      sendToHost,
    })
    const [bar, overlay] = windows as [FakeBrowserWindow, FakeBrowserWindow]
    const start = (): void => {
      shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true })
      expect(shell.inspect().overlays[0]?.visible).toBe(true)
    }
    start()
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'finished', outcome: 'stopped' }, barVisible: true })
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(alwaysOnTopLevels(overlay).at(-1)).toBe(false)
    expect(alwaysOnTopLevels(bar).at(-1)).toBe('floating')

    start()
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'finished', outcome: 'failed' }, barVisible: true })
    expect(shell.inspect().overlays[0]?.visible).toBe(false)

    start()
    shell.stopFromTray()
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(shell.inspect().bar.visible).toBe(true)
    expect(alwaysOnTopLevels(bar).at(-1)).toBe('floating')

    start()
    shell.dispose()
    expect(overlay.destroy).toHaveBeenCalled()
    expect(bar.destroy).toHaveBeenCalled()
    expect(alwaysOnTopLevels(overlay).at(-1)).toBe(false)
    expect(alwaysOnTopLevels(bar).at(-1)).toBe(false)
  })

  it('records privacy-safe window traces in a bounded ring buffer only when enabled', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const off = new ScreenWindowTrace({ enabled: false })
    const on = new ScreenWindowTrace({ enabled: true, capacity: 3 })
    const manager = new ScreenOverlayWindowManager({
      preloadPath: '/p', platform: 'darwin', screenFacade: screen, windowTrace: off,
      createWindow: options => new FakeBrowserWindow(options),
    })
    manager.updateState({ kind: 'working' })
    expect(off.entries()).toEqual([])
    manager.dispose()

    const traced = new ScreenOverlayWindowManager({
      preloadPath: '/p', platform: 'darwin', screenFacade: screen, windowTrace: on,
      createWindow: options => new FakeBrowserWindow(options),
    })
    for (let i = 0; i < 5; i++) {
      traced.updateState({ kind: 'working', step: { label: 'secret title' } })
      traced.updateState({ kind: 'finished', outcome: 'done' })
    }
    const entries = on.entries()
    expect(entries).toHaveLength(3)
    expect(entries.every(entry => entry.role === 'overlay')).toBe(true)
    expect(JSON.stringify(entries)).not.toContain('secret title')
    expect(Object.keys(entries[0]!).sort()).toEqual(
      ['at', 'bounds', 'event', 'focusable', 'focused', 'level', 'role', 'stateKind', 'visible'],
    )
    expect(() => new ScreenWindowTrace({ enabled: true, capacity: 0 })).toThrow('capacity')
    expect(createScreenWindowTraceFromEnv({ [SCREEN_WINDOW_TRACE_ENV]: '1' }).enabled).toBe(true)
    expect(createScreenWindowTraceFromEnv({}).enabled).toBe(false)
    traced.dispose()
  })

  it('gives the focus back when leaving review, keeps the bar shown, and lets the person type in every state', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/p',
      platform: 'win32',
      screenFacade: screen,
      ipcMainFacade: createFakeIpcMain().facade,
      createWindow: (options) => { win = new FakeBrowserWindow(options); return win },
    })

    bar.setState({ kind: 'working' }, { barVisible: true })
    expect(win.focusable).toBe(true)

    // Entering review focuses the bar.
    bar.setState({ kind: 'review', approval: 'appr-focus' }, { barVisible: true })
    expect(win.focusable).toBe(true)
    expect(win.focused).toBe(true)

    // Leaving review returns the focus to the target application and keeps the bar shown.
    win.blur.mockClear()
    bar.setState({ kind: 'working' }, { barVisible: true })
    expect(win.blur).toHaveBeenCalledOnce()
    expect(bar.isVisible).toBe(true)
    expect(win.focused).toBe(false)

    // The person clicks into the text field while the agent works: the watchdog must not take the focus away.
    win.blur.mockClear()
    win.focus()
    for (const state of [
      { kind: 'working' }, { kind: 'paused', by: 'mouse', pinned: false, since: 1 }, { kind: 'teaching', marks: [] },
    ] as const) {
      bar.setState(state, { barVisible: true })
      bar.ensure({ visible: true, force: true })
      expect(win.focused).toBe(true)
      expect(win.focusable).toBe(true)
    }
    expect(win.blur).not.toHaveBeenCalled()

    bar.dispose()
  })

  it('lets an action of the agent through the bar for a moment without hiding it', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const bars: FakeBrowserWindow[] = []
    const onProtectWindows = vi.fn()
    const shell = new DesktopScreenShell({
      barPreloadPath: '/tmp/bar.cjs',
      overlayPreloadPath: '/tmp/overlay.cjs',
      firstUseCompleted: true,
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => true },
      screenFacade: new FakeScreenFacade([DISPLAY_PRIMARY]),
      ipcMainFacade: createFakeIpcMain().facade,
      createBarWindow: (options) => { const win = new FakeBrowserWindow(options); bars.push(win); return win },
      createOverlayWindow: options => new FakeBrowserWindow(options),
      sendToHost: vi.fn(),
      onProtectWindows,
    })
    onTestFinished(() => { shell.dispose() })
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' } })
    const ignored = bars.at(-1)!.setIgnoreMouseEvents
    shell.handleHostMessage({ type: 'screen.protect-windows', stepAside: 'none' })
    expect(ignored).not.toHaveBeenCalled()
    shell.handleHostMessage({ type: 'screen.protect-windows', stepAside: 'bar' })
    expect(ignored).toHaveBeenLastCalledWith(true)
    expect(shell.inspect().bar.visible).toBe(true)
    vi.advanceTimersByTime(2_000)
    expect(ignored).toHaveBeenLastCalledWith(false)
    // Once the action was sent, Stop on the bar works again without waiting for the time limit.
    shell.handleHostMessage({ type: 'screen.protect-windows', stepAside: 'bar' })
    shell.handleHostMessage({ type: 'screen.protect-windows', stepAside: 'done' })
    expect(ignored).toHaveBeenLastCalledWith(true)
    vi.advanceTimersByTime(120)
    expect(ignored).toHaveBeenLastCalledWith(false)
    const calls = ignored.mock.calls.length
    shell.handleHostMessage({ type: 'screen.protect-windows', stepAside: 'done' })
    vi.advanceTimersByTime(2_000)
    expect(ignored).toHaveBeenCalledTimes(calls)
    expect(onProtectWindows.mock.calls).toEqual([['none'], ['bar'], ['bar']])
  })

  it('leaves the bar where the person drags it while the watchdog runs, also when the release got lost', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    let now = 10_000
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/p',
      platform: 'win32',
      screenFacade: screen,
      ipcMainFacade: createFakeIpcMain().facade,
      now: () => now,
      createWindow: (options) => { win = new FakeBrowserWindow(options); return win },
    })
    bar.setState({ kind: 'working' }, { barVisible: true })
    bar.ensure({ visible: true, force: true })
    const docked = win.setBounds.mock.lastCall?.[0] as object
    const dragged = bar.dragAlongTopRail(150, 20)
    win.setBounds.mockClear()
    bar.ensure({ visible: true, force: true })
    expect(win.setBounds).not.toHaveBeenCalled()
    now += 60_000
    bar.ensure({ visible: true, force: true })
    expect(win.setBounds).toHaveBeenLastCalledWith(docked)
    expect(docked).not.toEqual(dragged)
    bar.dispose()
  })

  it('keeps the 390 px bar (406 px window) and up-to-480 px card inside displays at 100-200% scaling and negative coordinates', () => {
    expect(DEFAULT_SCREEN_BAR_PILL_WIDTH).toBe(406)
    expect(DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT).toBe(480)
    const layout = resolveScreenBarLayoutConfig({ topMargin: 8 })

    const displays: readonly ScreenDisplayInfo[] = [
      // 100% primary display
      { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      // 150% laptop display (1366x768 physical -> 911x512 DIP)
      { id: 2, scaleFactor: 1.5, bounds: { x: 0, y: 0, width: 911, height: 512 }, workArea: { x: 0, y: 0, width: 911, height: 472 } },
      // 200% compact display (1366x768 physical -> 683x384 DIP, shorter than the bar with a full sheet)
      { id: 3, scaleFactor: 2, bounds: { x: 0, y: 0, width: 683, height: 384 }, workArea: { x: 0, y: 24, width: 683, height: 340 } },
      // Secondary monitor on the left/top with negative X & Y coordinates and a left-edge taskbar at 175% scaling
      {
        id: 4, scaleFactor: 1.75,
        bounds: { x: -1600, y: -400, width: 1600, height: 900 }, workArea: { x: -1540, y: -400, width: 1540, height: 860 },
      },
    ]

    for (const display of displays) {
      for (const snap of ['left', 'center', 'right'] as const) {
        const rect = computeScreenBarBounds(display, snap, 480, layout)
        expect(rect.width).toBeLessThanOrEqual(406)
        expect(rect.x).toBeGreaterThanOrEqual(display.workArea.x)
        expect(rect.y).toBeGreaterThanOrEqual(display.workArea.y)
        expect(rect.x + rect.width).toBeLessThanOrEqual(display.workArea.x + display.workArea.width)
        expect(rect.y + rect.height).toBeLessThanOrEqual(display.workArea.y + display.workArea.height)
      }
    }

    // Dragging onto a negative-coordinate secondary display (including over its left taskbar) and a 200%-scaled short screen stays clamped.
    const primary = displays[2]!
    const secondaryNegative = displays[3]!
    const screen = new FakeScreenFacade([primary, secondaryNegative])
    const bar = new ScreenBarWindow({
      preloadPath: '/p',
      platform: 'win32',
      layout: { topMargin: 8 },
      screenFacade: screen,
      ipcMainFacade: createFakeIpcMain().facade,
      createWindow: options => new FakeBrowserWindow(options),
    })
    bar.show()
    bar.setState({ kind: 'review', approval: 'appr-1' }, { barVisible: true })
    bar.setSheetHeight(480)

    const shortBounds = bar.dragAlongTopRail(200, 30)
    expect(shortBounds.y + shortBounds.height).toBeLessThanOrEqual(primary.workArea.y + primary.workArea.height)

    // Dragging into negative X (including over the left taskbar at x = -1580) snaps onto the negative display's workArea.
    const negDrag = bar.dragAlongTopRail(-1580, 20)
    expect(bar.currentDisplayId).toBe(4)
    expect(negDrag.x).toBeGreaterThanOrEqual(secondaryNegative.workArea.x)
    expect(negDrag.y).toBe(secondaryNegative.workArea.y + 8)
    expect(bar.finishTopRailDrag(-1580, 20)).toBe('left')
    expect(bar.bounds.x).toBe(secondaryNegative.workArea.x + 16)
    expect(bar.bounds.x + bar.bounds.width).toBeLessThanOrEqual(secondaryNegative.workArea.x + secondaryNegative.workArea.width)

    bar.dispose()
  })
})

describe('DesktopScreenShell single-rule reconciliation (B3 table x win32 & darwin)', () => {
  interface ReconcileRow {
    readonly name: string
    readonly expectedBar: boolean
    readonly expectedExpanded?: boolean
    readonly expectedBorder: boolean
    readonly expectedWatchdog: boolean
    readonly run: (ctx: {
      readonly shell: DesktopScreenShell
      readonly screen: FakeScreenFacade
      readonly ipc: ReturnType<typeof createFakeIpcMain>
      readonly barWindows: FakeBrowserWindow[]
      readonly overlayWindows: FakeBrowserWindow[]
      readonly tickWatchdog: () => void
    }) => void
  }

  const B3_ROWS: readonly ReconcileRow[] = [
    {
      name: 'run start (bar send or composer turn/start)',
      expectedBar: true,
      expectedExpanded: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working', step: { label: 'Reading' } } })
      },
    },
    {
      name: 'approval begins (always full even if Host sends barVisible:false or orbMode:true)',
      expectedBar: true,
      expectedExpanded: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' }, orbMode: true })
        shell.handleHostMessage({
          type: 'screen.state',
          sessionId: 's1',
          state: { kind: 'review', approval: 'appr-1' },
          barVisible: false,
          orbMode: true,
        })
      },
    },
    {
      name: 'answered in bar or Orsus window (back to working)',
      expectedBar: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell, barWindows }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'review', approval: 'appr-1' } })
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working', step: { label: 'Continuing' } } })
        expect(barWindows.at(-1)?.blur).toHaveBeenCalled()
        expect(barWindows.at(-1)?.focused).toBe(false)
      },
    },
    {
      name: 'main window focus / minimise / tray-close / restore after silent OS hide & minimise',
      expectedBar: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell, barWindows, overlayWindows }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' } })
        // Flip real window visibility/minimized state silently behind the shell's back.
        barWindows.at(-1)!.visible = false
        barWindows.at(-1)!.minimized = true
        overlayWindows[0]!.visible = false
        overlayWindows[0]!.minimized = true
        expect(shell.inspect().bar.visible).toBe(false)
        expect(shell.inspect().overlays[0]?.visible).toBe(false)
        shell.primaryWindowHidden()
        expect(shell.inspect().bar.visible).toBe(true)
        expect(shell.inspect().overlays[0]?.visible).toBe(true)
        barWindows.at(-1)!.visible = false
        overlayWindows[0]!.visible = false
        shell.primaryWindowShown()
      },
    },
    {
      name: 'display change and sleep/wake (powerResumed) with removed active display fallback',
      expectedBar: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell, screen, barWindows, overlayWindows }) => {
        screen.displays = [DISPLAY_PRIMARY, DISPLAY_SECONDARY]
        screen.emit('display-added', {}, DISPLAY_SECONDARY)
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', displayId: 2, state: { kind: 'working' } })
        // Disconnect display 2 -> falls back cleanly to primary display 1.
        screen.displays = [DISPLAY_PRIMARY]
        screen.emit('display-removed', {}, DISPLAY_SECONDARY)
        expect(shell.inspect().bar.displayId).toBe(1)
        // Simulate sleep hiding both surfaces without telling the shell, then wake.
        barWindows.at(-1)!.visible = false
        overlayWindows[0]!.visible = false
        shell.powerResumed()
      },
    },
    {
      name: 'Host exit or restart (hostLost -> finished(failed), bar yes / border no)',
      expectedBar: true,
      expectedExpanded: true,
      expectedBorder: false,
      expectedWatchdog: true,
      run: ({ shell }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' }, orbMode: true })
        shell.hostLost()
        expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'failed' })
      },
    },
    {
      name: 'bar renderer crash (recreates bar window and re-pushes current state)',
      expectedBar: true,
      expectedExpanded: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell, barWindows }) => {
        shell.handleHostMessage({
          type: 'screen.state',
          sessionId: 's1',
          agentName: 'Atlas',
          state: { kind: 'working', step: { label: 'Clicking Save' } },
        })
        const firstBar = barWindows.at(-1)!
        firstBar.crashed = true
        firstBar.emitWebContents('render-process-gone', { reason: 'crashed' })
        expect(barWindows.length).toBe(2)
        const recreated = barWindows.at(-1)!
        expect(recreated).not.toBe(firstBar)
        expect(recreated.webContents.send).toHaveBeenCalledWith(
          SCREEN_BAR_IPC.stateChanged,
          expect.objectContaining({
            sessionId: 's1',
            agentName: 'Atlas',
            visible: true,
            state: { kind: 'working', step: { label: 'Clicking Save' } },
          }),
        )
      },
    },
    {
      name: 'run done/failed (bar with result / no border)',
      expectedBar: true,
      expectedExpanded: true,
      expectedBorder: false,
      expectedWatchdog: true,
      run: ({ shell, barWindows, tickWatchdog }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' } })
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'finished', outcome: 'done', summary: 'Sent' } })
        // Another program hides the finished answer: only the person may close it.
        barWindows.at(-1)!.visible = false
        tickWatchdog()
      },
    },
    {
      name: 'take over (paused) and give back',
      expectedBar: true,
      expectedBorder: true,
      expectedWatchdog: true,
      run: ({ shell }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' } })
        shell.handleHostMessage({
          type: 'screen.state',
          sessionId: 's1',
          state: { kind: 'paused', by: 'mouse', pinned: false, since: 100 },
        })
      },
    },
    {
      name: 'no session (idle destroys watchdog and hides bar & border)',
      expectedBar: false,
      expectedBorder: false,
      expectedWatchdog: false,
      run: ({ shell }) => {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working' } })
        expect(shell.inspect().watchdogActive).toBe(true)
        shell.handleHostMessage({ type: 'screen.state', state: { kind: 'idle' } })
      },
    },
  ]

  describe.each(['win32', 'darwin'] as const)('platform=%s', (platform) => {
    it.each(B3_ROWS)('$name', (row) => {
      const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
      const ipc = createFakeIpcMain()
      const barWindows: FakeBrowserWindow[] = []
      const overlayWindows: FakeBrowserWindow[] = []
      let watchdogTick: (() => void) | undefined
      const shell = new DesktopScreenShell({
        barPreloadPath: '/tmp/bar.cjs',
        overlayPreloadPath: '/tmp/overlay.cjs',
        platform,
        firstUseCompleted: true,
        shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => true },
        screenFacade: screen,
        ipcMainFacade: ipc.facade,
        watchdogTimers: {
          setInterval: (cb) => { watchdogTick = cb; return 'wd' },
          clearInterval: () => { watchdogTick = undefined },
        },
        createBarWindow: (options) => { const win = new FakeBrowserWindow(options); barWindows.push(win); return win },
        createOverlayWindow: (options) => { const win = new FakeBrowserWindow(options); overlayWindows.push(win); return win },
        sendToHost: vi.fn(),
      })

      row.run({
        shell,
        screen,
        ipc,
        barWindows,
        overlayWindows,
        tickWatchdog: () => { watchdogTick?.() },
      })

      const snap = shell.inspect()
      expect(snap.bar.visible).toBe(row.expectedBar)
      if (row.expectedExpanded !== undefined) {
        expect(shell.status().barExpanded).toBe(row.expectedExpanded)
      }
      expect(snap.overlays.some(item => item.visible)).toBe(row.expectedBorder)
      expect(snap.watchdogActive).toBe(row.expectedWatchdog)
      expect(watchdogTick !== undefined).toBe(row.expectedWatchdog)
      shell.dispose()
      expect(watchdogTick).toBeUndefined()
    })

    it('repairs silent window hide, minimize, destroy, crash, Alt+F4 close, hide commands, barVisible:false, and unknown displayId', () => {
      const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
      const ipc = createFakeIpcMain()
      const barWindows: FakeBrowserWindow[] = []
      const overlayWindows: FakeBrowserWindow[] = []
      let watchdogTick: (() => void) | undefined
      const shell = new DesktopScreenShell({
        barPreloadPath: '/tmp/bar.cjs',
        overlayPreloadPath: '/tmp/overlay.cjs',
        platform,
        firstUseCompleted: true,
        shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => true },
        screenFacade: screen,
        ipcMainFacade: ipc.facade,
        watchdogTimers: {
          setInterval: (cb) => { watchdogTick = cb; return 'wd' },
          clearInterval: () => { watchdogTick = undefined },
        },
        createBarWindow: (options) => { const win = new FakeBrowserWindow(options); barWindows.push(win); return win },
        createOverlayWindow: (options) => { const win = new FakeBrowserWindow(options); overlayWindows.push(win); return win },
        sendToHost: vi.fn(),
      })

      // 1. Unknown active displayId falls back to primary display overlay; non-minimizable/non-maximizable bar options.
      expect(barWindows[0]!.options).toMatchObject({ minimizable: false, maximizable: false, fullscreenable: false })
      shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', displayId: 999, state: { kind: 'working' } })
      expect(shell.inspect().bar.visible).toBe(true)
      expect(shell.inspect().overlays).toEqual([{ displayId: 1, visible: true, bounds: DISPLAY_PRIMARY.bounds }])

      // 2. Alt+F4 / WM close while running is prevented and does not end the run.
      const preventClose = vi.fn()
      barWindows.at(-1)!.emitWindow('close', { preventDefault: preventClose })
      expect(preventClose).toHaveBeenCalledOnce()
      expect(shell.inspect().state).toEqual({ kind: 'working' })
      expect(shell.inspect().bar.visible).toBe(true)

      // 3. Silent flips (without emitting any window event) are caught and repaired by one watchdog tick.
      for (const anomaly of ['hide', 'minimize', 'destroy', 'crash'] as const) {
        const bar = barWindows.at(-1)!
        const overlay = overlayWindows.at(-1)!
        if (anomaly === 'hide') {
          bar.visible = false
          overlay.visible = false
        } else if (anomaly === 'minimize') {
          bar.minimized = true
          overlay.minimized = true
        } else if (anomaly === 'destroy') {
          bar.destroyed = true
          bar.visible = false
          overlay.destroyed = true
          overlay.visible = false
        } else {
          bar.crashed = true
          overlay.crashed = true
        }
        expect(shell.inspect().bar.visible).toBe(false)
        expect(shell.inspect().overlays[0]?.visible).toBe(false)
        watchdogTick?.()
        expect(shell.inspect().bar.visible).toBe(true)
        expect(shell.inspect().overlays[0]?.visible).toBe(true)
        // Overlay moveTop precedes bar moveTop so the bar stacks above the full-display overlay.
        expect(overlayWindows.at(-1)!.moveTop.mock.invocationCallOrder.at(-1)!)
          .toBeLessThan(barWindows.at(-1)!.moveTop.mock.invocationCallOrder.at(-1)!)
      }

      // 4. 'hide' command while working collapses to orb without hiding bar or border; while review stays expanded.
      const currentBar = barWindows.at(-1)!
      const ownedEvent = { sender: currentBar.webContents, senderFrame: currentBar.webContents.mainFrame }
      ipc.invoke(SCREEN_BAR_IPC.command, ownedEvent, { action: 'hide' })
      expect(shell.inspect().bar.visible).toBe(true)
      expect(shell.status().barExpanded).toBe(false)
      expect(shell.inspect().overlays[0]?.visible).toBe(true)

      shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'review', approval: 'a1' } })
      expect(shell.status().barExpanded).toBe(true)
      ipc.invoke(SCREEN_BAR_IPC.command, ownedEvent, { action: 'hide' })
      expect(shell.inspect().bar.visible).toBe(true)
      expect(shell.status().barExpanded).toBe(true)
      expect(shell.inspect().overlays[0]?.visible).toBe(true)

      // 5. screen.state with barVisible:false while running collapses working/paused/teaching to orb and keeps review expanded.
      for (const state of [
        { kind: 'working' as const },
        { kind: 'paused' as const, by: 'manual' as const, pinned: true, since: 1 },
        { kind: 'teaching' as const, marks: [] },
      ]) {
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state, orbMode: false })
        expect(shell.status().barExpanded).toBe(true)
        shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state, barVisible: false })
        expect(shell.inspect().bar.visible).toBe(true)
        expect(shell.status().barExpanded).toBe(false)
        expect(shell.inspect().overlays[0]?.visible).toBe(true)
      }

      shell.handleHostMessage({ type: 'screen.state', state: { kind: 'idle' } })
      expect(shell.inspect().watchdogActive).toBe(false)
      shell.dispose()
    })
  })
})

describe('ScreenBarWindow reply lifecycle and answerAction safety', () => {
  it('delivers pushReply to the renderer and snapshot for the bound Session, keeps it on finished, and clears it on idle, ready, empty text, or Session switch', () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    let win!: FakeBrowserWindow
    const shell = new DesktopScreenShell({
      barPreloadPath: '/tmp/bar.cjs',
      overlayPreloadPath: '/tmp/overlay.cjs',
      platform: 'darwin',
      firstUseCompleted: true,
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => true },
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      createBarWindow: (options) => { win = new FakeBrowserWindow(options); return win },
      createOverlayWindow: options => new FakeBrowserWindow(options),
      sendToHost: vi.fn(),
    })
    onTestFinished(() => { shell.dispose() })

    const ownedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const snapshot = () => ipc.invoke(SCREEN_BAR_IPC.stateGet, ownedEvent) as { readonly reply?: unknown }
    const replySends = () => win.webContents.send.mock.calls.filter(call => call[0] === 'orsus-screen-bar:reply')

    shell.handleHostMessage({ type: 'screen.state', sessionId: 'sess-1', state: { kind: 'working' } })
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Writing summary…', streaming: true },
    })
    expect(replySends().at(-1)).toEqual(['orsus-screen-bar:reply', { text: 'Writing summary…', streaming: true }])
    expect(snapshot().reply).toEqual({ text: 'Writing summary…', streaming: true })

    // Another Session's reply is ignored completely.
    const countBeforeForeign = replySends().length
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-other',
      reply: { text: 'Wrong session', streaming: false },
    })
    expect(replySends()).toHaveLength(countBeforeForeign)
    expect(snapshot().reply).toEqual({ text: 'Writing summary…', streaming: true })

    // Settling and finishing preserves the reply in the snapshot so the person can read it.
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Final summary.', streaming: false },
    })
    shell.handleHostMessage({
      type: 'screen.state',
      sessionId: 'sess-1',
      state: { kind: 'finished', outcome: 'done' },
    })
    expect(snapshot().reply).toEqual({ text: 'Final summary.', streaming: false })

    // Empty reply text clears the stored answer and notifies the renderer with undefined.
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: '', streaming: false },
    })
    expect(snapshot().reply).toBeUndefined()
    expect(replySends().at(-1)).toEqual(['orsus-screen-bar:reply', undefined])

    // Entering ready clears any retained reply.
    shell.handleHostMessage({ type: 'screen.state', sessionId: 'sess-1', state: { kind: 'working' } })
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Cleared on ready', streaming: false },
    })
    expect(snapshot().reply).toEqual({ text: 'Cleared on ready', streaming: false })
    shell.handleHostMessage({ type: 'screen.state', sessionId: 'sess-1', state: { kind: 'ready' } })
    expect(snapshot().reply).toBeUndefined()

    // Switching to another Session clears the previous Session's reply.
    shell.handleHostMessage({ type: 'screen.state', sessionId: 'sess-1', state: { kind: 'working' } })
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Cleared on session switch', streaming: false },
    })
    shell.handleHostMessage({ type: 'screen.state', sessionId: 'sess-2', state: { kind: 'working' } })
    expect(snapshot().reply).toBeUndefined()

    // Entering idle clears the reply.
    shell.handleHostMessage({
      type: 'screen.reply',
      sessionId: 'sess-2',
      reply: { text: 'Cleared on idle', streaming: false },
    })
    expect(snapshot().reply).toEqual({ text: 'Cleared on idle', streaming: false })
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'idle' } })
    expect(snapshot().reply).toBeUndefined()
  })

  it('copies text, opens only http/https/mailto links, and rejects file:, javascript:, and foreign senders on answerAction', async () => {
    const screen = new FakeScreenFacade([DISPLAY_PRIMARY])
    const ipc = createFakeIpcMain()
    const copied: string[] = []
    const opened: string[] = []
    let win!: FakeBrowserWindow
    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      copyText: async (text) => { copied.push(text) },
      openLink: async (url) => { opened.push(url) },
      createWindow: (options) => { win = new FakeBrowserWindow(options); return win },
    })
    onTestFinished(() => { bar.dispose() })

    const ownedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const foreignSender = { sender: {}, senderFrame: win.webContents.mainFrame }
    const foreignFrame = { sender: win.webContents, senderFrame: { url: 'https://evil.example/' } }

    await ipc.invoke('orsus-screen-bar:answer-action', ownedEvent, { action: 'copy', text: 'Answer text' })
    expect(copied).toEqual(['Answer text'])

    await ipc.invoke('orsus-screen-bar:answer-action', ownedEvent, { action: 'open', url: 'http://example.com/a' })
    await ipc.invoke('orsus-screen-bar:answer-action', ownedEvent, { action: 'open', url: 'https://example.com/b' })
    await ipc.invoke('orsus-screen-bar:answer-action', ownedEvent, { action: 'open', url: 'mailto:yuki@example.com' })
    expect(opened).toEqual([
      'http://example.com/a',
      'https://example.com/b',
      'mailto:yuki@example.com',
    ])

    for (const forbiddenUrl of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'not a valid url',
    ]) {
      await expect(
        ipc.invoke('orsus-screen-bar:answer-action', ownedEvent, { action: 'open', url: forbiddenUrl }),
      ).rejects.toThrow(/invalid answer action/)
    }

    await expect(
      ipc.invoke('orsus-screen-bar:answer-action', foreignSender, { action: 'copy', text: 'stolen' }),
    ).rejects.toThrow(/unowned/)
    await expect(
      ipc.invoke('orsus-screen-bar:answer-action', foreignFrame, { action: 'open', url: 'https://example.com/' }),
    ).rejects.toThrow(/unowned/)

    expect(copied).toEqual(['Answer text'])
    expect(opened).toHaveLength(3)
  })
})
