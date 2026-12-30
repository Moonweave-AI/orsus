/**
 * Desktop shell tests for CU-14 (live permissions IPC, polling lifecycle, first-use & "Show again")
 * and CU-15 (MessagePort zero-copy PCM transfer -> binary OAF1 packets, voice event forwarding,
 * and prebuilt screen bar document serving).
 */

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindowConstructorOptions, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  decodeScreenAudioFrame,
  type DesktopToHostScreenMessage,
  type ScreenPermissionsReport,
} from '../src/host-protocol.ts'
import type { GlobalShortcutBackend } from '../src/global-shortcuts.ts'
import {
  SCREEN_BAR_EXTENDED_IPC,
  createIsolatedScreenBarApi,
  createScreenBarPreloadApi,
  type ScreenBarIpcRenderer,
  type ScreenBarVoiceEvent,
} from '../src/screen-bar-preload.ts'
import {
  ScreenBarWindow,
  serveScreenBarDocument,
  type ScreenBarAudioPortLike,
  type ScreenBarBrowserWindowLike,
  type ScreenBarIpcMainFacade,
  type ScreenDisplayFacade,
  type ScreenDisplayInfo,
} from '../src/screen-bar-window.ts'
import { SCREEN_BAR_IPC, SCREEN_BAR_URL } from '../src/screen-ipc.ts'
import type { ScreenOverlayBrowserWindowLike } from '../src/screen-overlay-window.ts'
import { DesktopScreenShell } from '../src/screen-shell.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  contextBridge: { exposeInMainWorld: vi.fn() },
  globalShortcut: {},
  ipcMain: {},
  ipcRenderer: {},
  screen: {},
  shell: {},
  systemPreferences: {},
}))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

const DISPLAY: ScreenDisplayInfo = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 24, width: 1920, height: 1056 },
  scaleFactor: 2,
}

class FakeScreen extends EventEmitter implements ScreenDisplayFacade {
  getPrimaryDisplay(): ScreenDisplayInfo { return DISPLAY }
  getAllDisplays(): readonly ScreenDisplayInfo[] { return [DISPLAY] }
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
    emit(channel: string, event: { sender: unknown; senderFrame: { url: string } | null; ports?: unknown[] }, ...args: unknown[]) {
      for (const listener of listeners.get(channel) ?? []) {
        listener(event as IpcMainEvent, ...args)
      }
    },
  }
}

