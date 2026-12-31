import { EventEmitter } from 'node:events'
import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_HOST_PROTOCOL_VERSION,
  MAX_SCREEN_AUDIO_FRAME_BYTES,
  SCREEN_AUDIO_FRAME_HEADER_BYTES,
  SCREEN_AUDIO_FRAME_MAGIC,
  SCREEN_LIVE_TEXT_MAX_CHARS,
  ScreenAudioFrameDecoder,
  ScreenAudioFrameError,
  decodeScreenAudioFrame,
  encodeScreenAudioFrame,
  parseDesktopToHostScreenMessage,
  parseHostToDesktopScreenMessage,
  type DesktopToHostScreenMessage,
  type HostToDesktopScreenMessage,
} from '../src/host-protocol.ts'
import { resolveDesktopLocale } from '../src/locale.ts'
import type { GlobalShortcutBackend } from '../src/global-shortcuts.ts'
import type { ScreenBarBrowserWindowLike, ScreenBarIpcMainFacade, ScreenDisplayFacade, ScreenDisplayInfo } from '../src/screen-bar-window.ts'
import type { ScreenOverlayBrowserWindowLike } from '../src/screen-overlay-window.ts'
import { DesktopScreenShell } from '../src/screen-shell.ts'
import { DesktopTray } from '../src/tray.ts'

const native = await vi.hoisted(async () => {
  const { EventEmitter: EE } = await import('node:events')
  const trays: FakeTray[] = []
  class FakeTray extends EE {
    readonly setToolTip = vi.fn()
    readonly setContextMenu = vi.fn()
    readonly destroy = vi.fn()
    constructor(readonly image: unknown) { super(); trays.push(this) }
  }
  const menus: MenuItemConstructorOptions[][] = []
  return {
    trays,
    FakeTray,
    menus,
    createFromPath: vi.fn((path: string) => ({ path })),
    buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => { menus.push(template); return { template } }),
  }
})
vi.mock('electron', () => ({
  Tray: native.FakeTray,
  nativeImage: { createFromPath: native.createFromPath },
  Menu: { buildFromTemplate: native.buildFromTemplate },
  BrowserWindow: vi.fn(),
  globalShortcut: {},
  ipcMain: {},
  screen: {},
  shell: {},
  systemPreferences: {},
}))

afterEach(() => {
  native.trays.length = 0
  native.menus.length = 0
  vi.clearAllMocks()
})

function menuLabels(menu: MenuItemConstructorOptions[]): (string | undefined)[] {
  return menu.map(item => item.type === 'separator' ? 'separator' : item.label)
}

function createFakeScreenWindow(
  _options: BrowserWindowConstructorOptions,
): ScreenBarBrowserWindowLike & ScreenOverlayBrowserWindowLike {
  let destroyed = false
  let visible = false
  return {
    webContents: {
      mainFrame: { url: 'orsus-app://screen-bar/index.html' },
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
    },
    show: vi.fn(() => { visible = true }),
    showInactive: vi.fn(() => { visible = true }),
    hide: vi.fn(() => { visible = false }),
    focus: vi.fn(),
    destroy: vi.fn(() => { destroyed = true; visible = false }),
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    setBounds: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setContentProtection: vi.fn(),
    loadURL: vi.fn(async () => {}),
  }
}

describe('DesktopTray screen-session entries', () => {
  it('shows Show/Hide the bar and Stop ONLY while an active screen session exists', () => {
    let locale = resolveDesktopLocale('en')
    const toggleBar = vi.fn()
    const stop = vi.fn()
    const tray = new DesktopTray({
      iconPath: '/app/tray.ico',
      locale: () => locale,
      open: vi.fn(),
      quit: vi.fn(),
      screen: { toggleBar, stop },
    })

    // Idle: no screen-session controls in tray menu.
    expect(menuLabels(native.menus.at(-1)!)).toEqual(['Open Orsus', 'separator', 'Quit Orsus'])

    // Active session with hidden bar: displays "Show the bar" and "Stop".
    tray.setScreenSession({ active: true, barVisible: false })
    const activeHidden = native.menus.at(-1)!
    expect(menuLabels(activeHidden)).toEqual([
      'Open Orsus',
      'separator',
      'Show the bar',
      'Stop',
      'separator',
      'Quit Orsus',
    ])
    ;(activeHidden[2] as { click: () => void }).click()
    ;(activeHidden[3] as { click: () => void }).click()
    expect(toggleBar).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()

    // Active session with visible bar: switches to "Hide the bar".
    tray.setScreenSession({ active: true, barVisible: true })
    expect(menuLabels(native.menus.at(-1)!)).toEqual([
      'Open Orsus',
      'separator',
      'Hide the bar',
      'Stop',
      'separator',
      'Quit Orsus',
    ])

    // Localized Chinese labels.
    locale = resolveDesktopLocale('zh-CN')
    tray.relabel()
    expect(menuLabels(native.menus.at(-1)!)).toEqual([
      '打开 Orsus',
      'separator',
      '隐藏控制栏',
      '停止',
      'separator',
      '退出 Orsus',
    ])

    // Session ends -> back to idle menu without screen controls.
    tray.setScreenSession({ active: false, barVisible: false })
    expect(menuLabels(native.menus.at(-1)!)).toEqual(['打开 Orsus', 'separator', '退出 Orsus'])

    tray.dispose()
  })
})

