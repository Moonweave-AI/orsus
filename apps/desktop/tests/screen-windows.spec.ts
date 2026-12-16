import { EventEmitter } from 'node:events'
import type { BrowserWindowConstructorOptions, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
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
  readonly loadedUrls: string[] = []
  windowOpenHandler: ((details: { readonly url: string }) => { readonly action: 'deny' }) | undefined
  willNavigateListener: ((event: { preventDefault(): void }, url: string) => void) | undefined
  readonly webContents = {
    mainFrame: { url: SCREEN_BAR_URL },
    send: vi.fn(),
    setWindowOpenHandler: vi.fn((handler: (details: { readonly url: string }) => { readonly action: 'deny' }) => {
      this.windowOpenHandler = handler
    }),
    on: vi.fn((_event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void) => {
      this.willNavigateListener = listener
    }),
    isDestroyed: () => this.destroyed,
  }
  readonly show = vi.fn(() => { this.visible = true })
  readonly showInactive = vi.fn(() => { this.visible = true })
  readonly hide = vi.fn(() => { this.visible = false })
  readonly focus = vi.fn()
  readonly destroy = vi.fn(() => { this.destroyed = true; this.visible = false })
  readonly setBounds = vi.fn()
  readonly setIgnoreMouseEvents = vi.fn()
  readonly setAlwaysOnTop = vi.fn()
  readonly setVisibleOnAllWorkspaces = vi.fn()
  readonly setContentProtection = vi.fn()
  readonly loadURL = vi.fn(async (url: string) => {
    this.loadedUrls.push(url)
    this.webContents.mainFrame.url = url
  })

  constructor(readonly options: BrowserWindowConstructorOptions) {}

  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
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
  it('pre-creates one hidden frameless transparent window with content protection and screen-saver level', () => {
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
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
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
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true })
    expect(win.setContentProtection).toHaveBeenCalledWith(true)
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

  it('uses showInactive and never steals focus while working or paused, focusing only for ready/teaching text input or review', () => {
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
    expect(win.focus).toHaveBeenCalledTimes(1)

    // Transitioning into ready text input or teaching text input focuses the bar.
    bar.setState({ kind: 'ready', inputMode: 'text' })
    expect(win.focus).toHaveBeenCalledTimes(2)
    bar.setState({ kind: 'teaching', marks: [], inputMode: 'voice' })
    expect(win.focus).toHaveBeenCalledTimes(2)
    expect(bar.requestInputFocus()).toBe(true)
    expect(win.focus).toHaveBeenCalledTimes(3)

    // Finished state never steals focus.
    bar.setState({ kind: 'finished', outcome: 'done' }, { focusInput: true })
    expect(bar.requestInputFocus()).toBe(false)
    expect(win.focus).toHaveBeenCalledTimes(3)

    bar.dispose()
  })

  it('caps sheet height at 360 px and remembers snap positions per display across display moves and removals', () => {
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

    // Default snap on display 1 is center: (1920 - 560) / 2 = 680, y = 24 + 16 = 40.
    expect(bar.bounds).toEqual({ x: 680, y: 40, width: 560, height: 56 })

    // Sheet height caps at 360 px -> 56 + 360 = 416.
    expect(bar.setSheetHeight(999)).toEqual({
      x: 680,
      y: 40,
      width: 560,
      height: DEFAULT_SCREEN_BAR_PILL_HEIGHT + DEFAULT_SCREEN_BAR_MAX_SHEET_HEIGHT,
    })
    expect(bar.setSheetHeight(120).height).toBe(176)

    // Snap left on display 1, snap right on display 2.
    expect(bar.setSnapPosition('left', 1)).toEqual({ x: 16, y: 40, width: 560, height: 176 })
    bar.setSnapPosition('right', 2)
    expect(bar.snapPositionForDisplay(1)).toBe('left')
    expect(bar.snapPositionForDisplay(2)).toBe('right')

    // Moving to display 2 applies display 2's remembered right snap: 1920 + 2560 - 560 - 16 = 3904.
    expect(bar.moveToDisplay(2)).toEqual({ x: 3904, y: 16, width: 560, height: 176 })
    expect(bar.currentDisplayId).toBe(2)

    // Removing display 2 returns cleanly to primary display 1 with its remembered left snap.
    screen.displays = [DISPLAY_PRIMARY]
    screen.emit('display-removed', {}, DISPLAY_SECONDARY)
    expect(bar.currentDisplayId).toBe(1)
    expect(bar.bounds).toEqual({ x: 16, y: 40, width: 560, height: 176 })
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 16, y: 40, width: 560, height: 176 })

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

    expect(await api.screen.state.get()).toMatchObject({ visible: false, state: { kind: 'idle' } })
    await api.screen.command.send('Open calendar')
    await api.screen.command.snapPosition('right')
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

    const pcm = new Int16Array([100, -250, 32767, -32768])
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
    expect(bar.bounds).toEqual({ x: 680, y: 32, width: 560, height: 56 })

    // Drag along the top rail on display 1 -> y stays locked at 32, x clamps inside display 1.
    expect(bar.dragAlongTopRail(150, 20)).toEqual({ x: 130, y: 32, width: 560, height: 56 })
    // Release on the left third -> snaps to left slot (x = 16, y = 32).
    expect(bar.finishTopRailDrag(150, 20)).toBe('left')
    expect(bar.bounds).toEqual({ x: 16, y: 32, width: 560, height: 56 })
    expect(commands.at(-1)?.command).toEqual({ action: 'snapPosition', position: 'left', displayId: 1 })

    // Drag across onto secondary display (workArea x = 1920..4480) right third -> snaps to right of display 2 at y = 0 + 8 = 8.
    expect(bar.finishTopRailDrag(4100, 20)).toBe('right')
    expect(bar.currentDisplayId).toBe(2)
    expect(bar.bounds).toEqual({ x: 3904, y: 8, width: 560, height: 56 })

    // Collapsing to orb mode shrinks window to 56x56 snapped to top-right so rest of top edge is click-through.
    bar.setState({ kind: 'working' })
    expect(bar.setOrbMode(true)).toEqual({ x: 4408, y: 8, width: 56, height: 56 })
    // Expanding restores full 560px width.
    expect(bar.setOrbMode(false)).toEqual({ x: 3904, y: 8, width: 560, height: 56 })

    bar.dispose()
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
        skipTaskbar: true,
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
      expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
      expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true })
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
    const lastSend = created[1]!.webContents.send.mock.lastCall
    expect(lastSend?.[0]).toBe(SCREEN_OVERLAY_IPC.update)
    const sentPayload = lastSend?.[1] as ScreenOverlayUpdatePayload
    expect(sentPayload).toMatchObject({
      displayId: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', label: 'Submit', point: { x: 400, y: 300 } },
    })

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