class FakeWindow implements ScreenBarBrowserWindowLike, ScreenOverlayBrowserWindowLike {
  destroyed = false
  visible = false
  readonly sentMessages: { channel: string; args: unknown[] }[] = []
  readonly webContents = {
    mainFrame: { url: SCREEN_BAR_URL },
    send: vi.fn((channel: string, ...args: unknown[]) => {
      this.sentMessages.push({ channel, args })
    }),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn(),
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
  readonly loadURL = vi.fn(async () => {})

  constructor(readonly options: BrowserWindowConstructorOptions) {}
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
}

describe('ScreenBarWindow CU-14 permissions, first-use & CU-15 MessagePort OAF1 audio', () => {
  it('forwards PCM and the final marker across context isolation without advertising a transferable port', () => {
    const send = vi.fn()
    const postMessage = vi.fn()
    const api = createIsolatedScreenBarApi({ send, postMessage, invoke: vi.fn(), on: vi.fn(), off: vi.fn() })
    expect(api.audio.frames).not.toHaveProperty('attachPort')
    const frame = { streamId: 7, sequence: 0, sampleRate: 16000, channels: 1 } as const
    const end = { ...frame, sequence: 1, endOfStream: true }
    const samples = new Int16Array([0, 123, -456, 0])
    api.audio.frames.send(samples.subarray(1, 3), frame)
    api.audio.frames.send(new Int16Array(0), end)
    expect(send.mock.calls).toEqual([
      [SCREEN_BAR_IPC.audioFrame, frame, new Uint8Array(samples.buffer, 2, 4)],
      [SCREEN_BAR_IPC.audioFrame, end, new Uint8Array(0)],
    ])
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('transfers AudioWorklet MessagePort frames into binary OAF1 packets and cleans up port on hide/dispose', () => {
    const screen = new FakeScreen()
    const ipc = createFakeIpcMain()
    const packets: Uint8Array[] = []
    let win!: FakeWindow

    const bar = new ScreenBarWindow({
      preloadPath: '/app/lib/screen-bar-preload.cjs',
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      onAudioFrame: (packet) => { packets.push(packet) },
      createWindow: (opts) => {
        win = new FakeWindow(opts)
        return win
      },
    })

    const ownedEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const portEmitter = new EventEmitter()
    const startSpy = vi.fn()
    const closeSpy = vi.fn()
    const mainPort: ScreenBarAudioPortLike = {
      on: (event, listener) => portEmitter.on(event, listener),
      start: startSpy,
      close: closeSpy,
    }

    // Transfer MessagePort through preload -> main IPC channel.
    const channelPair = new MessageChannel()
    const postMessage = vi.fn((channel: string, _msg: unknown, _transfer?: MessagePort[]) => {
      ipc.emit(channel, { ...ownedEvent, ports: [mainPort] })
    })
    const rendererIpc: ScreenBarIpcRenderer = {
      invoke: async (channel, ...args) => ipc.invoke(channel, ownedEvent, ...args),
      send: (channel, ...args) => { ipc.emit(channel, ownedEvent, ...args) },
      on: vi.fn(),
      off: vi.fn(),
      postMessage,
    }
    const api = createScreenBarPreloadApi(rendererIpc)
    bar.show()
    api.audio.frames.attachPort(channelPair.port2, { streamId: 3, sampleRate: 16000, channels: 1 })
    expect(postMessage).toHaveBeenCalledWith(
      SCREEN_BAR_EXTENDED_IPC.audioPort,
      { streamId: 3, sampleRate: 16000, channels: 1 },
      [channelPair.port2],
    )
    expect(startSpy).toHaveBeenCalledOnce()
    channelPair.port1.close()
    channelPair.port2.close()

    // Emit a 20 ms 16 kHz PCM frame (320 Int16 samples) over the transferred MessagePort.
    const pcm = new Int16Array(320)
    pcm[0] = 1200
    pcm[319] = -1200
    portEmitter.emit('message', {
      data: {
        metadata: { streamId: 3, sequence: 0, sampleRate: 16000, channels: 1 },
        pcm,
      },
    })

    expect(packets).toHaveLength(1)
    const decoded = decodeScreenAudioFrame(packets[0]!)
    expect(decoded.streamId).toBe(3)
    expect(decoded.sampleRate).toBe(16000)
    expect(decoded.pcm.length).toBe(320)
    expect(decoded.pcm[0]).toBe(1200)
    expect(decoded.pcm[319]).toBe(-1200)

    bar.hide()
    expect(closeSpy).toHaveBeenCalledOnce()
    ipc.emit(SCREEN_BAR_EXTENDED_IPC.audioPort, { ...ownedEvent, ports: [mainPort] })
    expect(closeSpy).toHaveBeenCalledTimes(2)
    expect(startSpy).toHaveBeenCalledOnce()

    bar.dispose()
    expect(ipc.handlers.size).toBe(0)
  })

  it('handles live permissions IPC, sheet-scoped polling, first-use completion, Show again, and voice event relay', async () => {
    vi.useFakeTimers()
    const screen = new FakeScreen()
    const ipc = createFakeIpcMain()
    const sentToHost: DesktopToHostScreenMessage[] = []
    const openedSettings: string[] = []
    const firstUseChanges: { completed: boolean; show: boolean }[] = []
    let barWin!: FakeWindow

    let granted = false
    const makeReport = (): ScreenPermissionsReport => ({
      platform: 'darwin',
      status: granted ? 'ready' : 'missing-permissions',
      permissions: [
        { kind: 'screen-recording', status: granted ? 'granted' : 'denied', required: true },
        { kind: 'accessibility', status: 'granted', required: true },
        { kind: 'input-monitoring', status: 'granted', required: false },
        { kind: 'microphone', status: 'granted', required: false },
      ],
    })

    const shortcutBackend: GlobalShortcutBackend = {
      register: vi.fn(() => true),
      unregister: vi.fn(),
      isRegistered: vi.fn(() => true),
    }

    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'darwin',
      shortcutBackend,
      screenFacade: screen,
      ipcMainFacade: ipc.facade,
      permissionsPollIntervalMs: 300,
      firstUseCompleted: false,
      onFirstUseChange: (next) => { firstUseChanges.push(next) },
      permissions: {
        systemPreferences: {
          getMediaAccessStatus: (media: string): 'granted' | 'denied' => (media === 'screen' ? (granted ? 'granted' : 'denied') : 'granted'),
          askForMediaAccess: async () => true,
          isTrustedAccessibilityClient: () => true,
        },
        probeInputMonitoring: async () => 'granted' as const,
        openExternal: async (url) => { openedSettings.push(url) },
      },
      createBarWindow: (opts) => {
        barWin = new FakeWindow(opts)
        return barWin
      },
      createOverlayWindow: opts => new FakeWindow(opts),
      sendToHost: (msg) => { sentToHost.push(msg) },
    })

    const ownedEvent = { sender: barWin.webContents, senderFrame: barWin.webContents.mainFrame }
    const rendererIpc: ScreenBarIpcRenderer = {
      invoke: async (channel, ...args) => ipc.invoke(channel, ownedEvent, ...args),
      send: (channel, ...args) => { ipc.emit(channel, ownedEvent, ...args) },
      on: vi.fn(),
      off: vi.fn(),
    }
    const api = createScreenBarPreloadApi(rendererIpc)

    // Preserve exact top-level preload API structure required by CU-2.
    expect(Object.keys(api)).toEqual(['screen', 'audio'])
    expect(Object.keys(api.screen)).toEqual(['state', 'command'])
    expect(Object.keys(api.audio)).toEqual(['frames'])

    // Initial permissions query reflects missing Screen Recording.
    expect(await api.screen.state.getPermissions()).toMatchObject({
      platform: 'darwin',
      status: 'missing-permissions',
    })

    // Opening Settings deep link routes to Privacy_ScreenCapture via openExternal.
    await api.screen.command.openPermissionSettings('screen-recording')
    expect(openedSettings).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'])

    // Enabling polling while sheet is visible detects live permission grant and pushes update to renderer.
    shell.openFromEntry()
    api.screen.state.setPermissionsSheetVisible(true)
    await vi.advanceTimersByTimeAsync(10)
    granted = true
    await vi.advanceTimersByTimeAsync(300)
    expect(barWin.sentMessages.some(
      m => m.channel === SCREEN_BAR_EXTENDED_IPC.permissionsChanged
        && (m.args[0] as ScreenPermissionsReport).status === 'ready',
    )).toBe(true)

    // Completing first-use stops polling and updates state; Settings "Show again" re-opens onboarding + reveals bar.
    await api.screen.command.completeFirstUse()
    expect(firstUseChanges.at(-1)).toEqual({ completed: true, show: false })
    expect(shell.showFirstUseAgain()).toEqual({ completed: true, show: true })
    expect(barWin.isVisible()).toBe(true)

    // Voice transcript events relay cleanly to the bar window.
    const voiceEvent: ScreenBarVoiceEvent = { kind: 'partial', text: 'Send deck to Yuki' }
    shell.pushVoiceEvent(voiceEvent)
    expect(barWin.sentMessages.at(-1)).toEqual({
      channel: SCREEN_BAR_EXTENDED_IPC.voiceEvent,
      args: [voiceEvent],
    })

    // Ensure makeReport reference matches expected shape.
    expect(makeReport().status).toBe('ready')

    shell.dispose()
    expect(ipc.handlers.size).toBe(0)
  })

  it('ends the starting sentence when no Host comes, and returns what was typed', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const ipc = createFakeIpcMain()
    let bar!: FakeWindow
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'win32',
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => false },
      screenFacade: new FakeScreen(),
      ipcMainFacade: ipc.facade,
      firstUseCompleted: true,
      createBarWindow: (opts) => { bar = new FakeWindow(opts); return bar },
      createOverlayWindow: opts => new FakeWindow(opts),
      sendToHost: () => false,
    })
    onTestFinished(() => { shell.dispose() })
    shell.start()
    shell.openFromEntry()
    bar.webContents.mainFrame.url = SCREEN_BAR_URL
    ipc.invoke(SCREEN_BAR_IPC.command, { sender: bar.webContents, senderFrame: bar.webContents.mainFrame },
      { action: 'send', text: 'Open calendar' })
    const notice = expect.objectContaining({ args: [{ kind: 'error', code: 'host-missing', message: 'host-missing', text: 'Open calendar' }] }) as object
    vi.advanceTimersByTime(59_000)
    expect(bar.sentMessages).not.toContainEqual(notice)
    vi.advanceTimersByTime(1000)
    expect(bar.sentMessages).toContainEqual(notice)
  })

  it('protects both Windows surfaces and keeps failed control commands actionable', () => {
    let reachable = false
    const sent: unknown[] = []
    const ipc = createFakeIpcMain()
    const callbacks = new Map<string, () => void>()
    let bar!: FakeWindow
    let overlay!: FakeWindow
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'win32',
      locale: 'zh-CN',
      shortcutBackend: {
        register: (accelerator, callback) => { callbacks.set(accelerator, callback); return true },
        unregister: (accelerator) => { callbacks.delete(accelerator) },
        isRegistered: accelerator => callbacks.has(accelerator),
      },
      screenFacade: new FakeScreen(),
      ipcMainFacade: ipc.facade,
      firstUseCompleted: true,
      createBarWindow: (opts) => { bar = new FakeWindow(opts); return bar },
      createOverlayWindow: (opts) => { overlay = new FakeWindow(opts); return overlay },
      sendToHost: (message) => {
        if (reachable) sent.push(message)
        return reachable
      },
    })
    shell.start()
    // The person may take pictures of the bar; only a capture of the agent hides it for its duration.
    expect(bar.setContentProtection).not.toHaveBeenCalled()
    expect(overlay.setContentProtection).toHaveBeenCalledWith(true)
    const owned = { sender: bar.webContents, senderFrame: bar.webContents.mainFrame }
    for (const url of ['file:///unrelated.html', 'orsus-app://screen-overlay/index.html', 'orsus-app://screen-bar/other.html']) {
      owned.senderFrame.url = url
      expect(() => ipc.invoke(SCREEN_BAR_IPC.stateGet, owned)).toThrow(/unowned/)
    }
    owned.senderFrame.url = SCREEN_BAR_URL
    expect(ipc.invoke(SCREEN_BAR_IPC.stateGet, owned)).toMatchObject({ locale: 'zh', visible: false })
    callbacks.get('Control+Alt+Space')?.()
    expect(shell.inspect()).toMatchObject({ bar: { visible: true }, state: { kind: 'ready' } })
    const unavailable = {
      channel: SCREEN_BAR_EXTENDED_IPC.voiceEvent,
      args: [{ kind: 'error', code: 'host-starting', message: 'host-starting' }],
    }
    expect(bar.sentMessages).toContainEqual(unavailable)
    // What was asked while the Host started reaches it once it is ready.
    reachable = true
    shell.hostReady()
    expect(sent).toContainEqual(expect.objectContaining({ type: 'screen.shortcut', id: 'toggle-bar' }))
    const delivered = sent.length
    shell.hostReady()
    expect(sent).toHaveLength(delivered)
    reachable = false
    const working = { type: 'screen.state', state: { kind: 'working' }, sessionId: 's1', barVisible: true } as const
    shell.handleHostMessage({ ...working, stopHint: true })
    const beforeLocale = bar.sentMessages.length
    shell.setLocale('en')
    shell.setLocale('en')
    expect(bar.sentMessages).toHaveLength(beforeLocale + 1)
    expect(bar.sentMessages.at(-1)).toMatchObject({
      channel: SCREEN_BAR_IPC.stateChanged, args: [{ locale: 'en', stopHint: true, sessionId: 's1', state: { kind: 'working' } }],
    })
    expect(bar.loadURL).toHaveBeenCalledOnce()
    expect(ipc.invoke(SCREEN_BAR_IPC.stateGet, owned)).toMatchObject({ stopHint: true })
    shell.handleHostMessage(working)
    expect(ipc.invoke(SCREEN_BAR_IPC.stateGet, owned)).not.toHaveProperty('stopHint')
    ipc.invoke(SCREEN_BAR_IPC.command, owned, { action: 'send', text: 'Open calendar' })
    // The instruction waits for the Host, so it is not handed back to the text field.
    expect(bar.sentMessages.at(-1)).toEqual(unavailable)
    // A running bar collapses to the orb only through the Host; without it the bar stays and reports the failure.
    shell.toggleBarFromTray()
    expect(shell.inspect()).toMatchObject({ bar: { visible: true }, state: { kind: 'working' } })
    expect(bar.sentMessages.at(-1)).toEqual(unavailable)
    shell.handleHostMessage({ type: 'screen.overlay', activity: { kind: 'click', displayId: 1, point: { x: 2, y: 3 } } })
    expect(overlay.isVisible()).toBe(true)
    // Stop works locally first even when the Host does not answer, reports stop-failed, and confirms on hostReady.
    ipc.invoke(SCREEN_BAR_IPC.command, owned, { action: 'stop' })
    expect(shell.inspect()).toMatchObject({
      escapeRegistered: false,
      stopRegistered: false,
      bar: { visible: true },
      state: { kind: 'finished', outcome: 'stopped' },
    })
    expect(overlay.isVisible()).toBe(false)
    expect(bar.sentMessages.at(-1)?.args[0]).toMatchObject({ kind: 'error', code: 'stop-failed', sessionId: 's1' })
    shell.handleHostMessage(working)
    shell.stopFromTray()
    expect(shell.inspect()).toMatchObject({
      escapeRegistered: false,
      stopRegistered: false,
      bar: { visible: true },
      state: { kind: 'finished', outcome: 'stopped' },
    })
    expect(bar.sentMessages.at(-1)?.args[0]).toMatchObject({ kind: 'error', code: 'stop-failed', sessionId: 's1' })
    reachable = true
    sent.length = 0
    shell.hostReady()
    expect(sent).toContainEqual(expect.objectContaining({ type: 'screen.command', command: { action: 'stop' } }))
    reachable = false
    shell.handleHostMessage({ type: 'screen.voice', event: { kind: 'error', code: 'prompt-failed', message: 'prompt-failed' } })
    expect(bar.sentMessages.at(-1)?.args[0]).toMatchObject({ kind: 'error', code: 'prompt-failed' })
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'finished', outcome: 'stopped' } })
    shell.toggleBarFromTray()
    shell.openFromEntry()
    expect(ipc.invoke(SCREEN_BAR_IPC.stateGet, owned)).not.toHaveProperty('sessionId')
    shell.dispose()
  })

  it('serves prebuilt bar assets with strict CSP when bundleDir is provided and falls back cleanly otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-bar-bundle-'))
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><script src="/bar.js"></script>')
      writeFileSync(join(dir, 'bar.js'), 'console.log("bar")')
      const htmlRes = serveScreenBarDocument(new Request(SCREEN_BAR_URL), { bundleDir: dir })
      expect(htmlRes.status).toBe(200)
      expect(await htmlRes.text()).toContain('/bar.js')
      expect(htmlRes.headers.get('content-security-policy')).toContain("worker-src 'self' blob:")

      const jsRes = serveScreenBarDocument(new Request('orsus-app://screen-bar/bar.js'), { bundleDir: dir })
      expect(jsRes.status).toBe(200)
      expect(jsRes.headers.get('content-type')).toContain('text/javascript')

      expect(serveScreenBarDocument(new Request('orsus-app://screen-bar/bar.js')).status).toBe(404)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