describe('host-protocol screen messages and binary audio framing', () => {
  it('keeps DESKTOP_HOST_PROTOCOL_VERSION stable and validates all typed screen messages', () => {
    expect(DESKTOP_HOST_PROTOCOL_VERSION).toBe(4)

    const validToHost: readonly DesktopToHostScreenMessage[] = [
      { type: 'screen.shortcut', id: 'toggle-bar', accelerator: 'Control+Alt+Space', timestamp: 10 },
      { type: 'screen.shortcut', id: 'escape', accelerator: 'Escape', timestamp: 11 },
      { type: 'screen.command', command: { action: 'send', text: 'Click send' }, timestamp: 12 },
      { type: 'screen.command', command: { action: 'snapPosition', position: 'left', displayId: 1 }, timestamp: 13 },
      {
        type: 'screen.shortcut.status',
        requestId: 2,
        status: { accelerator: 'Control+Alt+Space', registered: false, conflict: true, reason: 'in use' },
      },
      { type: 'screen.shortcut.status', status: { accelerator: 'Control+Alt+Space', registered: false, conflict: false } },
      {
        type: 'screen.permissions.status',
        requestId: 3,
        report: {
          platform: 'win32',
          status: 'not-required',
          message: 'nothing to grant',
          permissions: [{ kind: 'screen-recording', status: 'not-required', required: false }],
        },
      },
    ]
    for (const message of validToHost) {
      expect(parseDesktopToHostScreenMessage(message)).toEqual(message)
    }

    const validFromHost: readonly HostToDesktopScreenMessage[] = [
      { type: 'screen.state', sessionId: 'sess-1', displayId: 1, state: { kind: 'working', step: { label: 'Reading' } }, barVisible: true },
      { type: 'screen.state', state: { kind: 'paused', by: 'mouse', pinned: true, since: 500 } },
      { type: 'screen.state', state: { kind: 'review', approval: 'appr-1' } },
      { type: 'screen.state', state: { kind: 'teaching', marks: [{ n: 1, x: 10, y: 20, width: 30, height: 40, label: 'Save' }] } },
      { type: 'screen.overlay', activity: { displayId: 1, kind: 'click', point: { x: 50, y: 60 }, bounds: { x: 40, y: 50, width: 20, height: 20 }, label: 'OK' } },
      { type: 'screen.permissions.query', requestId: 7, openSettings: 'screen-recording' },
      { type: 'screen.shortcut.configure', requestId: 8, accelerator: 'CommandOrControl+Alt+K' },
      { type: 'screen.shortcut.configure', accelerator: 'CommandOrControl+Alt+K', enabled: false },
    ]
    for (const message of validFromHost) {
      expect(parseHostToDesktopScreenMessage(message)).toEqual(message)
    }

    // Rejects malformed payloads cleanly.
    expect(parseDesktopToHostScreenMessage({ type: 'screen.shortcut', id: 'unknown', accelerator: 'A', timestamp: 1 })).toBeUndefined()
    expect(parseDesktopToHostScreenMessage({ type: 'screen.command', command: { action: 'approve', approvalId: '' }, timestamp: 1 })).toBeUndefined()
    expect(parseDesktopToHostScreenMessage({ type: 'screen.shortcut.status', status: { accelerator: 'A', registered: true, conflict: true } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ type: 'screen.state', state: { kind: 'paused', by: 'alien', pinned: false, since: 1 } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ type: 'screen.permissions.query', openSettings: 'camera' })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ type: 'screen.shortcut.configure', accelerator: 42 })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ type: 'screen.shortcut.configure', accelerator: 'A', enabled: 'no' })).toBeUndefined()
  })

  it('accepts bounded live progress on screen.state and rejects the whole message when it is malformed', () => {
    const base = { type: 'screen.state', sessionId: 's1', state: { kind: 'working' }, barVisible: true } as const
    const live = { task: 'Email Yuki', thought: 'Send is at the top right.', operation: { kind: 'click', target: 'Send' } } as const
    expect(parseHostToDesktopScreenMessage({ ...base, live })).toEqual({ ...base, live })
    expect(parseHostToDesktopScreenMessage({ ...base, live: { operation: { kind: 'look' } } }))
      .toEqual({ ...base, live: { operation: { kind: 'look' } } })
    expect(parseHostToDesktopScreenMessage({ ...base, live: { thought: 'x'.repeat(SCREEN_LIVE_TEXT_MAX_CHARS) } })).toBeDefined()
    expect(parseHostToDesktopScreenMessage({ ...base, live: { thought: 'x'.repeat(SCREEN_LIVE_TEXT_MAX_CHARS + 1) } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ ...base, live: { thought: '' } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ ...base, live: { operation: { kind: 'teleport' } } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ ...base, live: { operation: { kind: 'click', target: 7 } } })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ ...base, live: 'thinking' })).toBeUndefined()
  })

  it('delivers only review evidence bound to the current approval and normalizes teaching marks', () => {
    const review = {
      approvalId: 'a1', question: 'Send?', appName: 'Mail', targetLabel: 'Send', canDecide: true,
      whatGoesOut: { summary: 'Draft', recipients: ['Yuki'], fileName: 'deck.pdf', recipientFromUntrustedPage: true },
    }
    const wire = {
      type: 'screen.state', agentName: 'Agent', sessionId: 's1',
      state: { kind: 'review', approval: 'a1', review },
    }
    expect(parseHostToDesktopScreenMessage(wire)).toEqual(wire)
    for (const invalid of [
      { ...review, approvalId: 'previous' },
      { ...review, canDecide: 'yes' },
      { ...review, whatGoesOut: { summary: 'Draft', recipients: [123] } },
    ]) {
      expect(parseHostToDesktopScreenMessage({ ...wire, state: { ...wire.state, review: invalid } })).toBeUndefined()
    }
    const mark = { n: 1, x: 10, y: 20, label: 'Save' }
    const teaching = { kind: 'teaching', question: 'Where?', answer: 'Here', followUpPrompt: 'Next?' }
    expect(parseHostToDesktopScreenMessage({
      type: 'screen.state', state: { ...teaching, marks: [{ ...mark, w: 30, h: 40 }] },
    })).toEqual({ type: 'screen.state', state: { ...teaching, marks: [{ ...mark, width: 30, height: 40 }] } })
    for (const state of [
      { kind: 'working', step: { label: 'Clicking', stepIndex: 2 } },
      { kind: 'paused', by: 'manual', pinned: true, since: 1, resumeAfterMs: 900 },
      { kind: 'finished', outcome: 'done', unverifiedInputNotice: 'Unverified' },
    ]) {
      const message = { type: 'screen.state', state }
      expect(parseHostToDesktopScreenMessage(message)).toEqual(message)
    }
    const protect = { type: 'screen.protect-windows', stepAside: 'bar' }
    expect(parseHostToDesktopScreenMessage(protect)).toEqual(protect)
    expect(parseHostToDesktopScreenMessage({ type: 'screen.protect-windows' })).toBeUndefined()
    expect(parseHostToDesktopScreenMessage({ type: 'screen.protect-windows', stepAside: true })).toBeUndefined()
    const error = {
      type: 'screen.voice',
      event: { kind: 'error', code: 'busy', message: 'busy', detail: 'd', sessionId: 's' },
    }
    expect(parseHostToDesktopScreenMessage(error)).toEqual(error)
    const undelivered = { type: 'screen.voice', event: { ...error.event, code: 'prompt-failed', text: 'Open calendar' } }
    expect(parseHostToDesktopScreenMessage(undelivered)).toEqual(undelivered)
  })

  it('frames PCM audio as compact raw binary packets without JSON stringification and decodes split/coalesced streams', () => {
    const samplesA = new Int16Array([0, 1234, -5678, 32767, -32768])
    const samplesB = new Int16Array([42, -42])

    const packetA = encodeScreenAudioFrame({
      streamId: 9,
      sequence: 1,
      sampleRate: 16000,
      channels: 1,
      pcm: samplesA,
    })
    const packetB = encodeScreenAudioFrame({
      streamId: 9,
      sequence: 2,
      sampleRate: 48000,
      channels: 2,
      endOfStream: true,
      pcm: samplesB,
    })

    // Exact binary wire length: 24-byte header + raw PCM bytes (no base64/JSON overhead).
    expect(packetA.byteLength).toBe(SCREEN_AUDIO_FRAME_HEADER_BYTES + samplesA.byteLength)
    expect(Array.from(packetA.subarray(0, 4))).toEqual(Array.from(SCREEN_AUDIO_FRAME_MAGIC))

    const decodedA = decodeScreenAudioFrame(packetA)
    expect(decodedA).toMatchObject({
      streamId: 9,
      sequence: 1,
      sampleRate: 16000,
      channels: 1,
      endOfStream: false,
    })
    expect(Array.from(decodedA.pcm)).toEqual(Array.from(samplesA))

    // Incremental stream decoder handles arbitrary chunk boundaries + coalesced packets.
    const combined = new Uint8Array(packetA.byteLength + packetB.byteLength)
    combined.set(packetA, 0)
    combined.set(packetB, packetA.byteLength)

    const decoder = new ScreenAudioFrameDecoder()
    expect(decoder.push(combined.subarray(0, 10))).toEqual([])
    expect(decoder.bufferedBytes).toBe(10)
    expect(decoder.push(combined.subarray(10, packetA.byteLength + 5))).toHaveLength(1)
    expect(decoder.bufferedBytes).toBe(5)
    const rest = decoder.push(combined.subarray(packetA.byteLength + 5))
    expect(rest).toHaveLength(1)
    expect(rest[0]).toMatchObject({ streamId: 9, sequence: 2, sampleRate: 48000, channels: 2, endOfStream: true })
    expect(Array.from(rest[0]!.pcm)).toEqual([42, -42])
    expect(decoder.bufferedBytes).toBe(0)
  })

  it('rejects malformed, truncated, oversized, or odd-length binary audio frames with structured error codes', () => {
    const valid = encodeScreenAudioFrame({
      streamId: 1,
      sequence: 0,
      sampleRate: 24000,
      channels: 1,
      pcm: new Int16Array([1, 2]),
    })

    const badMagic = valid.slice()
    badMagic[0] = 0x00
    expect(() => decodeScreenAudioFrame(badMagic)).toThrow(ScreenAudioFrameError)
    try { decodeScreenAudioFrame(badMagic) } catch (error) {
      expect((error as ScreenAudioFrameError).code).toBe('invalid-magic')
    }

    const badVersion = valid.slice()
    badVersion[4] = 99
    try { decodeScreenAudioFrame(badVersion) } catch (error) {
      expect((error as ScreenAudioFrameError).code).toBe('unsupported-version')
    }

    const truncated = valid.subarray(0, valid.byteLength - 2)
    try { decodeScreenAudioFrame(truncated) } catch (error) {
      expect((error as ScreenAudioFrameError).code).toBe('truncated-frame')
    }

    const trailing = new Uint8Array(valid.byteLength + 2)
    trailing.set(valid, 0)
    try { decodeScreenAudioFrame(trailing) } catch (error) {
      expect((error as ScreenAudioFrameError).code).toBe('invalid-length')
    }

    expect(() => encodeScreenAudioFrame({
      streamId: 1,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      pcm: new Uint8Array(3),
    })).toThrow(ScreenAudioFrameError)

    expect(() => encodeScreenAudioFrame({
      streamId: 1,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      pcm: new Uint8Array(MAX_SCREEN_AUDIO_FRAME_BYTES + 2),
    })).toThrow(ScreenAudioFrameError)
  })
})

describe('DesktopScreenShell coordination', () => {
  it('coordinates shortcuts, bar, overlays, tray visibility, and permission queries cleanly', async () => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    class InlineScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
    }
    const screen = new InlineScreenFacade()

    const shortcutCallbacks = new Map<string, () => void>()
    const shortcutBackend: GlobalShortcutBackend = {
      register: (acc, cb) => { shortcutCallbacks.set(acc, cb); return true },
      unregister: (acc) => { shortcutCallbacks.delete(acc) },
      isRegistered: acc => shortcutCallbacks.has(acc),
    }

    const ipcMainFacade: ScreenBarIpcMainFacade = {
      handle: vi.fn(),
      removeHandler: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    }

    const sent: DesktopToHostScreenMessage[] = []
    const trayUpdates: { active: boolean; barVisible: boolean }[] = []
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'win32',
      shortcutBackend,
      screenFacade: screen,
      ipcMainFacade,
      createBarWindow: createFakeScreenWindow,
      createOverlayWindow: createFakeScreenWindow,
      now: () => 999,
      sendToHost: (message) => { sent.push(message) },
      onTraySessionChange: (next) => { trayUpdates.push(next) },
    })

    expect(shell.start()).toEqual({ accelerator: 'Control+Alt+Space', registered: true, conflict: false })
    expect(shell.inspect()).toMatchObject({
      escapeRegistered: false,
      bar: { created: true, visible: false, displayId: 1, snapPosition: 'center' },
      overlays: [{ displayId: 1, visible: false }],
      state: { kind: 'idle' },
    })

    // Host moves session into working -> Escape registered, tray active.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true, displayId: 1 })
    expect(shell.inspect().escapeRegistered).toBe(true)
    expect(trayUpdates.at(-1)).toEqual({ active: true, barVisible: true })

    // Host queries permissions -> receives structured screen.permissions.status with correlated requestId.
    shell.handleHostMessage({ type: 'screen.permissions.query', requestId: 12 })
    await vi.waitFor(() => {
      expect(sent.some(msg => msg.type === 'screen.permissions.status' && msg.requestId === 12)).toBe(true)
    })

    // Tray stop sends screen.command stop.
    shell.stopFromTray()
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'stop' }, timestamp: 999 })

    shell.dispose()
    expect(shell.inspect().bar.created).toBe(false)
    expect(shell.inspect().overlays).toEqual([])
    expect(shortcutCallbacks.size).toBe(0)
  })

  it.each([
    { firstUseCompleted: false, probeFails: false },
    { firstUseCompleted: true, probeFails: false },
    { firstUseCompleted: true, probeFails: true },
  ])('keeps the workspace until permissions are confirmed (completed=$firstUseCompleted, error=$probeFails)', async ({ firstUseCompleted, probeFails }) => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    class InlineScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
    }
    const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMainFacade: ScreenBarIpcMainFacade = {
      handle: (channel, listener) => { ipcHandlers.set(channel, listener as (event: unknown, ...args: unknown[]) => unknown) },
      removeHandler: (channel) => { ipcHandlers.delete(channel) },
      on: vi.fn(),
      off: vi.fn(),
    }
    let barWin!: ScreenBarBrowserWindowLike
    const makeWindow = (_options: BrowserWindowConstructorOptions): ScreenBarBrowserWindowLike & ScreenOverlayBrowserWindowLike => {
      let destroyed = false
      let visible = false
      const win: ScreenBarBrowserWindowLike & ScreenOverlayBrowserWindowLike = {
        webContents: {
          mainFrame: { url: 'orsus-app://screen-bar/index.html' },
          send: vi.fn(),
          setWindowOpenHandler: vi.fn(),
          on: vi.fn(),
        },
        show: vi.fn(() => { visible = true }),
        showInactive: vi.fn(() => { visible = true }),
        hide: vi.fn(() => { visible = false }),
        focus: vi.fn(),
        destroy: vi.fn(() => { destroyed = true; visible = false }),
        isDestroyed: () => destroyed,
        isVisible: () => visible,
        setBounds: vi.fn(),
        setIgnoreMouseEvents: vi.fn(),
        setAlwaysOnTop: vi.fn(),
        setVisibleOnAllWorkspaces: vi.fn(),
        setContentProtection: vi.fn(),
        loadURL: vi.fn(async () => {}),
      }
      return win
    }

    const onStepAsideMainWindow = vi.fn()
    const onRestoreMainWindow = vi.fn()
    const sendToHost = vi.fn()
    let granted = false
    const shell = new DesktopScreenShell({
      firstUseCompleted,
      permissions: {
        probeInputMonitoring: () => 'granted',
        systemPreferences: {
          getMediaAccessStatus: () => {
            if (probeFails && !granted) throw new Error('query failed')
            return granted ? 'granted' : 'denied'
          },
          askForMediaAccess: async () => false,
          isTrustedAccessibilityClient: () => true,
        },
      },
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'darwin',
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => false },
      screenFacade: new InlineScreenFacade(),
      ipcMainFacade,
      createBarWindow: (opts) => { barWin = makeWindow(opts); return barWin },
      createOverlayWindow: makeWindow,
      sendToHost,
      onStepAsideMainWindow,
      onRestoreMainWindow,
      isPrimaryWindowVisible: () => onStepAsideMainWindow.mock.calls.length === 0,
    })

    const focus = vi.spyOn(barWin, 'focus')
    const ownedEvent = { sender: barWin.webContents, senderFrame: barWin.webContents.mainFrame }
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'ready' }, barVisible: true })
    expect(onStepAsideMainWindow).not.toHaveBeenCalled()
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(focus).toHaveBeenCalledOnce()
    const probe = ipcHandlers.get('orsus-screen-bar:permissions-get')?.(ownedEvent)
    if (probeFails) await expect(probe).rejects.toThrow('query failed')
    else await probe
    expect(shell.isShowingSetup).toBe(true)
    expect(onStepAsideMainWindow).not.toHaveBeenCalled()
    // Dismissing the permission sheet hides the bar but keeps the session resumable; the Host is not told to close it.
    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'hide' })
    expect(shell.inspect().state.kind).toBe('ready')
    expect(shell.inspect().bar.visible).toBe(false)
    expect(sendToHost).not.toHaveBeenCalledWith(expect.objectContaining({ command: { action: 'hide' } }))
    // The explicit cancel ends it.
    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'stop' })
    expect(shell.inspect().state.kind).toBe('idle')
    expect(sendToHost).toHaveBeenCalledWith(expect.objectContaining({ command: { action: 'stop' } }))
    onRestoreMainWindow.mockClear()

    shell.openFromEntry({ source: 'sidebar' })
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'ready' }, barVisible: true })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().state).toEqual({ kind: 'ready' })
    expect(onStepAsideMainWindow).not.toHaveBeenCalled()
    granted = true
    await ipcHandlers.get('orsus-screen-bar:permissions-get')?.(ownedEvent)
    expect(onStepAsideMainWindow).not.toHaveBeenCalled()
    ipcHandlers.get('orsus-screen-bar:first-use')?.(ownedEvent, { action: 'complete' })
    expect(onStepAsideMainWindow).toHaveBeenCalledTimes(1)
    // A ready session waiting for the person draws no full-display overlay.
    expect(shell.inspect().overlays[0]?.visible).toBe(false)

    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'hide' })
    expect(shell.inspect().state).toEqual({ kind: 'idle' })
    expect(onRestoreMainWindow).toHaveBeenCalledTimes(1)

    // While working, hiding the bar keeps the session active in tray WITHOUT popping main window back up.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true })
    expect(onStepAsideMainWindow).toHaveBeenCalledTimes(2)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)
    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'hide' })
    expect(shell.inspect().state).toEqual({ kind: 'working' })
    expect(onRestoreMainWindow).toHaveBeenCalledTimes(1)

    // A global shortcut that closes a ready bar receives an idle acknowledgement from the Host.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'ready' }, barVisible: true })
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'idle' }, barVisible: false })
    expect(onRestoreMainWindow).toHaveBeenCalledTimes(2)
    expect(shell.inspect().bar.visible).toBe(false)

    shell.dispose()
  })

  it('applies local-first stop, keeps a finished bar while Orsus is shown, and keeps a running bar in front of every window', async () => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    class InlineScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
    }
    const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMainFacade: ScreenBarIpcMainFacade = {
      handle: (channel, listener) => { ipcHandlers.set(channel, listener as (event: unknown, ...args: unknown[]) => unknown) },
      removeHandler: (channel) => { ipcHandlers.delete(channel) },
      on: vi.fn(),
      off: vi.fn(),
    }
    let barWin!: ScreenBarBrowserWindowLike
    let primaryVisible = true
    const sent: DesktopToHostScreenMessage[] = []
    const onOpenConversation = vi.fn(() => { primaryVisible = true })
    const onStepAsideMainWindow = vi.fn(() => { primaryVisible = false })
    const onRestoreMainWindow = vi.fn(() => { primaryVisible = true })
    const onStatusChange = vi.fn()

    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'darwin',
      shortcutBackend: { register: () => true, unregister: () => {}, isRegistered: () => false },
      screenFacade: new InlineScreenFacade(),
      ipcMainFacade,
      createBarWindow: (opts) => { barWin = createFakeScreenWindow(opts); return barWin },
      createOverlayWindow: createFakeScreenWindow,
      now: () => 500,
      sendToHost: (msg) => { sent.push(msg) },
      onOpenConversation,
      firstUseCompleted: true,
      permissions: {
        probeInputMonitoring: () => 'granted',
        systemPreferences: {
          getMediaAccessStatus: () => 'granted' as const,
          askForMediaAccess: async () => false,
          isTrustedAccessibilityClient: () => true,
        },
      },
      onStepAsideMainWindow,
      onRestoreMainWindow,
      isPrimaryWindowVisible: () => primaryVisible,
      onStatusChange,
    })

    const ownedEvent = { sender: barWin.webContents, senderFrame: barWin.webContents.mainFrame }

    // 1. Open -> working -> renderer Stop immediately transitions to finished/stopped locally.
    shell.openFromEntry({ source: 'sidebar' })
    expect(primaryVisible).toBe(true)
    await ipcHandlers.get('orsus-screen-bar:permissions-get')?.(ownedEvent)
    expect(primaryVisible).toBe(false)
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'working', step: { label: 'Clicking' } }, barVisible: true })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)

    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'stop' })
    expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'stopped' })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'stop' }, timestamp: 500 })

    // 2. Clicking "Open conversation" focuses Orsus; the result stays until the person closes it.
    ipcHandlers.get('orsus-screen-bar:command')?.(ownedEvent, { action: 'openConversation', sessionId: 's1' })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'stopped' })
    expect(onOpenConversation).toHaveBeenCalledWith()
    expect(primaryVisible).toBe(true)
    shell.handleHostMessage({ type: 'screen.open-conversation', sessionId: 's1' })
    expect(onOpenConversation).toHaveBeenLastCalledWith('s1')
    expect(onOpenConversation).toHaveBeenCalledTimes(2)

    shell.handleHostMessage({ type: 'screen.state', sessionId: 's1', state: { kind: 'finished', outcome: 'stopped' }, barVisible: true })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'stopped' })

    // 3. Returning to Orsus via Dock/app activate while working keeps the bar and overlays, and later updates still show.
    shell.openFromEntry({ source: 'sidebar' })
    const live = { task: 'Email Yuki', thought: 'The Send button is at the top right.', operation: { kind: 'click', target: 'Send' } } as const
    shell.handleHostMessage({
      type: 'screen.state', sessionId: 's2', state: { kind: 'working', step: { label: 'Typing' } }, barVisible: true, live,
    })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)
    expect(onStatusChange).toHaveBeenLastCalledWith({
      active: true, running: true, phase: 'working', barExpanded: true, sessionId: 's2', live,
    })

    primaryVisible = true
    const sentBeforeReturn = sent.length
    shell.primaryWindowShown()
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)
    expect(sent).toHaveLength(sentBeforeReturn)

    shell.handleHostMessage({ type: 'screen.state', sessionId: 's2', state: { kind: 'working', step: { label: 'Still typing' } }, barVisible: true })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.status().live).toEqual(live)

    // While working, barVisible:false collapses to orb rather than hiding; closing Orsus recovers an OS-hidden bar.
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's2', state: { kind: 'working' }, barVisible: false })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.status().barExpanded).toBe(false)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)
    barWin.hide()
    expect(shell.inspect().bar.visible).toBe(false)
    primaryVisible = false
    shell.primaryWindowHidden()
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(true)

    primaryVisible = true
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's2', state: { kind: 'finished', outcome: 'done' }, barVisible: true })
    shell.primaryWindowShown()
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(shell.status()).toMatchObject({ running: false, phase: 'finished', sessionId: 's2' })
    expect(sent).toHaveLength(sentBeforeReturn)
    primaryVisible = false
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's2', state: { kind: 'working' }, barVisible: true })

    // 4. Tray stop keeps the stopped result on screen and brings the Orsus window back beside it.
    primaryVisible = false
    shell.stopFromTray()
    expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'stopped' })
    expect(shell.inspect().bar.visible).toBe(true)
    expect(onRestoreMainWindow).toHaveBeenCalled()
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'stop' }, timestamp: 500 })

    // 5. "Hide bar" on a finished result is the person closing it.
    shell.toggleBarFromTray()
    expect(shell.inspect().state).toEqual({ kind: 'idle' })
    expect(shell.inspect().bar.visible).toBe(false)
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'hide' }, timestamp: 500 })

    shell.dispose()
  })

  it('opens and collapses a hover-docked bar locally from the shortcut and tray, and reports the icon as not expanded', () => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    const AWAY = { x: 5, y: 800 }
    const ON_ICON = { x: 700, y: 60 }
    let pointer: { readonly x: number; readonly y: number } = AWAY
    class PointerScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
      getCursorScreenPoint(): { readonly x: number; readonly y: number } { return pointer }
    }
    const shortcutCallbacks = new Map<string, () => void>()
    const shortcutBackend: GlobalShortcutBackend = {
      register: (acc, cb) => { shortcutCallbacks.set(acc, cb); return true },
      unregister: (acc) => { shortcutCallbacks.delete(acc) },
      isRegistered: acc => shortcutCallbacks.has(acc),
    }
    let now = 1_000
    let poll: (() => void) | undefined
    const tick = (next: { readonly x: number; readonly y: number }): void => {
      pointer = next
      now += 100
      poll?.()
    }
    const sent: DesktopToHostScreenMessage[] = []
    const trayUpdates: { active: boolean; barVisible: boolean }[] = []
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'darwin',
      shortcutBackend,
      screenFacade: new PointerScreenFacade(),
      ipcMainFacade: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn(), off: vi.fn() },
      createBarWindow: createFakeScreenWindow,
      createOverlayWindow: createFakeScreenWindow,
      now: () => now,
      barDock: { expandDelayMs: 0, collapseDelayMs: 0, agentQuietMs: 500 },
      barDockTimers: {
        setInterval: (callback) => { poll = callback; return 'poll' },
        clearInterval: () => { poll = undefined },
      },
      sendToHost: (message) => { sent.push(message) },
      onTraySessionChange: (next) => { trayUpdates.push(next) },
      firstUseCompleted: true,
    })
    shell.start()
    const toggleShortcut = (): void => { shortcutCallbacks.get('Control+Alt+Space')?.() }

    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true, displayId: 1 })
    expect(shell.status().barExpanded).toBe(true)
    // A running bar stays visible until explicitly collapsed (no surprise auto-collapse on pointer away).
    tick(AWAY)
    expect(shell.status().barExpanded).toBe(true)

    // On the full bar, the shortcut goes to the Host as before.
    toggleShortcut()
    expect(sent.at(-1)).toMatchObject({ type: 'screen.shortcut', id: 'toggle-bar' })

    // Explicitly collapsed: the tray asks the Host to show the bar.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true, orbMode: true })
    expect(shell.status().barExpanded).toBe(false)
    expect(trayUpdates.at(-1)).toEqual({ active: true, barVisible: false })
    shell.toggleBarFromTray()
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'show' }, timestamp: now })

    // Opened by hover while collapsed explicitly: the tray and the shortcut collapse it locally.
    tick(AWAY)
    tick(ON_ICON)
    expect(shell.status().barExpanded).toBe(true)
    const sentBeforeLocal = sent.length
    shell.toggleBarFromTray()
    expect(shell.status().barExpanded).toBe(false)
    tick(AWAY)
    tick(ON_ICON)
    toggleShortcut()
    expect(shell.status().barExpanded).toBe(false)
    expect(sent).toHaveLength(sentBeforeLocal)

    // An explicitly expanded bar stays open on pointer away; the tray asks the Host to hide it.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true, orbMode: false })
    tick(ON_ICON)
    tick(AWAY)
    expect(shell.status().barExpanded).toBe(true)
    shell.toggleBarFromTray()
    expect(sent.at(-1)).toEqual({ type: 'screen.command', command: { action: 'hide' }, timestamp: now })

    // An agent click near an explicitly collapsed icon does not open it.
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'working' }, barVisible: true, orbMode: true })
    tick(ON_ICON)
    tick(AWAY)
    expect(shell.status().barExpanded).toBe(false)
    shell.handleHostMessage({ type: 'screen.overlay', activity: { kind: 'click', point: { x: 700, y: 60 }, label: 'Send' } })
    tick(ON_ICON)
    expect(shell.status().barExpanded).toBe(false)
    now += 500
    tick(ON_ICON)
    expect(shell.status().barExpanded).toBe(true)

    // Showing the task from the Orsus sidebar opens the icon and keeps it open until the pointer visits it.
    tick(AWAY)
    expect(shell.status().barExpanded).toBe(false)
    shell.openFromEntry({ source: 'sidebar' })
    expect(shell.status().barExpanded).toBe(true)
    tick(AWAY)
    expect(shell.status().barExpanded).toBe(true)

    shell.dispose()
  })

  it('raises and focuses an unfocused visible ready bar on toggle-bar shortcut, and hides only when already focused', () => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    class InlineScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
    }
    const shortcutCallbacks = new Map<string, () => void>()
    const shortcutBackend: GlobalShortcutBackend = {
      register: (acc, cb) => { shortcutCallbacks.set(acc, cb); return true },
      unregister: (acc) => { shortcutCallbacks.delete(acc) },
      isRegistered: acc => shortcutCallbacks.has(acc),
    }
    let barFocused = false
    let barShow!: ReturnType<typeof vi.fn<() => void>>
    let barFocus!: ReturnType<typeof vi.fn<() => void>>
    let barMoveTop!: ReturnType<typeof vi.fn<() => void>>
    const sent: DesktopToHostScreenMessage[] = []
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'win32',
      shortcutBackend,
      screenFacade: new InlineScreenFacade(),
      ipcMainFacade: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn(), off: vi.fn() },
      createBarWindow: (opts) => {
        const win = createFakeScreenWindow(opts)
        barShow = vi.fn<() => void>(() => { win.show() })
        barFocus = vi.fn<() => void>(() => { barFocused = true })
        barMoveTop = vi.fn<() => void>()
        return {
          ...win,
          show: barShow,
          focus: barFocus,
          moveTop: barMoveTop,
          isFocused: () => barFocused,
        }
      },
      createOverlayWindow: createFakeScreenWindow,
      sendToHost: (message) => { sent.push(message) },
      firstUseCompleted: true,
    })
    shell.start()
    const toggleShortcut = (): void => { shortcutCallbacks.get('Control+Alt+Space')?.() }

    // Bar is visible in ready state, expanded, but NOT focused (user clicked another app).
    shell.handleHostMessage({ type: 'screen.state', state: { kind: 'ready' }, barVisible: true, displayId: 1 })
    barFocused = false
    barShow.mockClear()
    barFocus.mockClear()
    barMoveTop.mockClear()
    const sentBefore = sent.length

    // First toggle-bar raises and focuses the bar locally instead of hiding it.
    toggleShortcut()
    expect(barShow).toHaveBeenCalledTimes(1)
    expect(barMoveTop).toHaveBeenCalledTimes(1)
    expect(barFocus).toHaveBeenCalledTimes(1)
    expect(barFocused).toBe(true)
    expect(sent).toHaveLength(sentBefore)

    // Second toggle-bar when already visible, expanded, and focused forwards to Host to hide.
    toggleShortcut()
    expect(sent.at(-1)).toMatchObject({ type: 'screen.shortcut', id: 'toggle-bar' })

    shell.dispose()
  })

  it('stops via global shortcut when the bar is destroyed or Host is down, unregisters when finished, and never stops on sidebar open', () => {
    const display: ScreenDisplayInfo = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 24, width: 1440, height: 876 },
      scaleFactor: 2,
    }
    class InlineScreenFacade extends EventEmitter implements ScreenDisplayFacade {
      getPrimaryDisplay(): ScreenDisplayInfo { return display }
      getAllDisplays(): readonly ScreenDisplayInfo[] { return [display] }
    }
    const shortcutCallbacks = new Map<string, () => void>()
    const shortcutBackend: GlobalShortcutBackend = {
      register: (acc, cb) => { shortcutCallbacks.set(acc, cb); return true },
      unregister: (acc) => { shortcutCallbacks.delete(acc) },
      isRegistered: acc => shortcutCallbacks.has(acc),
    }
    let reachable = false
    const sent: DesktopToHostScreenMessage[] = []
    const barWindows: (ScreenBarBrowserWindowLike & ScreenOverlayBrowserWindowLike)[] = []
    const shell = new DesktopScreenShell({
      barPreloadPath: '/app/lib/screen-bar-preload.cjs',
      overlayPreloadPath: '/app/lib/screen-overlay-preload.cjs',
      platform: 'win32',
      shortcutBackend,
      screenFacade: new InlineScreenFacade(),
      ipcMainFacade: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn(), off: vi.fn() },
      createBarWindow: (opts) => {
        const win = createFakeScreenWindow(opts)
        barWindows.push(win)
        return win
      },
      createOverlayWindow: createFakeScreenWindow,
      now: () => 4321,
      sendToHost: (message) => {
        if (reachable) sent.push(message)
        return reachable
      },
      firstUseCompleted: true,
    })
    shell.start()

    // Enter working -> global stop shortcut registered; sidebar open while working expands without sending stop.
    reachable = true
    shell.handleHostMessage({ type: 'screen.state', sessionId: 's-run', state: { kind: 'working' }, orbMode: true })
    expect(shortcutCallbacks.has('CommandOrControl+Alt+Period')).toBe(true)
    expect(shell.status().barExpanded).toBe(false)
    sent.length = 0
    shell.openFromEntry({ source: 'sidebar' })
    expect(shell.inspect().state).toEqual({ kind: 'working' })
    expect(shell.status().barExpanded).toBe(true)
    expect(sent.some(m => m.type === 'screen.command' && m.command.action === 'stop')).toBe(false)
    expect(sent).toEqual([{ type: 'screen.command', command: { action: 'open', source: 'sidebar' }, timestamp: 4321 }])

    // With the bar window destroyed and the Host unreachable, the stop shortcut still stops locally, recreates the bar
    // and unregisters itself.
    reachable = false
    sent.length = 0
    barWindows.at(-1)!.destroy()
    expect(shell.inspect().bar.created).toBe(false)

    shortcutCallbacks.get('CommandOrControl+Alt+Period')?.()
    expect(shell.inspect().state).toEqual({ kind: 'finished', outcome: 'stopped' })
    expect(shell.inspect().bar.created).toBe(true)
    expect(shell.inspect().bar.visible).toBe(true)
    expect(shell.inspect().overlays[0]?.visible).toBe(false)
    expect(shell.inspect().stopRegistered).toBe(false)
    expect(shortcutCallbacks.has('CommandOrControl+Alt+Period')).toBe(false)
    const recreatedSend = barWindows.at(-1)!.webContents.send as ReturnType<typeof vi.fn>
    expect(recreatedSend).toHaveBeenCalledWith(
      'orsus-screen-bar:voice-event',
      expect.objectContaining({ kind: 'error', code: 'stop-failed', sessionId: 's-run' }),
    )

    // Once the Host becomes ready again, the unconfirmed stop is resent automatically.
    reachable = true
    shell.hostReady()
    expect(sent).toContainEqual({ type: 'screen.command', command: { action: 'stop' }, timestamp: 4321 })

    shell.dispose()
  })

  it('preserves agentName and agentColor in screen.overlay host messages while rejecting malformed values', () => {
    const parsed = parseHostToDesktopScreenMessage({
      type: 'screen.overlay',
      activity: {
        kind: 'click',
        point: { x: 120, y: 240 },
        label: 'Export',
        agentName: 'Atlas',
        agentColor: '#0ea5e9',
      },
    })
    expect(parsed).toEqual({
      type: 'screen.overlay',
      activity: {
        kind: 'click',
        point: { x: 120, y: 240 },
        label: 'Export',
        agentName: 'Atlas',
        agentColor: '#0ea5e9',
      },
    })
    expect(parseHostToDesktopScreenMessage({
      type: 'screen.overlay',
      activity: { kind: 'click', agentName: 123 },
    })).toBeUndefined()
  })
})
