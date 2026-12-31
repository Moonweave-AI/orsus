/**
 * Cross-platform deterministic unit tests for the Windows Host Screen Driver (CU-4):
 * - Windows 10 2004 build check (`>= 19041` passes, `18363` rejected with `CAPTURE_UNSUPPORTED`)
 * - `WDA_EXCLUDEFROMCAPTURE` applied to Orsus main, bar, and overlay HWNDs and restored on dispose
 * - Per-monitor DPI scaling (`GetDpiForMonitor` / 96) and zero-recapture `cropLastFrame()`
 * - 3-tier input routing (Tier 1 UIA -> Tier 2 `PostMessageW` -> Tier 3 tagged `SendInput`)
 *   plus `releaseHeldInputs()` releasing held mouse buttons and modifier virtual-key codes
 * - `WH_MOUSE_LL` & `WH_KEYBOARD_LL` person-input monitor filtering self-tagged injected events
 *   while forwarding genuine person and external untagged events
 * - UIA `IsPassword` / `PasswordBox` secure-field detection and `SECURE_FIELD_REFUSED`
 * - UIPI elevated-window detection and `UIPI_ELEVATED_TARGET` refusal
 * - `WM_DISPLAYCHANGE` and `WM_DPICHANGED` display topology notifications and cache invalidation
 */

import { Buffer } from 'node:buffer'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { DisplayId, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import {
  assessWindowsElevation,
  assertWindowsCaptureExclusionSupported,
  createLiveWin32Backend,
  createWindowsHostScreenDriver,
  encodeWin32SendInputBuffer,
  hwndKey,
  isWindowsCaptureExclusionSupported,
  keyNameToWin32VirtualKey,
  LLKHF_INJECTED,
  LLKHF_LOWER_IL_INJECTED,
  LLMHF_INJECTED,
  LLMHF_LOWER_IL_INJECTED,
  MIN_WIN10_EXCLUDE_CAPTURE_BUILD,
  modifierToWin32VirtualKey,
  monitorToDisplayInfo,
  parseWindowsBuildFromRelease,
  UIA_IS_PASSWORD_PROPERTY_ID,
  WDA_EXCLUDEFROMCAPTURE,
  WDA_NONE,
  WIN32_INPUT_TYPES,
  WIN32_INTEGRITY_LEVELS,
  WIN32_KEYEVENTF,
  WIN32_MESSAGES,
  WIN32_MOUSEEVENTF,
  WIN32_VIRTUAL_KEYS,
  win32VirtualKeyToKeyName,
  WINDOWS_HOST_SCREEN_CAPABILITIES,
  WindowsHostScreenDriver,
  type KoffiLibrary,
  type KoffiModule,
  type Win32PostMessage,
  type Win32SendInputRecord,
  type WindowsBuildInfo,
  type WindowsCapturedFrame,
  type WindowsDisplayNotification,
  type WindowsHwnd,
  type WindowsLowLevelHookEvent,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsScreenWindow,
  type WindowsTokenElevation,
  type WindowsUiaElementInfo,
  type WindowsWindowRecord,
} from '../src/drivers/windows/index.ts'
import type { OrsusStepAside, RequestOrsusStepAside } from '../src/drivers/step-aside.ts'
import type { WindowsUiaNode } from '../src/drivers/windows/win32-uia.ts'
import { HostScreenDriverError, type DisplayChangeEvent } from '../src/types.ts'

interface RecordedPostMessage {
  readonly hwnd: WindowsHwnd
  readonly messages: readonly Win32PostMessage[]
}

interface MockWin32BackendState {
  buildInfo: WindowsBuildInfo
  monitors: WindowsMonitorInfo[]
  cursor: { x: number; y: number }
  orsusWindows: WindowsWindowRecord[]
  /** Windows as capture sees them, front first; defaults to `orsusWindows` away from every monitor. */
  screenWindows?: WindowsScreenWindow[] | undefined
  /** Controls of each window, by handle. */
  windowTrees: ReadonlyMap<string, readonly WindowsUiaNode[]>
  affinities: Map<string, number>
  affinityHistory: Array<{ hwnd: WindowsHwnd; affinity: number }>
  failAffinityForHwnds: Set<string>
  frameFactory: (hmonitor: WindowsHwnd) => Promise<WindowsCapturedFrame>
  captureCalls: number
  pointElements: Array<{
    readonly rect: { x: number; y: number; width: number; height: number }
    readonly element: WindowsUiaElementInfo
  }>
  focusedElement: WindowsUiaElementInfo | undefined
  pointHwnd: WindowsHwnd | undefined
  foregroundHwnd: WindowsHwnd | undefined
  windowClientOrigins: Map<string, { x: number; y: number }>
  /** Window classes by handle; a classic edit control when absent. */
  classNames: Map<string, string>
  /** Whether Windows grants a request for the foreground. */
  grantsForeground: boolean
  foregroundRequests: WindowsHwnd[]
  processToken: WindowsTokenElevation
  windowTokens: Map<string, WindowsTokenElevation>
  uiaInvokeCalls: Array<{ x: number; y: number }>
  uiaInvokeReturns: boolean
  uiaSetValueCalls: Array<{ point: { x: number; y: number } | undefined; value: string }>
  uiaSetValueReturns: boolean
  postMessageCalls: RecordedPostMessage[]
  postMessageReturns: boolean
  sendInputBatches: Array<readonly Win32SendInputRecord[]>
  onSendInputs?: ((records: readonly Win32SendInputRecord[], batchIndex: number) => void) | undefined
  sessionLocked: boolean | null
  hookListeners: Set<(event: WindowsLowLevelHookEvent) => void>
  displayListeners: Set<(notification: WindowsDisplayNotification) => void>
  disposed: boolean
}

function createSolidBgraFrame(
  width: number,
  height: number,
  fill: { r: number; g: number; b: number },
  highlight?: { x: number; y: number; width: number; height: number; r: number; g: number; b: number },
): WindowsCapturedFrame {
  const bytes = new Uint8Array(width * height * 4)
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const idx = (py * width + px) * 4
      const inHighlight = highlight !== undefined
        && px >= highlight.x && px < highlight.x + highlight.width
        && py >= highlight.y && py < highlight.y + highlight.height
      const color = inHighlight ? highlight : fill
      // BGRA byte order matching DXGI Desktop Duplication / WGC surfaces.
      bytes[idx] = color.b
      bytes[idx + 1] = color.g
      bytes[idx + 2] = color.r
      bytes[idx + 3] = 255
    }
  }
  return {
    encoding: 'raw-bgra',
    bytes,
    pixelWidth: width,
    pixelHeight: height,
    capturedAt: 1_700_000_000_000,
  }
}

/** A top-level window; by default away from every mock monitor. */
function screenWindow(
  hwnd: WindowsHwnd,
  pid: number,
  overrides: Partial<WindowsScreenWindow> = {},
): WindowsScreenWindow {
  return {
    hwnd, pid, bounds: { x: 5000, y: 5000, width: 10, height: 10 },
    minimized: false, cloaked: false, seeThrough: false, clickThrough: false, ...overrides,
  }
}

/** The callback operations of a `koffi` stand-in, and a way to call what was registered. */
function fakeCallbacks() {
  const registered = new Map<number, (...args: unknown[]) => number>()
  let next = 0
  return {
    registered,
    ffi: {
      pointer: (type: unknown) => type,
      register(callback: (...args: unknown[]) => number) {
        next += 1
        registered.set(next, callback)
        return next
      },
      unregister(token: unknown) { registered.delete(token as number) },
    } satisfies Pick<KoffiModule, 'pointer' | 'register' | 'unregister'>,
    invoke(token: unknown, ...args: unknown[]) { registered.get(token as number)?.(...args) },
  }
}

function createMockWin32Backend(overrides: Partial<MockWin32BackendState> = {}): {
  readonly backend: WindowsNativeBackend
  readonly state: MockWin32BackendState
  emitHookEvent: (event: WindowsLowLevelHookEvent) => void
  emitDisplayNotification: (notification: WindowsDisplayNotification) => void
} {
  const defaultMonitor: WindowsMonitorInfo = {
    id: DisplayId('win-display-1'),
    hmonitor: 0x10001n,
    name: '\\\\.\\DISPLAY1',
    pixelBounds: { x: 0, y: 0, width: 150, height: 120 },
    dpiX: 144, // 1.5x scaling -> 100x80 logical points
    dpiY: 144,
    primary: true,
  }

  const state: MockWin32BackendState = {
    buildInfo: { major: 10, minor: 0, build: MIN_WIN10_EXCLUDE_CAPTURE_BUILD, release: '10.0.19041' },
    monitors: [defaultMonitor],
    cursor: { x: 20, y: 20 },
    orsusWindows: [
      { hwnd: 0x1001n, pid: 5000, role: 'main', displayAffinity: WDA_NONE },
      { hwnd: 0x1002n, pid: 5001, role: 'bar', displayAffinity: WDA_NONE },
      { hwnd: 0x1003n, pid: 5002, role: 'overlay', displayAffinity: WDA_NONE },
    ],
    affinities: new Map<string, number>([
      [hwndKey(0x1001n), WDA_NONE],
      [hwndKey(0x1002n), WDA_NONE],
      [hwndKey(0x1003n), WDA_NONE],
    ]),
    affinityHistory: [],
    failAffinityForHwnds: new Set<string>(),
    frameFactory: async () => createSolidBgraFrame(
      150,
      120,
      { r: 20, g: 40, b: 80 },
      { x: 75, y: 0, width: 75, height: 120, r: 220, g: 30, b: 50 },
    ),
    captureCalls: 0,
    pointElements: [],
    focusedElement: undefined,
    pointHwnd: 0x2001n,
    foregroundHwnd: 0x2001n,
    windowClientOrigins: new Map<string, { x: number; y: number }>([
      [hwndKey(0x2001n), { x: 10, y: 20 }],
    ]),
    classNames: new Map<string, string>(),
    grantsForeground: true,
    foregroundRequests: [],
    processToken: { pid: 5000, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM },
    windowTokens: new Map<string, WindowsTokenElevation>([
      [hwndKey(0x2001n), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
    ]),
    uiaInvokeCalls: [],
    uiaInvokeReturns: true,
    uiaSetValueCalls: [],
    uiaSetValueReturns: true,
    windowTrees: new Map(),
    postMessageCalls: [],
    postMessageReturns: true,
    sendInputBatches: [],
    onSendInputs: undefined,
    sessionLocked: false,
    hookListeners: new Set(),
    displayListeners: new Set(),
    disposed: false,
    ...overrides,
  }

  const backend: WindowsNativeBackend = {
    getWindowsBuildInfo: () => state.buildInfo,
    async enumerateMonitors(signal) {
      signal?.throwIfAborted()
      return [...state.monitors]
    },
    async getCursorPosition(signal) {
      signal?.throwIfAborted()
      return { ...state.cursor }
    },
    async listWindows(signal) {
      signal?.throwIfAborted()
      return state.screenWindows ?? state.orsusWindows.map(win => screenWindow(win.hwnd, win.pid))
    },
    async getWindowDisplayAffinity(hwnd, signal) {
      signal?.throwIfAborted()
      return state.affinities.get(hwndKey(hwnd)) ?? WDA_NONE
    },
    async setWindowDisplayAffinity(hwnd, affinity, signal) {
      signal?.throwIfAborted()
      const key = hwndKey(hwnd)
      state.affinityHistory.push({ hwnd, affinity })
      if (state.failAffinityForHwnds.has(key)) return false
      state.affinities.set(key, affinity)
      return true
    },
    async captureMonitorFrame(hmonitor, signal) {
      signal?.throwIfAborted()
      state.captureCalls += 1
      return await state.frameFactory(hmonitor)
    },
    async inspectElementAtPoint(x, y, signal) {
      signal?.throwIfAborted()
      const matched = state.pointElements.find(entry =>
        x >= entry.rect.x && x < entry.rect.x + entry.rect.width
        && y >= entry.rect.y && y < entry.rect.y + entry.rect.height,
      )
      return matched?.element
    },
    async getFocusedElement(signal) {
      signal?.throwIfAborted()
      if (state.focusedElement || 'focusedElement' in overrides) return state.focusedElement
      const hwnd = state.foregroundHwnd
      if (!hwnd) return undefined
      return { hwnd, pid: state.windowTokens.get(hwndKey(hwnd))?.pid, isPassword: false }
    },
    async windowFromPoint(_x, _y, signal) {
      signal?.throwIfAborted()
      return state.pointHwnd
    },
    async readWindowTree(hwnd, signal) {
      signal?.throwIfAborted()
      return state.windowTrees.get(hwndKey(hwnd)) ?? []
    },
    async getForegroundWindow(signal) {
      signal?.throwIfAborted()
      return state.foregroundHwnd
    },
    async getWindowClassName(hwnd) {
      return state.classNames.get(hwndKey(hwnd)) ?? 'Edit'
    },
    async getRootWindow(hwnd) {
      return hwnd
    },
    async setForegroundWindow(hwnd) {
      state.foregroundRequests.push(hwnd)
      if (state.grantsForeground) state.foregroundHwnd = hwnd
    },
    async screenToClient(hwnd, x, y, signal) {
      signal?.throwIfAborted()
      const origin = state.windowClientOrigins.get(hwndKey(hwnd))
      if (origin === undefined) return undefined
      return { x: x - origin.x, y: y - origin.y }
    },
    async getCurrentProcessToken(signal) {
      signal?.throwIfAborted()
      return { ...state.processToken }
    },
    async getWindowProcessToken(hwnd, signal) {
      signal?.throwIfAborted()
      return state.windowTokens.get(hwndKey(hwnd))
    },
    async uiaInvokeAtPoint(x, y, signal) {
      signal?.throwIfAborted()
      state.uiaInvokeCalls.push({ x, y })
      return state.uiaInvokeReturns
    },
    async uiaSetValue(point, value, signal) {
      signal?.throwIfAborted()
      state.uiaSetValueCalls.push({ point, value })
      return state.uiaSetValueReturns
    },
    async postWindowMessages(hwnd, messages, signal) {
      signal?.throwIfAborted()
      state.postMessageCalls.push({ hwnd, messages: [...messages] })
      return state.postMessageReturns
    },
    async sendInputs(records, signal) {
      signal?.throwIfAborted()
      const batchIndex = state.sendInputBatches.length
      state.sendInputBatches.push([...records])
      state.onSendInputs?.(records, batchIndex)
      return records.length
    },
    async isSessionLocked(signal) {
      signal?.throwIfAborted()
      return state.sessionLocked
    },
    subscribeLowLevelInputHooks(listener) {
      state.hookListeners.add(listener)
      return () => {
        state.hookListeners.delete(listener)
      }
    },
    subscribeDisplayNotifications(listener) {
      state.displayListeners.add(listener)
      return () => {
        state.displayListeners.delete(listener)
      }
    },
    async dispose() {
      state.disposed = true
    },
  }

  return {
    backend,
    state,
    emitHookEvent(event) {
      for (const listener of [...state.hookListeners]) listener(event)
    },
    emitDisplayNotification(notification) {
      for (const listener of [...state.displayListeners]) listener(notification)
    },
  }
}

describe('CU-4 Windows 10 2004 build check and live backend diagnostics', () => {
  it('accepts build >= 19041 and rejects build 18363 with a structured CAPTURE_UNSUPPORTED error', async () => {
    expect(MIN_WIN10_EXCLUDE_CAPTURE_BUILD).toBe(19041)
    expect(WDA_EXCLUDEFROMCAPTURE).toBe(0x00000011)
    expect(UIA_IS_PASSWORD_PROPERTY_ID).toBe(30019)
    expect(parseWindowsBuildFromRelease('10.0.19041')).toEqual({
      major: 10, minor: 0, build: 19041, release: '10.0.19041',
    })
    expect(parseWindowsBuildFromRelease('10.0.22631')).toEqual({
      major: 10, minor: 0, build: 22631, release: '10.0.22631',
    })
    expect(parseWindowsBuildFromRelease('not-a-version')).toBeUndefined()

    const config = resolveConfig({ orsusProcessPids: [5000, 5001, 5002], captureFormat: 'png' })

    // Supported build 19041 succeeds.
    const supportedMock = createMockWin32Backend({
      buildInfo: { major: 10, minor: 0, build: 19041, release: '10.0.19041' },
    })
    const okDriver = createWindowsHostScreenDriver(config, { backend: supportedMock.backend })
    onTestFinished(() => okDriver.dispose())
    expect(okDriver.capabilities).toEqual(WINDOWS_HOST_SCREEN_CAPABILITIES)
    expect((await okDriver.checkPermissions()).screenRecording).toBe(true)
    const frame = await okDriver.captureDisplay()
    expect(frame.pixelWidth).toBe(150)

    // Older build 18363 (Windows 10 1909) never claims WDA_EXCLUDEFROMCAPTURE support and rejects capture.
    const legacyMock = createMockWin32Backend({
      buildInfo: { major: 10, minor: 0, build: 18363, release: '10.0.18363' },
    })
    const legacyDriver = createWindowsHostScreenDriver(config, { backend: legacyMock.backend })
    onTestFinished(() => legacyDriver.dispose())
    expect(legacyDriver.capabilities.supportsCaptureExclusion).toBe(false)
    expect((await legacyDriver.checkPermissions()).screenRecording).toBe(false)
    expect(() => { assertWindowsCaptureExclusionSupported(legacyDriver.getBuildInfo()) }).toThrow(HostScreenDriverError)

    await expect(legacyDriver.captureDisplay()).rejects.toMatchObject({
      name: 'HostScreenDriverError',
      code: 'CAPTURE_UNSUPPORTED',
    })
    try {
      await legacyDriver.captureDisplay()
    } catch (error) {
      expect((error as Error).message).toContain('19041')
      expect((error as Error).message).toContain('Windows 10 2004')
    }
    expect(legacyMock.state.affinityHistory).toHaveLength(0)
    expect(legacyMock.state.captureCalls).toBe(0)
  })

  it('reports actionable diagnostics for non-Windows hosts and missing koffi on win32 without import crashes', async () => {
    const config = resolveConfig({})
    expect(() => createWindowsHostScreenDriver(config, { platform: 'darwin' })).toThrow(HostScreenDriverError)
    try {
      createLiveWin32Backend({ platform: 'linux' })
    } catch (error) {
      expect((error as HostScreenDriverError).code).toBe('HOST_SCREEN_DRIVER_UNIMPLEMENTED')
    }

    const liveWin32 = createLiveWin32Backend({
      platform: 'win32',
      osRelease: '10.0.22631',
      loadKoffi: async () => {
        throw new HostScreenDriverError('HELPER_CRASHED', 'koffi is not installed in test environment')
      },
    })
    expect(liveWin32.getWindowsBuildInfo().build).toBe(22631)
    await expect(liveWin32.getForegroundWindow()).rejects.toMatchObject({
      code: 'HELPER_CRASHED',
    })
  })
})

describe('CU-4 WDA_EXCLUDEFROMCAPTURE, DPI scaling, and zero-recapture cropLastFrame', () => {
  it('excludes Orsus main/bar/overlay HWNDs, preserves pre-excluded windows, and restores WDA_NONE on dispose', async () => {
    const preExcludedHwnd = 0x1004n
    const mock = createMockWin32Backend({
      orsusWindows: [
        { hwnd: 0x1001n, pid: 5000, role: 'main', displayAffinity: WDA_NONE },
        { hwnd: 0x1002n, pid: 5001, role: 'bar', displayAffinity: WDA_NONE },
        { hwnd: 0x1003n, pid: 5002, role: 'overlay', displayAffinity: WDA_NONE },
        { hwnd: preExcludedHwnd, pid: 5002, role: 'other', displayAffinity: WDA_EXCLUDEFROMCAPTURE },
      ],
    })
    mock.state.affinities.set(hwndKey(preExcludedHwnd), WDA_EXCLUDEFROMCAPTURE)

    const config = resolveConfig({ orsusProcessPids: [5000, 5001, 5002], captureFormat: 'png' })
    const driver = createWindowsHostScreenDriver(config, { backend: mock.backend })

    const result = await driver.captureDisplay()
    expect(result.excludedWindowCount).toBe(4)
    expect(result.scaleFactor).toBe(1.5) // 144 DPI / 96
    expect(result.bounds).toEqual({ x: 0, y: 0, width: 100, height: 80 })
    expect(result.pixelWidth).toBe(150)
    expect(result.pixelHeight).toBe(120)

    // All 4 Orsus HWNDs received WDA_EXCLUDEFROMCAPTURE during capture.
    for (const hwnd of [0x1001n, 0x1002n, 0x1003n, preExcludedHwnd]) {
      expect(mock.state.affinities.get(hwndKey(hwnd))).toBe(WDA_EXCLUDEFROMCAPTURE)
    }

    // Zero-recapture crop in display-points (right red half: logical x=50..100 -> pixel x=75..150).
    expect(mock.state.captureCalls).toBe(1)
    const cropPoints = await driver.cropLastFrame(
      result.displayId,
      { x: 60, y: 10, width: 20, height: 20, coordinateSpace: 'display-points' },
      { format: 'png' },
    )
    expect(mock.state.captureCalls).toBe(1)
    expect(cropPoints.pixelWidth).toBe(30) // 20 * 1.5
    expect(cropPoints.pixelHeight).toBe(30)
    expect(cropPoints.scaleFactor).toBe(1.5)
    const croppedRaw = await sharp(cropPoints.bytes).ensureAlpha().raw().toBuffer()
    expect(croppedRaw[0]).toBe(220) // R (converted cleanly from BGRA)
    expect(croppedRaw[1]).toBe(30) // G
    expect(croppedRaw[2]).toBe(50) // B

    // Zero-recapture crop in pixels with default displayId (most recently cached) encoded as WebP.
    const cropPixels = await driver.cropLastFrame(
      undefined,
      { x: 0, y: 0, width: 32, height: 24, coordinateSpace: 'pixels' },
      { format: 'webp', quality: 80 },
    )
    expect(mock.state.captureCalls).toBe(1)
    expect(cropPixels.mimeType).toBe('image/webp')
    expect(cropPixels.pixelWidth).toBe(32)
    expect(cropPixels.pixelHeight).toBe(24)

    // Disposal restores WDA_NONE on previously unset main/bar/overlay HWNDs only.
    await driver.dispose()
    expect(mock.state.disposed).toBe(true)
    expect(mock.state.affinities.get(hwndKey(0x1001n))).toBe(WDA_NONE)
    expect(mock.state.affinities.get(hwndKey(0x1002n))).toBe(WDA_NONE)
    expect(mock.state.affinities.get(hwndKey(0x1003n))).toBe(WDA_NONE)
    // Externally pre-excluded window stays WDA_EXCLUDEFROMCAPTURE.
    expect(mock.state.affinities.get(hwndKey(preExcludedHwnd))).toBe(WDA_EXCLUDEFROMCAPTURE)
  })

  it('reads the front window that is not its own, in the display points an agent clicks in', async () => {
    const editor = screenWindow(0x3001n, 9100, { bounds: { x: 30, y: 30, width: 90, height: 60 } })
    const mock = createMockWin32Backend({
      foregroundHwnd: 0x1001n,
      screenWindows: [
        screenWindow(0x1001n, 5000, { bounds: { x: 0, y: 0, width: 150, height: 120 } }),
        screenWindow(0x3000n, 9000, { bounds: { x: 0, y: 0, width: 150, height: 120 }, minimized: true }),
        editor,
      ],
      windowTrees: new Map([[hwndKey(0x3001n), [
        { role: 'button', name: 'Save', pixelBounds: { x: 45, y: 60, width: 30, height: 15 } },
      ]]]),
    })
    const driver = createWindowsHostScreenDriver(resolveConfig({ orsusProcessPids: [5000] }), { backend: mock.backend })
    onTestFinished(() => driver.dispose())
    // The monitor runs at 150 %, so 45 physical pixels are 30 points.
    expect((await driver.readFrontWindow())?.elements).toEqual([{ role: 'button', name: 'Save', x: 30, y: 40, width: 20, height: 10 }])

    mock.state.screenWindows = [screenWindow(0x1001n, 5000)]
    expect(await driver.readFrontWindow()).toBeUndefined()
  })

  /** One Orsus window over the left 100 pixels of the 150x120 monitor, which only its owner can protect. */
  function windowOfAnotherProcess(above: readonly WindowsScreenWindow[] = []) {
    const mock = createMockWin32Backend()
    mock.state.screenWindows = [...above, screenWindow(0x1001n, 5000, { bounds: { x: 0, y: 0, width: 100, height: 120 } })]
    mock.state.failAffinityForHwnds.add(hwndKey(0x1001n))
    return mock
  }

  async function pixelAt(bytes: Uint8Array, x: number, y: number): Promise<number[]> {
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    const start = (y * info.width + x) * info.channels
    return [...data.subarray(start, start + 3)]
  }

  async function capture(mock: ReturnType<typeof createMockWin32Backend>, requestWindowProtection?: RequestOrsusStepAside) {
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000], captureFormat: 'png', windowProtectionWaitMs: 100 }),
      { backend: mock.backend, ...requestWindowProtection === undefined ? {} : { requestWindowProtection } },
    )
    onTestFinished(() => driver.dispose())
    return await driver.captureDisplay()
  }

  it('asks the owner of an Orsus window to protect it and takes the picture unpainted', async () => {
    const mock = windowOfAnotherProcess()
    const asked: OrsusStepAside[] = []
    const frame = await capture(mock, async (stepAside) => {
      asked.push(stepAside)
      mock.state.affinities.set(hwndKey(0x1001n), WDA_EXCLUDEFROMCAPTURE)
    })
    expect(asked).toEqual(['none'])
    expect(await pixelAt(frame.bytes, 10, 10)).toEqual([20, 40, 80])
    expect(frame.excludedWindowCount).toBe(1)
  })

  it('paints over an Orsus window that nobody protected instead of refusing the picture', async () => {
    const frame = await capture(windowOfAnotherProcess(), async () => {})
    expect(await pixelAt(frame.bytes, 10, 10)).toEqual([128, 128, 128])
    expect(await pixelAt(frame.bytes, 99, 119)).toEqual([128, 128, 128])
    expect(await pixelAt(frame.bytes, 120, 10)).toEqual([220, 30, 50])
  })

  it('paints only where the Orsus window is really visible', async () => {
    const above = [
      screenWindow(0x3001n, 9001, { bounds: { x: 0, y: 0, width: 150, height: 60 } }),
      screenWindow(0x3002n, 9002, { bounds: { x: 0, y: 60, width: 150, height: 30 }, seeThrough: true }),
      screenWindow(0x3003n, 9003, { bounds: { x: 0, y: 90, width: 150, height: 30 }, minimized: true }),
    ]
    const frame = await capture(windowOfAnotherProcess(above))
    expect(await pixelAt(frame.bytes, 10, 59)).toEqual([20, 40, 80])
    expect(await pixelAt(frame.bytes, 10, 60)).toEqual([128, 128, 128])
    expect(await pixelAt(frame.bytes, 10, 100)).toEqual([128, 128, 128])
  })

  it('does not gray the whole picture for an unprotected click-through overlay', async () => {
    const mock = createMockWin32Backend()
    mock.state.screenWindows = [
      screenWindow(0x1002n, 5000, { bounds: { x: 0, y: 0, width: 150, height: 120 }, seeThrough: true, clickThrough: true }),
    ]
    mock.state.failAffinityForHwnds.add(hwndKey(0x1002n))
    const frame = await capture(mock)
    expect(await pixelAt(frame.bytes, 10, 10)).toEqual([20, 40, 80])
  })

  it('takes the picture when Windows does not list its windows', async () => {
    const mock = createMockWin32Backend()
    mock.backend.listWindows = async () => { throw new Error('access denied') }
    await capture(mock)
    expect(mock.state.captureCalls).toBe(1)
  })

  it('clicks the window behind Orsus once the bar lets the pointer through', async () => {
    const mock = createMockWin32Backend()
    const bar = screenWindow(0x1001n, 5000, { bounds: { x: 0, y: 0, width: 150, height: 120 } })
    mock.state.screenWindows = [bar]
    const asked: OrsusStepAside[] = []
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000], windowProtectionWaitMs: 100 }),
      {
        backend: mock.backend,
        requestWindowProtection: async (stepAside) => {
          asked.push(stepAside)
          mock.state.screenWindows = [{ ...bar, clickThrough: true }]
        },
      },
    )
    onTestFinished(() => driver.dispose())
    await expect(driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })).resolves.toMatchObject({ dispatched: true })
    expect(asked).toEqual(['bar'])
  })

  it('still clicks when an Orsus window stays at the point', async () => {
    const mock = createMockWin32Backend()
    mock.state.screenWindows = [screenWindow(0x1001n, 5000, { bounds: { x: 0, y: 0, width: 150, height: 120 } })]
    const asked: OrsusStepAside[] = []
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000], windowProtectionWaitMs: 100 }),
      { backend: mock.backend, requestWindowProtection: async (stepAside) => { asked.push(stepAside) } },
    )
    onTestFinished(() => driver.dispose())
    await expect(driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })).resolves.toMatchObject({ dispatched: true })
    expect(asked).toEqual(['bar', 'all'])
  })

  it('types into the window behind Orsus and never into the taskbar', async () => {
    const taskbar = screenWindow(0x3001n, 4, { bounds: { x: 0, y: 100, width: 150, height: 20 }, toolWindow: true })
    const mock = createMockWin32Backend({
      foregroundHwnd: 0x1001n,
      windowTokens: new Map([[0x1001n, 5000], [0x3001n, 4], [0x3002n, 9002]].map(([hwnd, pid]) => (
        [hwndKey(BigInt(hwnd!)), { pid: Number(pid), elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }]
      ))),
    })
    mock.state.screenWindows = [screenWindow(0x1001n, 5000), taskbar, screenWindow(0x3002n, 9002)]
    const driver = createWindowsHostScreenDriver(resolveConfig({ orsusProcessPids: [5000] }), { backend: mock.backend })
    onTestFinished(() => driver.dispose())
    await driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })
    expect(mock.state.foregroundRequests).toContain(0x3002n)
    expect(mock.state.foregroundRequests).not.toContain(0x3001n)
  })

  it('presses a key in the focused Orsus window when no other window is open', async () => {
    const mock = createMockWin32Backend({
      windowTokens: new Map([[hwndKey(0x2001n), { pid: 5000, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }]]),
    })
    const driver = createWindowsHostScreenDriver(resolveConfig({ orsusProcessPids: [5000] }), { backend: mock.backend })
    onTestFinished(() => driver.dispose())
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })).resolves.toMatchObject({ dispatched: true })
  })
})

describe('CU-4 3-tier input routing, SendInput tagging, and releaseHeldInputs', () => {
  it('routes Tier 1 UIA Invoke/Value -> Tier 2 PostMessageW -> Tier 3 tagged SendInput with exact synthetic tag', async () => {
    const tagHex = '0x4f525355535f4355'
    const expectedTag = BigInt(tagHex)
    const displayId = DisplayId('win-display-1')

    const mock = createMockWin32Backend({
      monitors: [{
        id: displayId,
        hmonitor: 0x10001n,
        name: '\\\\.\\DISPLAY1',
        pixelBounds: { x: 0, y: 0, width: 400, height: 200 },
        dpiX: 96,
        dpiY: 96,
        primary: true,
      }],
      pointElements: [
        {
          rect: { x: 0, y: 0, width: 100, height: 100 },
          element: {
            hwnd: 0x2001n,
            pid: 9001,
            processName: 'Notepad',
            controlType: 'ControlType.Button',
            name: 'Save',
            supportsInvokePattern: true,
          },
        },
        {
          rect: { x: 100, y: 0, width: 100, height: 100 },
          element: {
            hwnd: 0x2001n,
            pid: 9001,
            processName: 'Notepad',
            controlType: 'ControlType.Edit',
            name: 'Subject',
            supportsValuePattern: true,
          },
        },
        {
          rect: { x: 200, y: 0, width: 100, height: 100 },
          element: {
            hwnd: 0x2001n,
            pid: 9001,
            processName: 'CanvasApp',
            controlType: 'ControlType.Pane',
            name: 'Viewport',
          },
        },
      ],
    })

    const driver = createWindowsHostScreenDriver(
      resolveConfig({ syntheticEventTag: tagHex, textEventIntervalMs: 0 }),
      { backend: mock.backend, sleep: async () => {} },
    )
    onTestFinished(() => driver.dispose())

    // Tier 1: UIA InvokePattern click (no PostMessageW, no SendInput).
    const t1Click = await driver.dispatchInput(displayId, { kind: 'click', x: 50, y: 50 })
    expect(t1Click).toEqual({ dispatched: true, verified: false, tier: 1 })
    expect(mock.state.uiaInvokeCalls).toEqual([{ x: 50, y: 50 }])
    expect(mock.state.postMessageCalls).toHaveLength(0)
    expect(mock.state.sendInputBatches).toHaveLength(0)

    // Tier 1: UIA ValuePattern setValue (no PostMessageW, no SendInput).
    const t1Value = await driver.dispatchInput(displayId, { kind: 'setValue', x: 150, y: 50, value: 'Quarterly Report' })
    expect(t1Value).toEqual({ dispatched: true, verified: false, tier: 1 })
    expect(mock.state.uiaSetValueCalls).toEqual([{ point: { x: 150, y: 50 }, value: 'Quarterly Report' }])
    expect(mock.state.sendInputBatches).toHaveLength(0)

    // Tier 2: PostMessageW click on control without InvokePattern (no SendInput).
    const t2Click = await driver.dispatchInput(displayId, { kind: 'click', x: 250, y: 50 })
    expect(t2Click).toEqual({ dispatched: true, verified: false, tier: 2 })
    expect(mock.state.postMessageCalls).toHaveLength(1)
    expect(mock.state.postMessageCalls[0]?.hwnd).toBe(0x2001n)
    expect(mock.state.postMessageCalls[0]?.messages.map(m => m.msg)).toEqual([
      WIN32_MESSAGES.WM_MOUSEMOVE,
      WIN32_MESSAGES.WM_LBUTTONDOWN,
      WIN32_MESSAGES.WM_LBUTTONUP,
    ])
    expect(mock.state.sendInputBatches).toHaveLength(0)

    // Tier 3: When PostMessageW returns false (or preferredTier: 3), SendInput dispatches tagged records.
    mock.state.postMessageReturns = false
    const t3Click = await driver.dispatchInput(displayId, {
      kind: 'click',
      x: 350,
      y: 80,
      modifiers: ['control'],
    })
    expect(t3Click).toEqual({ dispatched: true, verified: false, tier: 3 })
    const t3Type = await driver.dispatchInput(displayId, { kind: 'typeText', text: 'Hi' })
    expect(t3Type).toEqual({ dispatched: true, verified: false, tier: 3 })
    const t3Key = await driver.dispatchInput(displayId, { kind: 'pressKey', key: 'Return', modifiers: ['shift'] })
    expect(t3Key).toEqual({ dispatched: true, verified: false, tier: 3 })

    const allRecords = mock.state.sendInputBatches.flat()
    expect(allRecords.length).toBeGreaterThan(0)
    // EVERY single SendInput record MUST carry dwExtraInfo === BigInt(config.syntheticEventTag).
    for (const rec of allRecords) {
      expect(rec.dwExtraInfo).toBe(expectedTag)
    }

    // Verify exact 64-bit Win32 INPUT binary serialization puts dwExtraInfo at byte 32 (mouse) / byte 24 (keyboard).
    const mouseSample = allRecords.find(r => r.type === WIN32_INPUT_TYPES.INPUT_MOUSE)
    const keySample = allRecords.find(r => r.type === WIN32_INPUT_TYPES.INPUT_KEYBOARD)
    expect(mouseSample).toBeDefined()
    expect(keySample).toBeDefined()
    const encoded64 = encodeWin32SendInputBuffer([mouseSample!, keySample!], 8)
    expect(encoded64.structSize).toBe(40)
    const view64 = new DataView(encoded64.buffer.buffer)
    expect(view64.getUint32(0, true)).toBe(WIN32_INPUT_TYPES.INPUT_MOUSE)
    expect(view64.getBigUint64(32, true)).toBe(expectedTag)
    expect(view64.getUint32(40, true)).toBe(WIN32_INPUT_TYPES.INPUT_KEYBOARD)
    expect(view64.getBigUint64(40 + 24, true)).toBe(expectedTag)
  })

  it('tracks held mouse buttons and modifiers (VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN) and releases them cleanly', async () => {
    const tagHex = '0x4f525355535f4355'
    const expectedTag = BigInt(tagHex)
    const controller = new AbortController()
    const mock = createMockWin32Backend({
      postMessageReturns: false,
      onSendInputs(_records, batchIndex) {
        // Batch 0 = modifier key-downs; Batch 1 = mouse button down; abort before interpolation finishes.
        if (batchIndex === 1) {
          controller.abort(new Error('person takeover'))
        }
      },
    })

    const driver = createWindowsHostScreenDriver(
      resolveConfig({ syntheticEventTag: tagHex }),
      { backend: mock.backend, sleep: async () => {} },
    )
    onTestFinished(() => driver.dispose())

    await expect(driver.dispatchInput(
      undefined,
      {
        kind: 'drag',
        fromX: 10,
        fromY: 10,
        toX: 80,
        toY: 60,
        mouseButton: 'left',
        modifiers: ['shift', 'control', 'option', 'command'],
        steps: 4,
        durationMs: 20,
        preferredTier: 3,
      },
      controller.signal,
    )).rejects.toThrow()

    const batchesBeforeRelease = mock.state.sendInputBatches.length
    const released = await driver.releaseHeldInputs()
    expect(released).toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [
        WIN32_VIRTUAL_KEYS.VK_SHIFT,
        WIN32_VIRTUAL_KEYS.VK_CONTROL,
        WIN32_VIRTUAL_KEYS.VK_MENU,
        WIN32_VIRTUAL_KEYS.VK_LWIN,
      ],
    })

    const releaseBatch = mock.state.sendInputBatches[batchesBeforeRelease]
    expect(releaseBatch).toBeDefined()
    expect(releaseBatch).toHaveLength(5)
    for (const rec of releaseBatch!) {
      expect(rec.dwExtraInfo).toBe(expectedTag)
    }
    const mouseUp = releaseBatch!.find(r => r.type === WIN32_INPUT_TYPES.INPUT_MOUSE)
    expect(mouseUp?.dwFlags).toBe(WIN32_MOUSEEVENTF.LEFTUP)
    const keyUps = releaseBatch!.filter(r => r.type === WIN32_INPUT_TYPES.INPUT_KEYBOARD)
    expect(keyUps.every(k => (k.dwFlags & WIN32_KEYEVENTF.KEYUP) !== 0)).toBe(true)
    expect(keyUps.map(k => k.wVk).sort((a, b) => a - b)).toEqual([
      WIN32_VIRTUAL_KEYS.VK_SHIFT,
      WIN32_VIRTUAL_KEYS.VK_CONTROL,
      WIN32_VIRTUAL_KEYS.VK_MENU,
      WIN32_VIRTUAL_KEYS.VK_LWIN,
    ])

    // Subsequent releaseHeldInputs is idempotent and dispatches no additional inputs.
    const secondRelease = await driver.releaseHeldInputs()
    expect(secondRelease).toEqual({ releasedButtons: [], releasedModifiers: [] })
    expect(mock.state.sendInputBatches).toHaveLength(batchesBeforeRelease + 1)
  })
})

describe('CU-4 WH_MOUSE_LL and WH_KEYBOARD_LL person-input monitor filtering', () => {
  it('ignores self-tagged injected events and forwards genuine person and untagged external events', async () => {
    const tagHex = '0x4f525355535f4355'
    const ourTag = BigInt(tagHex)
    const mock = createMockWin32Backend()
    const driver = createWindowsHostScreenDriver(resolveConfig({ syntheticEventTag: tagHex }), {
      backend: mock.backend,
    })
    onTestFinished(() => driver.dispose())

    // Prime monitor cache so DPI scaling (1.5x) applies to hook coordinates.
    await driver.listDisplays()

    const received: PersonInput[] = []
    const unsub = driver.subscribePersonInput((ev) => { received.push(ev) })
    const throwingUnsub = driver.subscribePersonInput(() => { throw new Error('listener boom') })
    try {
      expect(mock.state.hookListeners.size).toBe(1)

      // Self-tagged injected mouse & keyboard events MUST be ignored.
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_MOUSEMOVE,
        x: 90,
        y: 60,
        flags: LLMHF_INJECTED,
        dwExtraInfo: ourTag,
      })
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_LBUTTONDOWN,
        x: 90,
        y: 60,
        flags: LLMHF_LOWER_IL_INJECTED,
        dwExtraInfo: ourTag,
      })
      mock.emitHookEvent({
        kind: 'keyboard',
        message: WIN32_MESSAGES.WM_KEYDOWN,
        vkCode: WIN32_VIRTUAL_KEYS.VK_RETURN,
        flags: LLKHF_INJECTED,
        dwExtraInfo: ourTag,
      })
      mock.emitHookEvent({
        kind: 'keyboard',
        message: WIN32_MESSAGES.WM_KEYUP,
        vkCode: WIN32_VIRTUAL_KEYS.VK_RETURN,
        flags: LLKHF_LOWER_IL_INJECTED,
        dwExtraInfo: ourTag,
      })
      expect(received).toHaveLength(0)
      expect(driver.ignoredSyntheticEventCount).toBe(4)

      // Genuine person events (flags = 0, dwExtraInfo = 0n) pass through immediately with DPI-scaled logical coords.
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_MOUSEMOVE,
        x: 30,
        y: 45,
        flags: 0,
        dwExtraInfo: 0n,
      })
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_MOUSEMOVE,
        x: 60,
        y: 75,
        flags: 0,
        dwExtraInfo: 0n,
      })
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_LBUTTONDOWN,
        x: 60,
        y: 75,
        flags: 0,
        dwExtraInfo: 0n,
      })
      mock.emitHookEvent({
        kind: 'keyboard',
        message: WIN32_MESSAGES.WM_KEYDOWN,
        vkCode: WIN32_VIRTUAL_KEYS.VK_ESCAPE,
        flags: 0,
        dwExtraInfo: 0n,
      })

      // Untagged or differently-tagged external injected events (e.g. RDP / accessibility) MUST pass through.
      mock.emitHookEvent({
        kind: 'mouse',
        message: WIN32_MESSAGES.WM_RBUTTONDOWN,
        x: 75,
        y: 90,
        flags: LLMHF_INJECTED,
        dwExtraInfo: 0n,
      })
      mock.emitHookEvent({
        kind: 'keyboard',
        message: WIN32_MESSAGES.WM_KEYDOWN,
        vkCode: 0x41, // 'a'
        flags: LLKHF_INJECTED,
        dwExtraInfo: 0xdeadbeefn,
      })

      expect(received).toEqual([
        { kind: 'pointer-move', dx: 0, dy: 0, x: 20, y: 30 },
        { kind: 'pointer-move', dx: 20, dy: 20, x: 40, y: 50 },
        { kind: 'pointer-button', button: 'left', pressed: true, x: 40, y: 50 },
        { kind: 'key', key: 'Escape', pressed: true },
        { kind: 'pointer-button', button: 'right', pressed: true, x: 50, y: 60 },
        { kind: 'key', key: 'a', pressed: true },
      ])
    } finally {
      unsub()
      throwingUnsub()
    }
    expect(mock.state.hookListeners.size).toBe(0)
  })
})

describe('CU-4 UIA IsPassword secure-field detection and refusal', () => {
  it('flags IsPassword / PasswordBox in inspectTarget and refuses typeText and setValue with SECURE_FIELD_REFUSED', async () => {
    const displayId = DisplayId('win-display-1')
    const mock = createMockWin32Backend({
      monitors: [{
        id: displayId,
        hmonitor: 0x10001n,
        name: '\\\\.\\DISPLAY1',
        pixelBounds: { x: 0, y: 0, width: 300, height: 200 },
        dpiX: 96,
        dpiY: 96,
        primary: true,
      }],
      pointElements: [
        {
          rect: { x: 20, y: 20, width: 120, height: 30 },
          element: {
            hwnd: 0x2001n,
            pid: 9001,
            processName: 'CredentialManager',
            controlType: 'ControlType.Edit',
            name: 'Master Password',
            pixelBounds: { x: 20, y: 20, width: 120, height: 30 },
            isPassword: true,
            supportsValuePattern: true,
          },
        },
        {
          rect: { x: 20, y: 70, width: 120, height: 30 },
          element: {
            hwnd: 0x2001n,
            pid: 9001,
            processName: 'WinUIApp',
            controlType: 'PasswordBox',
            name: 'PIN',
            supportsValuePattern: true,
          },
        },
      ],
      focusedElement: {
        hwnd: 0x2001n,
        pid: 9001,
        processName: 'CredentialManager',
        controlType: 'ControlType.Edit',
        name: 'Master Password',
        isPassword: true,
      },
    })

    const driver = createWindowsHostScreenDriver(resolveConfig({}), { backend: mock.backend })
    onTestFinished(() => driver.dispose())

    const inspectedPassword = await driver.inspectTarget(40, 30, displayId)
    expect(inspectedPassword.isSecureField).toBe(true)
    expect(inspectedPassword.title).toBe('Master Password')

    const inspectedPasswordBox = await driver.inspectTarget(40, 80, displayId)
    expect(inspectedPasswordBox.isSecureField).toBe(true)

    await expect(driver.dispatchInput(displayId, { kind: 'typeText', text: 's3cr3t!' })).rejects.toMatchObject({
      name: 'HostScreenDriverError',
      code: 'SECURE_FIELD_REFUSED',
    })
    await expect(driver.dispatchInput(displayId, { kind: 'setValue', x: 40, y: 30, value: 's3cr3t!' })).rejects.toMatchObject({
      name: 'HostScreenDriverError',
      code: 'SECURE_FIELD_REFUSED',
    })
    await expect(driver.dispatchInput(displayId, { kind: 'setValue', x: 40, y: 80, value: '1234' })).rejects.toMatchObject({
      name: 'HostScreenDriverError',
      code: 'SECURE_FIELD_REFUSED',
    })

    expect(mock.state.uiaSetValueCalls).toHaveLength(0)
    expect(mock.state.postMessageCalls).toHaveLength(0)
    expect(mock.state.sendInputBatches).toHaveLength(0)
  })
})

describe('CU-4 UIPI elevated-window detection and refusal', () => {
  it('refuses input targeting elevated or higher-integrity windows with UIPI_ELEVATED_TARGET and allows matching elevation', async () => {
    const elevatedHwnd = 0x3001n
    const systemHwnd = 0x3002n
    const standardHwnd = 0x2001n

    const mock = createMockWin32Backend({
      processToken: { pid: 5000, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM },
      foregroundHwnd: elevatedHwnd,
      pointHwnd: elevatedHwnd,
      windowTokens: new Map<string, WindowsTokenElevation>([
        [hwndKey(standardHwnd), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(elevatedHwnd), { pid: 9002, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH }],
        [hwndKey(systemHwnd), { pid: 4, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.SYSTEM }],
      ]),
    })
    const driver = createWindowsHostScreenDriver(resolveConfig({}), { backend: mock.backend })
    onTestFinished(() => driver.dispose())

    // Standard Orsus -> Elevated Administrator target: blocked by UIPI.
    const assessment = await driver.assessTargetElevation(elevatedHwnd)
    expect(assessment.blockedByUipi).toBe(true)
    expect(assessment.targetElevated).toBe(true)
    expect(assessment.processElevated).toBe(false)
    expect(assessment.reason).toContain('take over')

    await expect(driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })).rejects.toMatchObject({
      name: 'HostScreenDriverError',
      code: 'TARGET_ELEVATED',
    })
    try {
      await driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })
    } catch (error) {
      expect((error as Error).message).toContain('UIPI_ELEVATED_TARGET')
      expect((error as Error).message).toContain('take over')
    }
    expect(mock.state.postMessageCalls).toHaveLength(0)
    expect(mock.state.sendInputBatches).toHaveLength(0)

    // Elevated Orsus -> High integrity target: allowed!
    mock.state.processToken = { pid: 5000, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH }
    const matchingAssessment = await driver.assessTargetElevation(elevatedHwnd)
    expect(matchingAssessment.blockedByUipi).toBe(false)
    const allowedReceipt = await driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })
    expect(allowedReceipt.dispatched).toBe(true)

    // Elevated Orsus (High) -> SYSTEM integrity target: still blocked by UIPI integrity check.
    mock.state.foregroundHwnd = systemHwnd
    mock.state.pointHwnd = systemHwnd
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })).rejects.toMatchObject({
      code: 'TARGET_ELEVATED',
    })

    // Access-denied token inspection (Protected Process) fails closed as UIPI-blocked.
    const protectedCheck = assessWindowsElevation(
      { pid: 5000, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH },
      { pid: 888, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH, accessDenied: true },
      0x9999n,
    )
    expect(protectedCheck.blockedByUipi).toBe(true)
  })
})

describe('CU-4 WM_DISPLAYCHANGE and WM_DPICHANGED display topology notifications', () => {
  it('emits DisplayChangeEvent on WM_DISPLAYCHANGE and WM_DPICHANGED and invalidates cached frames', async () => {
    const mock = createMockWin32Backend()
    const driver = createWindowsHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      backend: mock.backend,
    })
    onTestFinished(() => driver.dispose())

    // Capture a frame to populate the cache.
    await driver.captureDisplay()

    const events: DisplayChangeEvent[] = []
    const unsub = driver.subscribeDisplayChanges((ev) => { events.push(ev) })
    try {
      const updatedMonitors: WindowsMonitorInfo[] = [
        {
          id: DisplayId('win-display-1'),
          hmonitor: 0x10001n,
          name: '\\\\.\\DISPLAY1',
          pixelBounds: { x: 0, y: 0, width: 1920, height: 1080 },
          dpiX: 96,
          dpiY: 96,
          primary: true,
        },
        {
          id: DisplayId('win-display-2'),
          hmonitor: 0x10002n,
          name: '\\\\.\\DISPLAY2',
          pixelBounds: { x: 1920, y: 0, width: 3840, height: 2160 },
          dpiX: 192,
          dpiY: 192,
          primary: false,
        },
      ]
      mock.state.monitors = updatedMonitors
      mock.emitDisplayNotification({
        message: WIN32_MESSAGES.WM_DISPLAYCHANGE,
        monitors: updatedMonitors,
        changedAt: 1_700_000_001_000,
      })

      expect(events).toHaveLength(1)
      expect(events[0]?.count).toBe(1)
      expect(events[0]?.displays).toHaveLength(2)
      expect(events[0]?.displays[1]).toMatchObject({
        id: DisplayId('win-display-2'),
        scaleFactor: 2,
        bounds: { x: 960, y: 0, width: 1920, height: 1080 },
        primary: false,
      })

      // Cached frame was invalidated on WM_DISPLAYCHANGE.
      await expect(driver.cropLastFrame(undefined, { x: 0, y: 0, width: 10, height: 10 })).rejects.toMatchObject({
        code: 'FRAME_NOT_CACHED',
      })

      // displayUnderPointer selects the second monitor when cursor is on its physical pixel bounds.
      mock.state.cursor = { x: 2500, y: 500 }
      expect((await driver.displayUnderPointer())?.id).toBe(DisplayId('win-display-2'))

      // WM_DPICHANGED without inline monitors triggers async re-enumeration.
      mock.state.monitors = [
        {
          id: DisplayId('win-display-1'),
          hmonitor: 0x10001n,
          name: '\\\\.\\DISPLAY1',
          pixelBounds: { x: 0, y: 0, width: 2880, height: 1620 },
          dpiX: 144,
          dpiY: 144,
          primary: true,
        },
      ]
      mock.emitDisplayNotification({
        message: WIN32_MESSAGES.WM_DPICHANGED,
        changedAt: 1_700_000_002_000,
      })
      await new Promise(resolve => setTimeout(resolve, 10))

      expect(events).toHaveLength(2)
      expect(events[1]?.count).toBe(2)
      expect(events[1]?.displays[0]?.scaleFactor).toBe(1.5)
    } finally {
      unsub()
    }
    expect(mock.state.displayListeners.size).toBe(0)
  })
})

describe('CU-4 live Win32 koffi backend bindings and edge cases', () => {
  it('exercises live Win32 FFI bindings through an injected fake koffi module (x64 and x86)', async () => {
    const boundCalls: Array<{ dll: string; sig: string; args: readonly unknown[] }> = []
    let tokenOpenFails = false
    let openProcessFails = false
    let desktopOpenReturns = 123
    let foreground = 0x4001n

    const makeLib = (dll: string): KoffiLibrary => ({
      func(sig: string) {
        return (...args: readonly unknown[]) => {
          boundCalls.push({ dll, sig, args })
          if (sig.includes('SetThreadDpiAwarenessContext')) return -2
          if (sig.includes('EnumWindows')) return 1
          if (sig.includes('IsWindow(')) return 1
          if (sig.includes('SetWindowDisplayAffinity')) return true
          if (sig.includes('GetWindowDisplayAffinity')) {
            const out = args[1] as number[]
            out[0] = WDA_NONE
            return true
          }
          if (sig.includes('PostMessageW')) return true
          if (sig.includes('SendInput')) return args[0]
          if (sig.includes('GetForegroundWindow')) return foreground
          if (sig.includes('GetCursorPos')) {
            const pt = args[0] as Int32Array
            pt[0] = 320
            pt[1] = 240
            return true
          }
          if (sig.includes('ScreenToClient')) {
            const pt = args[1] as Int32Array
            pt[0] = (pt[0] ?? 0) - 10
            pt[1] = (pt[1] ?? 0) - 20
            return true
          }
          if (sig.includes('GetWindowThreadProcessId')) {
            const out = args[1] as number[]
            out[0] = 7777
            return 1
          }
          if (sig.includes('OpenInputDesktop')) return desktopOpenReturns
          if (sig.includes('CloseDesktop')) return true
          if (sig.includes('GetCurrentProcess')) return 0x5000
          if (sig.includes('OpenProcess(')) return openProcessFails ? 0 : 0x5001
          if (sig.includes('CloseHandle')) return true
          if (sig.includes('OpenProcessToken')) {
            if (tokenOpenFails) return false
            const out = args[2] as number[]
            out[0] = 0x6001
            return true
          }
          if (sig.includes('GetTokenInformation')) {
            const infoClass = args[1] as number
            const buf = args[2] as Uint8Array
            const lenOut = args[4] as number[]
            if (infoClass === 20) {
              new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setUint32(0, 1, true)
              lenOut[0] = 4
              return true
            }
            if (infoClass === 25) {
              const sid = new DataView(buf.buffer, buf.byteOffset)
              sid.setBigUint64(0, 0x4010n, true)
              buf.set([1, 1, 0, 0, 0, 0, 0, 16], 16)
              sid.setUint32(24, WIN32_INTEGRITY_LEVELS.HIGH, true)
              lenOut[0] = 32
              return true
            }
            return false
          }
          return 0
        }
      },
    })

    const fakeKoffi: KoffiModule = {
      ...fakeCallbacks().ffi,
      proto: (_, result, args) => ({ result, args }),
      address: () => 0x4000n,
      decode: () => null,
      call: () => 0,
      load(dllName: string) {
        return makeLib(dllName)
      },
    }

    const live = createLiveWin32Backend({
      platform: 'win32',
      osRelease: '10.0.22631',
      pointerSize: 8,
      loadKoffi: async () => fakeKoffi,
    })

    expect(await live.getCursorPosition()).toEqual({ x: 320, y: 240 })
    expect(await live.getWindowDisplayAffinity(0x4001n)).toBe(WDA_NONE)
    expect(await live.setWindowDisplayAffinity(0x4001n, WDA_EXCLUDEFROMCAPTURE)).toBe(true)
    expect(await live.getForegroundWindow()).toBe(0x4001n)
    expect(await live.screenToClient(0x4001n, 110, 120)).toEqual({ x: 100, y: 100 })
    expect(await live.listWindows()).toEqual([])
    expect(await live.inspectElementAtPoint(10, 10)).toBeUndefined()
    expect(await live.getFocusedElement()).toBeUndefined()
    expect(await live.windowFromPoint(10, 10)).toBeUndefined()
    expect(await live.uiaInvokeAtPoint(10, 10)).toBe(false)
    expect(await live.uiaSetValue({ x: 10, y: 10 }, 'v')).toBe(false)
    expect(await live.postWindowMessages(0x4001n, [{ msg: WIN32_MESSAGES.WM_CHAR, wParam: 65, lParam: 0 }])).toBe(true)
    expect(await live.sendInputs([])).toBe(0)
    expect(await live.sendInputs([{
      type: WIN32_INPUT_TYPES.INPUT_KEYBOARD,
      wVk: WIN32_VIRTUAL_KEYS.VK_RETURN,
      wScan: 0,
      dwFlags: 0,
      time: 0,
      dwExtraInfo: 0x4f525355535f4355n,
    }])).toBe(1)

    expect(await live.isSessionLocked()).toBe(false)
    desktopOpenReturns = 0
    expect(await live.isSessionLocked()).toBe(false)
    foreground = 0n
    expect(await live.isSessionLocked()).toBe(true)
    foreground = 0x4001n

    expect(await live.getCurrentProcessToken()).toMatchObject({
      elevated: true,
      integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH,
    })
    expect(await live.getWindowProcessToken(0x4001n)).toMatchObject({
      pid: 7777,
      elevated: true,
      integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH,
    })

    // Access-denied paths fail closed as elevated/accessDenied.
    tokenOpenFails = true
    expect(await live.getWindowProcessToken(0x4001n)).toMatchObject({ accessDenied: true, elevated: true })
    openProcessFails = true
    expect(await live.getWindowProcessToken(0x4001n)).toMatchObject({ accessDenied: true, elevated: true })

    await expect(live.enumerateMonitors()).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })
    await expect(live.captureMonitorFrame(0x10001n)).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })

    const unsubHook = live.subscribeLowLevelInputHooks(() => {})
    const unsubDisp = live.subscribeDisplayNotifications(() => {})
    unsubHook()
    unsubDisp()
    await live.dispose?.()

    // 32-bit SendInput binary ABI encoding (28-byte INPUT struct).
    const encoded32 = encodeWin32SendInputBuffer([
      {
        type: WIN32_INPUT_TYPES.INPUT_MOUSE,
        dx: 100,
        dy: 200,
        mouseData: 0,
        dwFlags: WIN32_MOUSEEVENTF.LEFTDOWN,
        time: 0,
        dwExtraInfo: 0x12345678n,
      },
      {
        type: WIN32_INPUT_TYPES.INPUT_KEYBOARD,
        wVk: WIN32_VIRTUAL_KEYS.VK_ESCAPE,
        wScan: 0,
        dwFlags: WIN32_KEYEVENTF.KEYUP,
        time: 0,
        dwExtraInfo: 0x12345678n,
      },
    ], 4)
    expect(encoded32.structSize).toBe(28)
    const view32 = new DataView(encoded32.buffer.buffer)
    expect(view32.getUint32(24, true)).toBe(0x12345678)
    expect(view32.getUint32(28 + 16, true)).toBe(0x12345678)
  })

  it('covers pure Win32 helper mappings, frame encodings, Tier 2/3 actions, restart, and dispose cleanup', async () => {
    expect(isWindowsCaptureExclusionSupported({ major: 11, minor: 0, build: 1 })).toBe(true)
    expect(isWindowsCaptureExclusionSupported({ major: 6, minor: 3, build: 9600 })).toBe(false)
    expect(modifierToWin32VirtualKey('shift')).toBe(WIN32_VIRTUAL_KEYS.VK_SHIFT)
    expect(modifierToWin32VirtualKey('control')).toBe(WIN32_VIRTUAL_KEYS.VK_CONTROL)
    expect(modifierToWin32VirtualKey('option')).toBe(WIN32_VIRTUAL_KEYS.VK_MENU)
    expect(modifierToWin32VirtualKey('command')).toBe(WIN32_VIRTUAL_KEYS.VK_LWIN)
    expect(modifierToWin32VirtualKey('fn')).toBeUndefined()
    expect(keyNameToWin32VirtualKey('Return')).toBe(WIN32_VIRTUAL_KEYS.VK_RETURN)
    expect(keyNameToWin32VirtualKey('5')).toBe(0x35)
    expect(keyNameToWin32VirtualKey('z')).toBe(0x5a)
    expect(keyNameToWin32VirtualKey('€')).toBeUndefined()
    expect(win32VirtualKeyToKeyName(WIN32_VIRTUAL_KEYS.VK_ESCAPE)).toBe('Escape')
    expect(win32VirtualKeyToKeyName(0x37)).toBe('7')
    expect(win32VirtualKeyToKeyName(0x42)).toBe('b')
    expect(win32VirtualKeyToKeyName(0xff)).toBe('VK_0xff')

    expect(() => monitorToDisplayInfo({
      id: DisplayId('bad-dpi'),
      hmonitor: 1n,
      name: 'Bad',
      pixelBounds: { x: 0, y: 0, width: 100, height: 100 },
      dpiX: 0,
      dpiY: 96,
      primary: true,
    })).toThrow(HostScreenDriverError)
    expect(() => monitorToDisplayInfo({
      id: DisplayId('bad-bounds'),
      hmonitor: 1n,
      name: 'Bad',
      pixelBounds: { x: 0, y: 0, width: 0, height: 100 },
      dpiX: 96,
      dpiY: 96,
      primary: true,
    })).toThrow(HostScreenDriverError)

    const pngBuf = await sharp({
      create: { width: 40, height: 30, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    }).png().toBuffer()

    let captureMode: 'encoded-png' | 'raw-rgba' = 'encoded-png'
    const mock = createMockWin32Backend({
      frameFactory: async () => {
        if (captureMode === 'encoded-png') {
          return {
            encoding: 'encoded',
            bytes: new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength),
            mimeType: 'image/png',
            pixelWidth: 40,
            pixelHeight: 30,
          }
        }
        return {
          encoding: 'raw-rgba',
          bytes: new Uint8Array(40 * 30 * 4).fill(255),
          pixelWidth: 40,
          pixelHeight: 30,
        }
      },
    })

    const driver = new WindowsHostScreenDriver(
      resolveConfig({ captureFormat: 'png', textEventIntervalMs: 1 }),
      mock.backend,
      {
        resolveOrsusHwnds: () => [0x1099n],
        sleep: async () => {},
      },
    )

    // Capture encoded PNG pass-through, re-encode WebP, and raw-rgba path.
    const pngCap = await driver.captureDisplay({ format: 'png' })
    expect(pngCap.mimeType).toBe('image/png')
    const webpCap = await driver.captureDisplay({ format: 'webp' })
    expect(webpCap.mimeType).toBe('image/webp')
    captureMode = 'raw-rgba'
    const rgbaCap = await driver.captureDisplay({ format: 'png' })
    expect(rgbaCap.pixelWidth).toBe(40)

    // Inspect bare desktop (no UIA element).
    const bare = await driver.inspectTarget(5, 5)
    expect(bare.isSecureField).toBe(false)

    // Tier 2 scroll, hover, drag, typeText (non-empty and empty), pressKey.
    expect((await driver.dispatchInput(undefined, { kind: 'scroll', x: 20, y: 20, deltaLinesX: 1, deltaLinesY: -2 })).tier).toBe(2)
    expect((await driver.dispatchInput(undefined, { kind: 'hover', x: 20, y: 20 })).tier).toBe(2)
    expect((await driver.dispatchInput(undefined, { kind: 'drag', fromX: 10, fromY: 10, toX: 30, toY: 30, mouseButton: 'right' })).tier).toBe(2)
    expect((await driver.dispatchInput(undefined, { kind: 'typeText', text: 'ab' })).tier).toBe(2)
    expect((await driver.dispatchInput(undefined, { kind: 'typeText', text: '' })).tier).toBe(2)
    expect((await driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Tab' })).tier).toBe(2)

    mock.state.pointElements = [{
      rect: { x: 0, y: 0, width: 60, height: 60 },
      element: { hwnd: 0x2001n, pid: 9001, isPassword: false },
    }]
    // Tier 3 scroll, hover, middle click, setValue (with coords, empty value), pressKey (unicode fallback), paced typeText.
    mock.state.postMessageReturns = false
    expect((await driver.dispatchInput(undefined, { kind: 'scroll', x: 20, y: 20, deltaLinesX: 1, deltaLinesY: -1, preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'hover', x: 20, y: 20, preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'click', x: 20, y: 20, mouseButton: 'middle', preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'setValue', x: 20, y: 20, value: 'hello', preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'setValue', value: '', preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'pressKey', key: '€', preferredTier: 3 })).tier).toBe(3)
    expect((await driver.dispatchInput(undefined, { kind: 'typeText', text: 'xy', preferredTier: 3 })).tier).toBe(3)

    // Hook events: left/right/middle up/down, syskeydown/up, unknown messages.
    const hookEvents: PersonInput[] = []
    const unsub = driver.subscribePersonInput((ev) => { hookEvents.push(ev) })
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_LBUTTONUP, x: 15, y: 15, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_RBUTTONUP, x: 15, y: 15, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MBUTTONDOWN, x: 15, y: 15, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MBUTTONUP, x: 15, y: 15, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MOUSEWHEEL, x: 15, y: 15, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'keyboard', message: WIN32_MESSAGES.WM_SYSKEYDOWN, vkCode: WIN32_VIRTUAL_KEYS.VK_MENU, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'keyboard', message: WIN32_MESSAGES.WM_SYSKEYUP, vkCode: WIN32_VIRTUAL_KEYS.VK_MENU, flags: 0, dwExtraInfo: 0n })
    mock.emitHookEvent({ kind: 'keyboard', message: 0x9999, vkCode: 0x41, flags: 0, dwExtraInfo: 0n })
    expect(hookEvents).toHaveLength(6)
    unsub()

    // Restart clears cache and re-lists displays; unknown displayId throws DISPLAY_NOT_FOUND.
    await driver.restart()
    await expect(driver.cropLastFrame(undefined, { x: 0, y: 0, width: 10, height: 10 })).rejects.toMatchObject({
      code: 'FRAME_NOT_CACHED',
    })
    await expect(driver.inspectTarget(0, 0, DisplayId('missing-display'))).rejects.toMatchObject({
      code: 'DISPLAY_NOT_FOUND',
    })

    // Idempotent dispose and post-dispose rejection.
    await driver.dispose()
    await driver.dispose()
    await expect(driver.listDisplays()).rejects.toMatchObject({ code: 'HELPER_CRASHED' })
  })

  it('routes subsequent typeText and pressKey to the agent-targeted background HWND even when the person switches foreground windows', async () => {
    const agentHwnd = 0x5001n
    const userHwnd = 0x9009n
    const mock = createMockWin32Backend({
      foregroundHwnd: userHwnd,
      pointHwnd: agentHwnd,
      uiaInvokeReturns: false,
      uiaSetValueReturns: false,
      windowClientOrigins: new Map([
        [hwndKey(agentHwnd), { x: 0, y: 0 }],
        [hwndKey(userHwnd), { x: 0, y: 0 }],
      ]),
      windowTokens: new Map([
        [hwndKey(agentHwnd), { pid: 5001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(userHwnd), { pid: 9009, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
      ]),
      pointElements: [
        {
          rect: { x: 10, y: 10, width: 200, height: 200 },
          element: {
            hwnd: agentHwnd,
            pid: 5001,
            processName: 'AgentApp.exe',
            controlType: 'Edit',
            name: 'Agent Notes',
          },
        },
      ],
    })
    const driver = new WindowsHostScreenDriver(
      resolveConfig({ personInputPolicy: 'coexist', preserveUserFocus: true }),
      mock.backend,
      { sleep: async () => {} },
    )
    onTestFinished(() => driver.dispose())

    // Agent clicks into its target window (Tier 2 PostMessageW); user keeps another foreground window active.
    const clickReceipt = await driver.dispatchInput(undefined, { kind: 'click', x: 40, y: 40 })
    expect(clickReceipt.tier).toBe(2)

    // Subsequent typeText & pressKey target agentHwnd (0x5001n), NOT userHwnd (0x9009n).
    const typeReceipt = await driver.dispatchInput(undefined, { kind: 'typeText', text: 'OK' })
    const keyReceipt = await driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })
    expect(typeReceipt.tier).toBe(2)
    expect(keyReceipt.tier).toBe(2)
    expect(mock.state.postMessageCalls.length).toBeGreaterThanOrEqual(3)
    expect(mock.state.postMessageCalls.every(c => c.hwnd === agentHwnd)).toBe(true)
    expect(mock.state.sendInputBatches).toHaveLength(0)
  })
})

describe('clicks that arrive', () => {
  const agent = 0x2001n
  const person = 0x9009n
  const monitor: WindowsMonitorInfo = {
    id: DisplayId('win-display-1'), hmonitor: 0x10001n, name: 'DISPLAY1',
    pixelBounds: { x: 0, y: 0, width: 150, height: 120 }, dpiX: 96, dpiY: 96, primary: true,
  }
  const window = (hwnd: WindowsHwnd, pid: number, bounds: { x: number; y: number; width: number; height: number }) =>
    screenWindow(hwnd, pid, { bounds })

  function setup(overrides: Partial<MockWin32BackendState> = {}) {
    const mock = createMockWin32Backend({
      monitors: [monitor],
      classNames: new Map([[hwndKey(agent), 'Chrome_RenderWidgetHostHWND']]),
      windowTokens: new Map([
        [hwndKey(agent), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(person), { pid: 9009, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
      ]),
      pointElements: [{ rect: { x: 0, y: 0, width: 150, height: 120 }, element: { hwnd: agent, pid: 9001, isPassword: false } }],
      ...overrides,
    })
    const config = resolveConfig({ textEventIntervalMs: 0 })
    const driver = createWindowsHostScreenDriver(config, { backend: mock.backend, sleep: async () => {} })
    onTestFinished(() => driver.dispose())
    return { ...mock, driver }
  }

  it('gives a browser window real input for click, wheel, drag, typing and shortcuts', async () => {
    const { driver, state } = setup()
    const actions = [
      { kind: 'click', x: 10, y: 10 },
      { kind: 'scroll', x: 10, y: 10, deltaLinesX: 0, deltaLinesY: 1 },
      { kind: 'drag', fromX: 10, fromY: 10, toX: 20, toY: 20 },
      { kind: 'typeText', text: 'a' },
      { kind: 'pressKey', key: 'Return' },
    ] as const
    for (const action of actions) expect((await driver.dispatchInput(undefined, action)).tier).toBe(3)
    expect(state.postMessageCalls).toHaveLength(0)
    expect(state.foregroundRequests).toEqual([])
  })

  it('brings the wanted window to the front before it types', async () => {
    const { driver, state } = setup({ foregroundHwnd: person, focusedElement: { hwnd: agent, pid: 9001, isPassword: false } })
    await driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })
    expect(state.foregroundRequests).toEqual([agent])
  })

  it('types nothing when Windows refuses to bring the window to the front', async () => {
    const { driver, state } = setup({
      foregroundHwnd: person, grantsForeground: false, focusedElement: { hwnd: agent, pid: 9001, isPassword: false },
    })
    await expect(driver.dispatchInput(undefined, { kind: 'typeText', text: 'secret' }))
      .rejects.toMatchObject({ code: 'FOCUS_MOVED', message: expect.stringContaining('did not let Orsus') as string })
    // Only the key without a meaning that asks for the foreground went out.
    expect(state.sendInputBatches.flat()).toHaveLength(1)
  })

  it('clicks nowhere when another window has come over the point', async () => {
    const { driver, backend, state } = setup({ foregroundHwnd: person, grantsForeground: false })
    let looks = 0
    backend.windowFromPoint = async () => (looks++ === 0 ? agent : person)
    await expect(driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 }))
      .rejects.toMatchObject({ code: 'WINDOW_CHANGED' })
    expect(state.sendInputBatches.flat().every(record => record.type === WIN32_INPUT_TYPES.INPUT_KEYBOARD)).toBe(true)
  })

  it('puts the person\'s window back in front only where that does not hide the result', async () => {
    const apart = setup({
      foregroundHwnd: person,
      screenWindows: [
        window(agent, 9001, { x: 0, y: 0, width: 50, height: 50 }), window(person, 9009, { x: 60, y: 0, width: 50, height: 50 }),
      ],
    })
    await apart.driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })
    expect(apart.state.foregroundRequests).toEqual([agent, person])

    const over = setup({
      foregroundHwnd: person,
      screenWindows: [
        window(agent, 9001, { x: 0, y: 0, width: 50, height: 50 }), window(person, 9009, { x: 20, y: 0, width: 50, height: 50 }),
      ],
    })
    await over.driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })
    expect(over.state.foregroundRequests).toEqual([agent])
  })

  it('says when an action changed nothing, and does not repeat it', async () => {
    let shade = 0
    const { driver, state } = setup({
      screenWindows: [window(agent, 9001, { x: 0, y: 0, width: 50, height: 50 })],
      frameFactory: async () => createSolidBgraFrame(150, 120, { r: shade, g: 0, b: 0 }),
    })
    const still = await driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })
    expect(still.note).toBe('The window shows no change after this action.')
    const sent = state.sendInputBatches.length
    state.onSendInputs = () => { shade = 200 }
    expect((await driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 10 })).note).toBeUndefined()
    expect(state.sendInputBatches).toHaveLength(sent * 2)
  })
})

function nativeFixture(width: 4 | 8 = 8) {
  const calls: string[] = []
  const released: number[] = []
  const invoked: unknown[][] = []
  const strings: string[] = []
  const protos: unknown[] = []
  const freed: unknown[] = []
  const status = {
    dpi: 144, windowDpi: 144, activity: 11, fail: '', password: false, unavailable: false, partialMessage: false, layoutLoop: false,
    owner: 5000, previousAffinity: WDA_EXCLUDEFROMCAPTURE, inputOpen: true,
    /** `WTSINFOEXW` session flags; -1 is what Windows reports when it cannot say. */
    sessionFlags: 1, sessionState: 0, ownEventTickLags: 0, adapters: ['DISPLAY2'], brokenAdapters: [] as string[],
    missingLibraries: [] as string[],
    windows: [777] as number[], vanished: [] as number[], tick: 1000,
  }
  const callbacks = fakeCallbacks()
  const putPointer = (out: unknown, value: number) => {
    if (!Buffer.isBuffer(out)) throw new TypeError('Expected a pointer output slot.')
    expect(out.length).toBe(width)
    if (width === 8) out.writeBigUInt64LE(BigInt(value))
    else out.writeUInt32LE(value)
    return 0
  }
  const ffi: KoffiModule = {
    ...callbacks.ffi,
    proto(convention, result, args) {
      expect(convention).toBe('__stdcall')
      protos.push(args)
      return { result, args }
    },
    address: () => 0x4000n,
    decode(ptr, offset, type) {
      if (type === 'str16') return 'Send'
      if (ptr === 'wts') return offset === 0 ? 1 : offset === 12 ? status.sessionState : status.sessionFlags
      return Number(ptr) + offset
    },
    call(method, _type, self, ...args) {
      const slot = (Number(method) - Number(self)) / width
      if (slot === 2) {
        released.push(Number(self))
        return 1
      }
      if (self === 100n && slot === 7) {
        expect(args[0]).toBe((1n << 32n) | 0xfffffffen)
        return putPointer(args[1], 200)
      }
      if (self === 100n && slot === 8) return putPointer(args[0], 200)
      if (self === 200n) {
        if (slot === 14) return putPointer(args[2], Number(args[0]))
        const output = args[0] as Buffer
        if (slot === 20) output.writeUInt32LE(status.owner)
        else if (slot === 35) {
          if (status.fail === 'IsPassword') return -1
          output.writeInt32LE(status.password ? 1 : 0)
        } else if (slot === 36) return putPointer(output, 777)
        else if (slot === 43) {
          output.writeInt32LE(-2, 0)
          output.writeInt32LE(2, 12)
        } else return -1
        return 0
      }
      // The control view: automation -> walker 300; window 400 holds one button 500.
      if (self === 100n && slot === 14) return putPointer(args[0], 300)
      if (self === 100n && slot === 6) return putPointer(args[1], 400)
      if (self === 300n) return putPointer(args[1], slot === 4 && args[0] === 400n ? 500 : 0)
      if (self === 400n || self === 500n) {
        const output = args[0] as Buffer
        if (slot === 38) output.writeInt32LE(0)
        else if (slot === 43) {
          output.writeInt32LE(-2, 0)
          output.writeInt32LE(2, 12)
        } else if (slot === 21) output.writeInt32LE(self === 500n ? 50000 : 50032)
        else if (slot === 23) return putPointer(output, self === 500n ? 900 : 0)
        return 0
      }
      if (slot !== 3) throw new Error('Unexpected UI Automation vtable slot')
      invoked.push([self, ...args])
      return status.fail === 'Invoke' ? -1 : 0
    },
    load(library) {
      if (status.missingLibraries.includes(library)) throw new Error(`cannot load ${library}`)
      return {
        func(sig) {
          const name = sig.match(/__stdcall (\w+)\(/)?.[1] ?? ''
          return (...args) => {
            calls.push(name)
            if (status.fail === name) return 0
            switch (name) {
              case 'SetThreadDpiAwarenessContext': return -3
              case 'EnumDisplayDevicesW': {
                const adapter = status.adapters[args[1] as number]
                if (adapter === undefined) return 0
                const device = args[2] as Buffer
                expect(device.readUInt32LE()).toBe(840)
                device.fill(0, 4, 68)
                device.write(adapter, 4, 'utf16le')
                device.writeUInt32LE(1, 324)
                return 1
              }
              case 'EnumDisplaySettingsW': {
                if (status.brokenAdapters.includes(args[0] as string)) return 0
                const mode = args[2] as Buffer
                expect(mode.readUInt16LE(68)).toBe(220)
                mode.writeInt32LE(-2, 76)
                return 1
              }
              case 'MonitorFromPoint':
                expect(args[0]).toBe(0xfffffffen)
                return 42
              case 'GetMonitorInfoW': {
                const info = args[1] as Buffer
                expect(info.readUInt32LE()).toBe(104)
                info.writeInt32LE(-2, 4)
                info.writeInt32LE(2, 16)
                info.writeUInt32LE(1, 36)
                info.write('DISPLAY2', 40, 'utf16le')
                return 1
              }
              case 'GetDpiForMonitor': {
                const dx = args[2] as number[]
                const dy = args[3] as number[]
                dx[0] = status.dpi
                dy[0] = status.dpi
                return 0
              }
              case 'GetDC': return 10
              case 'CreateCompatibleDC': return 11
              case 'CreateCompatibleBitmap': return 12
              case 'SelectObject': return args[1] === 12 ? 13 : 12
              case 'BitBlt':
                expect(args).toEqual([11, 0, 0, 2, 2, 10, -2, 0, 0x40cc0020])
                return 1
              case 'GetDIBits': {
                const header = args[5] as Buffer
                expect(header.readInt32LE(8)).toBe(-2)
                expect(header.readUInt16LE(14)).toBe(32)
                const pixels = args[4] as Buffer
                pixels.set([3, 2, 1, 0])
                return 2
              }
              case 'WindowFromPoint': return 777
              case 'EnumDisplayMonitors': {
                callbacks.invoke(args[2], 42, 0, null, 0)
                return 1
              }
              case 'EnumWindows': {
                for (const hwnd of status.windows) callbacks.invoke(args[0], hwnd, 0)
                return 1
              }
              case 'SysAllocString': {
                strings.push(args[0] as string)
                return BigInt(7000 + strings.length)
              }
              case 'SysFreeString':
                freed.push(args[0])
                return undefined
              case 'GetWindowRect': {
                if (status.vanished.includes(args[0] as number)) return 0
                const rect = args[1] as Buffer
                rect.writeInt32LE(-2, 0)
                rect.writeInt32LE(0, 8)
                rect.writeInt32LE(2, 12)
                return 1
              }
              case 'IsIconic': return 0
              case 'GetWindowLongW': return 0
              case 'GetDpiForSystem': return 120
              case 'GetDpiForWindow': return status.windowDpi
              case 'GetTickCount': return status.tick
              case 'WTSQuerySessionInformationW': {
                (args[3] as unknown[])[0] = 'wts';
                (args[4] as number[])[0] = 2000
                return 1
              }
              case 'GetClassNameW': return (args[1] as Buffer).write('Edit', 'utf16le') / 2
              case 'GetAncestor': return 888
              case 'GetWindowThreadProcessId': {
                const pid = args[1] as number[]
                pid[0] = status.owner
                return 7
              }
              case 'GetWindowDisplayAffinity': {
                const affinity = args[1] as number[]
                affinity[0] = status.previousAffinity
                return 1
              }
              case 'QueryFullProcessImageNameW': {
                const path = args[2] as Buffer
                const chars = args[3] as number[]
                chars[0] = path.write('C:\\Test\\Notes.exe', 0, 'utf16le') / 2
                return 1
              }
              case 'OpenInputDesktop': return status.inputOpen ? 8 : 0
              case 'CoInitializeEx': return 0
              case 'CoCreateInstance': return status.unavailable ? -1 : putPointer(args[4], 100)
              case 'GetLastInputInfo': {
                const info = args[0] as Uint32Array
                expect(info[0]).toBe(8)
                info[1] = status.activity
                return 1
              }
              case 'SendInput':
                status.tick += 16
                status.activity = status.tick + status.ownEventTickLags
                return args[0]
              case 'PostMessageW': return status.partialMessage && args[2] === 2 ? 0 : 1
              default: return 1
            }
          }
        },
      }
    },
  }
  const live = createLiveWin32Backend({
    platform: 'win32', osRelease: '10.0.22631', pointerSize: width,
    loadKoffi: async () => ffi, pollIntervalMs: 20, displayPollIntervalMs: 100,
  })
  onTestFinished(() => live.dispose?.())
  return { live, status, calls, released, invoked, strings, freed, protos }
}

describe('Win32 desktop integration with simulated DLL exports', () => {
  it('enumerates a scaled monitor to the left of the primary and captures opaque top-down pixels', async () => {
    const { live, calls, status } = nativeFixture()
    expect(live.fullDisplayAvailable).toBe(true)
    expect(await live.enumerateMonitors()).toMatchObject([{
      id: 'DISPLAY2', hmonitor: 42, pixelBounds: { x: -2, y: 0, width: 2, height: 2 }, dpiX: 144, dpiY: 144,
    }])
    expect(await live.windowFromPoint(-2, 1)).toBe(777)
    expect(await live.listWindows()).toMatchObject([{ pid: 5000, hwnd: 777, bounds: { x: -2, y: 0, width: 2, height: 2 } }])
    const driver = createWindowsHostScreenDriver(resolveConfig({ captureFormat: 'png', orsusProcessPids: [5000] }), { backend: live })
    onTestFinished(() => driver.dispose())
    const frame = await driver.captureDisplay({ excludedPids: [] })
    expect(frame.excludedWindowCount).toBe(1)
    expect(calls).not.toContain('SetWindowDisplayAffinity')
    expect([...(await sharp(frame.bytes).raw().toBuffer()).subarray(0, 4)]).toEqual([1, 2, 3, 255])
    const release = calls.indexOf('DeleteDC')
    expect(calls.slice(release, release + 4)).toEqual(['DeleteDC', 'DeleteObject', 'ReleaseDC', 'SetThreadDpiAwarenessContext'])
    status.previousAffinity = WDA_NONE
    status.fail = 'SetWindowDisplayAffinity'
    const painted = await driver.captureDisplay()
    expect([...(await sharp(painted.bytes).raw().toBuffer()).subarray(0, 3)]).toEqual([128, 128, 128])
  })

  it('takes pictures when UI Automation and the session service cannot be bound', async () => {
    const { live, status } = nativeFixture()
    status.missingLibraries = ['ole32.dll', 'oleaut32.dll', 'wtsapi32.dll', 'dwmapi.dll', 'shcore.dll']
    await expect(live.captureMonitorFrame(42)).resolves.toMatchObject({ pixelWidth: 2 })
    expect(await live.probeAccess?.()).toMatchObject({ screenRecording: true, accessibility: false })
    expect(await live.inspectElementAtPoint(-2, 1)).toBeUndefined()
    expect(await live.isSessionLocked()).toBe(false)
    expect(await live.enumerateMonitors()).toMatchObject([{ dpiX: 120 }])
  })

  it('reads the controls of the window in front through the control view', async () => {
    const { live, released } = nativeFixture()
    expect(await live.readWindowTree(777)).toEqual([
      { role: 'button', name: 'Send', pixelBounds: { x: -2, y: 0, width: 2, height: 2 } },
    ])
    expect(released).toContain(400)
  })

  it('gives no posted coordinates for a window that Windows scales', async () => {
    const { live, status } = nativeFixture()
    expect(await live.screenToClient(777, -2, 0)).toEqual({ x: -2, y: 0 })
    status.windowDpi = 96
    expect(await live.screenToClient(777, -2, 0)).toBeUndefined()
  })

  it('reads the class of a window and asks for the foreground through user32', async () => {
    const { live, calls } = nativeFixture()
    expect(await live.getWindowClassName(777)).toBe('Edit')
    expect(await live.getRootWindow(777)).toBe(888)
    await live.setForegroundWindow(888)
    expect(calls).toContain('SetForegroundWindow')
  })

  it('declares no new native type when it lists windows again', async () => {
    const { live, protos } = nativeFixture()
    await live.listWindows()
    const declared = protos.length
    await live.listWindows()
    await live.listWindows()
    expect(protos).toHaveLength(declared)
  })

  it('leaves out a window that closes while the list is read', async () => {
    const { live, status } = nativeFixture()
    status.windows = [555, 777]
    status.vanished = [555]
    expect(await live.listWindows()).toMatchObject([{ hwnd: 777 }])
  })

  it('keeps the monitors it can read when one adapter fails', async () => {
    const { live, status } = nativeFixture()
    status.adapters = ['GHOST', 'DISPLAY2']
    status.brokenAdapters = ['GHOST']
    expect(await live.enumerateMonitors()).toMatchObject([{ id: 'DISPLAY2' }])
  })

  it('asks Windows for the monitors themselves when no adapter can be read, with the system DPI', async () => {
    const { live, status } = nativeFixture()
    status.brokenAdapters = ['DISPLAY2']
    status.fail = 'GetDpiForMonitor'
    expect(await live.enumerateMonitors()).toMatchObject([{ id: 'DISPLAY2', dpiX: 120, dpiY: 120 }])
  })

  it('takes the lock state from the session first and lets a window in front overrule a refused desktop', async () => {
    const { live, status } = nativeFixture()
    status.sessionFlags = 0
    expect(await live.isSessionLocked()).toBe(true)
    status.sessionFlags = -1
    status.inputOpen = false
    expect(await live.isSessionLocked()).toBe(false)
    status.sessionFlags = 1
    status.sessionState = 4
    expect(await live.isSessionLocked()).toBe(true)
  })

  it('does not take its own input for the person when Windows stamps it late', async () => {
    const { live, status } = nativeFixture()
    const seen: unknown[] = []
    const stop = live.subscribeLowLevelInputHooks(event => seen.push(event))
    onTestFinished(stop)
    await new Promise(resolve => setTimeout(resolve, 60))
    status.ownEventTickLags = -20
    await live.sendInputs([{ type: WIN32_INPUT_TYPES.INPUT_KEYBOARD, wVk: 13, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 1n }])
    status.activity += 36
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(seen).toEqual([])
    status.activity += 5000
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(seen).not.toEqual([])
  })

  it.each(['GetDC', 'CreateCompatibleDC', 'CreateCompatibleBitmap', 'SelectObject', 'BitBlt', 'GetDIBits'])(
    'releases acquired handles and restores DPI awareness when %s fails',
    async (failure) => {
      const { live, status, calls } = nativeFixture()
      status.fail = failure
      await expect(live.captureMonitorFrame(42)).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })
      expect(calls.at(-1)).toBe('SetThreadDpiAwarenessContext')
      expect(calls.includes('ReleaseDC')).toBe(failure !== 'GetDC')
      expect(calls.includes('DeleteDC')).toBe(!['GetDC', 'CreateCompatibleDC'].includes(failure))
      expect(calls.includes('DeleteObject')).toBe(['SelectObject', 'BitBlt', 'GetDIBits'].includes(failure))
      if (failure === 'BitBlt') expect(calls.filter(name => name === 'SelectObject')).toHaveLength(2)
    },
  )

  it.each([4, 8] as const)('checks UI Automation slots and releases all %i-byte COM references', async (width) => {
    const { live, status, calls, released, invoked, strings, freed } = nativeFixture(width)
    const info = await live.inspectElementAtPoint(-2, 1)
    expect(info).toMatchObject({
      pid: 5000, processName: 'Notes.exe', hwnd: 777n, isPassword: false, supportsInvokePattern: true, supportsValuePattern: true,
      pixelBounds: { x: -2, y: 0, width: 2, height: 2 },
    })
    expect(released).toEqual([10000, 10015, 10002, 200, 100])
    expect(await live.uiaInvokeAtPoint(-2, 1)).toBe(true)
    expect(await live.uiaSetValue(undefined, 'Notes')).toBe(true)
    // `SetValue` takes a BSTR, allocated for the call and freed after it.
    expect(strings).toEqual(['Notes'])
    expect(invoked).toEqual([[10000n], [10002n, 7001n]])
    expect(freed).toContain(7001n)
    status.password = true
    expect(await live.getFocusedElement()).toMatchObject({ isPassword: true, supportsValuePattern: false })
    await expect(live.uiaSetValue(undefined, 'Notes')).rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    status.password = false
    status.fail = 'IsPassword'
    await expect(live.uiaSetValue(undefined, 'Notes')).rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    expect(invoked).toHaveLength(2)
    status.fail = 'Invoke'
    await expect(live.uiaInvokeAtPoint(-2, 1)).rejects.toMatchObject({ code: 'INPUT_PARTIAL' })
    expect(released.slice(-3)).toEqual([10000, 200, 100])
    expect(calls.filter(x => x === 'CoInitializeEx').length).toBe(calls.filter(x => x === 'CoUninitialize').length)
    status.unavailable = true
    expect(await live.probeAccess?.()).toEqual({ screenRecording: true, accessibility: false, listenEvent: true })
  })

  it('observes only the session activity tick and topology, suppresses own events and stops both timers', async () => {
    vi.useFakeTimers()
    try {
      const { live, status, calls } = nativeFixture()
      const inputs: WindowsLowLevelHookEvent[] = []
      const displays: WindowsDisplayNotification[] = []
      const stopInput = live.subscribeLowLevelInputHooks(event => inputs.push(event))
      const stopDisplay = live.subscribeDisplayNotifications(event => displays.push(event))
      await vi.advanceTimersByTimeAsync(20)
      status.activity++
      await vi.advanceTimersByTimeAsync(20)
      expect(inputs).toEqual([{ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, flags: 0, dwExtraInfo: 0n, vkCode: 0 }])
      await live.sendInputs([{ type: 1, wVk: 13, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 123n }])
      status.dpi = 192
      await vi.advanceTimersByTimeAsync(80)
      expect(inputs).toHaveLength(1)
      expect(displays).toHaveLength(1)
      expect(displays[0]?.monitors?.[0]?.dpiX).toBe(192)
      stopInput()
      stopDisplay()
      const count = calls.length
      await vi.advanceTimersByTimeAsync(120)
      expect(calls).toHaveLength(count)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports partial native deliveries and never retries a queued prefix', async () => {
    const { live, status } = nativeFixture()
    status.partialMessage = true
    await expect(live.postWindowMessages(777, [
      { msg: WIN32_MESSAGES.WM_CHAR, wParam: 1, lParam: 0 },
      { msg: WIN32_MESSAGES.WM_CHAR, wParam: 2, lParam: 0 },
    ])).rejects.toMatchObject({ code: 'INPUT_PARTIAL' })
    const { backend } = createMockWin32Backend()
    backend.sendInputs = async records => records.length - 1
    const driver = createWindowsHostScreenDriver(resolveConfig(), { backend })
    onTestFinished(() => driver.dispose())
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return', preferredTier: 3 }))
      .rejects.toMatchObject({ code: 'INPUT_PARTIAL' })
  })

  it('stops capture and input while the interactive desktop is locked and reports missing display or activity access', async () => {
    const { live, status, calls } = nativeFixture()
    const driver = createWindowsHostScreenDriver(resolveConfig(), { backend: live })
    onTestFinished(() => driver.dispose())
    status.sessionFlags = 0
    expect(await driver.checkPermissions()).toMatchObject({
      screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: true,
      problem: { code: 'SCREEN_LOCKED', stopsCapture: true },
    })
    await expect(driver.captureDisplay()).rejects.toMatchObject({ code: 'SCREEN_LOCKED' })
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Enter' })).rejects.toMatchObject({ code: 'SCREEN_LOCKED' })
    expect(calls).not.toContain('BitBlt')
    expect(calls).not.toContain('SendInput')
    status.sessionFlags = 1
    status.fail = 'GetLastInputInfo'
    expect(await driver.checkPermissions()).toMatchObject({
      screenRecording: true, listenEvent: false, problem: { code: 'HELPER_UNAVAILABLE', stopsCapture: false },
    })
    status.fail = 'GetMonitorInfoW'
    expect(await driver.checkPermissions()).toMatchObject({
      screenRecording: false, listenEvent: true, problem: { code: 'DISPLAY_UNAVAILABLE', stopsCapture: true },
    })
  })

  it('declines unknown or changed keyboard focus before delivering input', async () => {
    const { backend, state } = createMockWin32Backend({ focusedElement: undefined })
    const driver = createWindowsHostScreenDriver(resolveConfig(), { backend })
    onTestFinished(() => driver.dispose())
    expect(await driver.inspectFocusedTarget()).toBeUndefined()
    await expect(driver.dispatchInput(undefined, { kind: 'typeText', text: 'test' })).rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    state.focusedElement = { pid: 9001, hwnd: 0x2001n, isPassword: false }
    expect(await driver.inspectFocusedTarget()).toMatchObject({ app: { pid: 9001 }, isSecureField: false })
    state.pointHwnd = undefined
    await expect(driver.dispatchInput(undefined, { kind: 'click', x: 10, y: 12 })).rejects.toMatchObject({ code: 'NO_WINDOW_AT_TARGET' })
    state.focusedElement = { pid: 9002, hwnd: 0x2001n, isPassword: false }
    await expect(driver.dispatchInput(undefined, { kind: 'typeText', text: 'test' })).rejects.toMatchObject({ code: 'TARGET_UNVERIFIED' })
    state.windowTokens.clear()
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })).rejects.toMatchObject({ code: 'TARGET_UNVERIFIED' })
    expect(state.postMessageCalls).toHaveLength(0)
    expect(state.sendInputBatches).toHaveLength(0)
  })
})

describe('Windows states that are not a missing permission', () => {
  function driverOver(backend: WindowsNativeBackend) {
    const driver = createWindowsHostScreenDriver(resolveConfig(), { backend })
    onTestFinished(() => driver.dispose())
    return driver
  }

  it('reports a koffi package that does not load as a broken helper', async () => {
    const live = createLiveWin32Backend({
      platform: 'win32',
      osRelease: '10.0.22631',
      loadKoffi: async () => { throw Object.assign(new Error('cannot find module'), { code: 'MODULE_NOT_FOUND' }) },
    })
    await expect(driverOver(live).checkPermissions()).rejects.toMatchObject({
      code: 'HELPER_UNAVAILABLE',
      message: expect.stringMatching(/MODULE_NOT_FOUND.*No permission is missing/) as string,
    })
  })

  it('keeps the screen available when only UI Automation does not start', async () => {
    const { backend } = createMockWin32Backend()
    backend.probeAccess = async () => ({ screenRecording: true, accessibility: false, listenEvent: true })
    expect(await driverOver(backend).checkPermissions()).toMatchObject({
      screenRecording: true, sessionLocked: false,
      problem: { code: 'HELPER_UNAVAILABLE', stopsCapture: false, message: expect.stringContaining('UI Automation') as string },
    })
  })

  it('reports missing displays as such', async () => {
    const { backend } = createMockWin32Backend({ monitors: [] })
    backend.probeAccess = async () => ({
      screenRecording: false, accessibility: true, listenEvent: true, displayFailure: 'No active Windows displays are attached.',
    })
    expect(await driverOver(backend).checkPermissions()).toMatchObject({
      problem: { code: 'DISPLAY_UNAVAILABLE', message: expect.stringContaining('No active Windows displays') as string },
    })
  })

  it('works when Windows cannot say whether the screen is locked', async () => {
    const { backend } = createMockWin32Backend({ sessionLocked: null })
    const driver = driverOver(backend)
    const state = await driver.checkPermissions()
    expect(state).toMatchObject({ screenRecording: true, sessionLocked: null })
    expect(state.problem).toBeUndefined()
    await expect(driver.captureDisplay()).resolves.toMatchObject({ pixelWidth: 150 })
  })

  it('says what is unknown when Windows withholds the privileges of a window owner', async () => {
    const { backend, state } = createMockWin32Backend({
      windowTokens: new Map([
        [hwndKey(0x2001n), { pid: 4, elevated: true, integrityLevel: WIN32_INTEGRITY_LEVELS.HIGH, accessDenied: true }],
      ]),
      focusedElement: { pid: 4, hwnd: 0x2001n, isPassword: false },
    })
    await expect(driverOver(backend).dispatchInput(undefined, { kind: 'pressKey', key: 'Return' })).rejects.toMatchObject({
      code: 'TARGET_UNVERIFIED',
      message: expect.stringContaining('did not let Orsus read the privileges') as string,
    })
    expect(state.sendInputBatches).toHaveLength(0)
    expect(state.postMessageCalls).toHaveLength(0)
  })
})

describe('Windows engine repairs: false-takeover filter, early-ending watchWindow, bar focus restore, chunked typing', () => {
  it('ignores Orsus bar activity and tiny pointer noise while staying fail-safe on non-Orsus activity or read errors', async () => {
    const barHwnd = 0x1002n
    const appHwnd = 0x2001n
    const mock = createMockWin32Backend({
      cursor: { x: 25, y: 15 },
      foregroundHwnd: barHwnd,
      screenWindows: [
        screenWindow(barHwnd, 5001, { bounds: { x: 10, y: 10, width: 100, height: 30 } }),
        screenWindow(appHwnd, 9001, { bounds: { x: 0, y: 0, width: 150, height: 120 } }),
      ],
      windowTokens: new Map([
        [hwndKey(barHwnd), { pid: 5001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(appHwnd), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
      ]),
    })
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000, 5001], pointerNoisePx: 2 }),
      { backend: mock.backend },
    )
    onTestFinished(() => driver.dispose())
    await driver.listDisplays()

    const received: PersonInput[] = []
    const unsub = driver.subscribePersonInput((ev) => { received.push(ev) })
    onTestFinished(unsub)

    // 1. Activity tick while cursor and foreground are on Orsus's bar -> ignored.
    mock.emitHookEvent({ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, vkCode: 0, flags: 0, dwExtraInfo: 0n })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).toEqual([])

    // 2. Activity tick with mouseButtonDown over a no-activate Orsus bar while foreground is still appHwnd -> ignored.
    mock.state.foregroundHwnd = appHwnd
    mock.emitHookEvent({
      kind: 'keyboard',
      message: WIN32_MESSAGES.WM_KEYDOWN,
      vkCode: 0,
      flags: 0,
      dwExtraInfo: 0n,
      mouseButtonDown: true,
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).toEqual([])

    // 3. Sub-threshold pointer jitter (<= 2 px logical) -> ignored; drift beyond 2 px -> emitted.
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MOUSEMOVE, x: 30, y: 30, flags: 0, dwExtraInfo: 0n })
    expect(received).toHaveLength(1) // initial anchor (20, 20)
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MOUSEMOVE, x: 31, y: 31, flags: 0, dwExtraInfo: 0n })
    expect(received).toHaveLength(1) // hypot(0.67, 0.67) <= 2 -> ignored without moving anchor
    mock.emitHookEvent({ kind: 'mouse', message: WIN32_MESSAGES.WM_MOUSEMOVE, x: 45, y: 30, flags: 0, dwExtraInfo: 0n })
    expect(received).toHaveLength(2) // hypot(10, 0) > 2 -> emitted

    // 4. Activity tick over non-Orsus window -> emitted as takeover activity.
    mock.state.cursor = { x: 80, y: 80 }
    mock.state.foregroundHwnd = appHwnd
    mock.emitHookEvent({ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, vkCode: 0, flags: 0, dwExtraInfo: 0n })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).toHaveLength(3)
    expect(received[2]).toEqual({ kind: 'key', key: 'Activity', pressed: true })

    // 5. Read failure while cursor is over Orsus bar -> fail-safe (still emits takeover activity).
    mock.state.cursor = { x: 25, y: 15 }
    mock.state.foregroundHwnd = barHwnd
    mock.backend.listWindows = async () => { throw new Error('EnumWindows failed') }
    mock.emitHookEvent({ kind: 'keyboard', message: WIN32_MESSAGES.WM_KEYDOWN, vkCode: 0, flags: 0, dwExtraInfo: 0n })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).toHaveLength(4)
  })

  it('ends Windows post-input observation early on settled change, crops region BitBlt, and ignores z-order and Orsus windows', async () => {
    const appHwnd = 0x2001n
    const bgHwnd = 0x2002n
    const barHwnd = 0x1002n
    const monitor: WindowsMonitorInfo = {
      id: DisplayId('win-obs-1'),
      hmonitor: 0x10001n,
      name: 'DISPLAY1',
      pixelBounds: { x: 0, y: 0, width: 200, height: 150 },
      dpiX: 96,
      dpiY: 96,
      primary: true,
    }
    const clock = createFakeClock(new Date(1_700_000_000_000))
    let shade = 10
    const capturedRegions: Array<{ x: number; y: number; width: number; height: number } | undefined> = []
    const sleepCalls: number[] = []

    const mock = createMockWin32Backend({
      monitors: [monitor],
      foregroundHwnd: appHwnd,
      screenWindows: [
        screenWindow(barHwnd, 5001, { bounds: { x: 0, y: 0, width: 80, height: 24 } }),
        screenWindow(appHwnd, 9001, { bounds: { x: 20, y: 30, width: 60, height: 40 } }),
        screenWindow(bgHwnd, 9002, { bounds: { x: 100, y: 30, width: 60, height: 40 } }),
      ],
      windowTokens: new Map([
        [hwndKey(barHwnd), { pid: 5001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(appHwnd), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(bgHwnd), { pid: 9002, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
      ]),
      pointElements: [{
        rect: { x: 20, y: 30, width: 60, height: 40 },
        element: { hwnd: appHwnd, pid: 9001, isPassword: false, supportsInvokePattern: true },
      }, {
        rect: { x: 100, y: 30, width: 60, height: 40 },
        element: { hwnd: bgHwnd, pid: 9002, isPassword: false },
      }],
    })
    mock.backend.captureMonitorFrame = async (_hmonitor, signal, region) => {
      signal?.throwIfAborted()
      capturedRegions.push(region === undefined ? undefined : { ...region })
      const w = region?.width ?? monitor.pixelBounds.width
      const h = region?.height ?? monitor.pixelBounds.height
      return createSolidBgraFrame(w, h, { r: shade, g: 20, b: 30 })
    }

    const driver = createWindowsHostScreenDriver(
      resolveConfig({
        orsusProcessPids: [5000, 5001],
        windowChangeWaitMs: 400,
        windowChangeCheckpointsMs: [40, 80, 160],
      }),
      {
        backend: mock.backend,
        clock,
        sleep: async (ms, signal) => {
          signal?.throwIfAborted()
          sleepCalls.push(ms)
          await clock.advance(ms)
        },
      },
    )
    onTestFinished(() => driver.dispose())

    // 1. Change at 40 ms and stable at 80 ms -> exits at 80 ms with region-only captures.
    mock.backend.uiaInvokeAtPoint = async () => {
      clock.setTimeout(() => { shade = 99 }, 20)
      return true
    }
    sleepCalls.length = 0
    capturedRegions.length = 0
    const settled80 = await driver.dispatchInput(monitor.id, { kind: 'click', x: 35, y: 45 })
    expect(settled80.note).toBeUndefined()
    expect(sleepCalls).toEqual([40, 40])
    expect(driver.lastObserveMs).toBe(80)
    expect(capturedRegions.every(r => r?.x === 20 && r.y === 30 && r.width === 60 && r.height === 40)).toBe(true)

    // 2. Change at 160 ms and stable at 400 ms -> exits at 400 ms without NO_CHANGE_NOTE.
    mock.backend.uiaInvokeAtPoint = async () => {
      clock.setTimeout(() => { shade = 180 }, 120)
      return true
    }
    sleepCalls.length = 0
    const settled400 = await driver.dispatchInput(monitor.id, { kind: 'click', x: 35, y: 45 })
    expect(settled400.note).toBeUndefined()
    expect(sleepCalls).toEqual([40, 40, 80, 240])
    expect(driver.lastObserveMs).toBe(400)

    // 3. Unchanged window (plus Orsus bar moving during wait) -> totals 400 ms and attaches NO_CHANGE_NOTE.
    mock.backend.uiaInvokeAtPoint = async () => {
      clock.setTimeout(() => {
        mock.state.screenWindows = [
          screenWindow(barHwnd, 5001, { bounds: { x: 40, y: 5, width: 90, height: 28 } }),
          screenWindow(appHwnd, 9001, { bounds: { x: 20, y: 30, width: 60, height: 40 } }),
          screenWindow(bgHwnd, 9002, { bounds: { x: 100, y: 30, width: 60, height: 40 } }),
        ]
      }, 20)
      return true
    }
    sleepCalls.length = 0
    const unchanged = await driver.dispatchInput(monitor.id, { kind: 'click', x: 35, y: 45 })
    expect(unchanged.note).toBe('The window shows no change after this action.')
    expect(sleepCalls.reduce((a, b) => a + b, 0)).toBe(400)

    // 4. Background Tier-3 window raised by takeFront with no visual change -> NO_CHANGE_NOTE (raising is not a change).
    mock.state.classNames.set(hwndKey(bgHwnd), 'Chrome_RenderWidgetHostHWND')
    mock.state.pointHwnd = bgHwnd
    mock.backend.setForegroundWindow = async (hwnd) => {
      mock.state.foregroundHwnd = hwnd
      // Simulate EnumWindows returning raised bgHwnd ahead of appHwnd in z-order.
      mock.state.screenWindows = [
        screenWindow(barHwnd, 5001, { bounds: { x: 40, y: 5, width: 90, height: 28 } }),
        screenWindow(bgHwnd, 9002, { bounds: { x: 100, y: 30, width: 60, height: 40 } }),
        screenWindow(appHwnd, 9001, { bounds: { x: 20, y: 30, width: 60, height: 40 } }),
      ]
    }
    sleepCalls.length = 0
    const raisedNoEffect = await driver.dispatchInput(monitor.id, { kind: 'click', x: 120, y: 45, preferredTier: 3 })
    expect(raisedNoEffect.note).toBe('The window shows no change after this action.')

    // 5. Hover -> zero observation sleeps.
    sleepCalls.length = 0
    await driver.dispatchInput(monitor.id, { kind: 'hover', x: 35, y: 45 })
    expect(sleepCalls).toEqual([])

    // 6. Abort mid-wait throws immediately.
    const abortMidWait = new AbortController()
    mock.backend.uiaInvokeAtPoint = async () => {
      clock.setTimeout(() => { abortMidWait.abort(new Error('Steered mid-observe')) }, 50)
      return true
    }
    await expect(driver.dispatchInput(monitor.id, { kind: 'click', x: 35, y: 45 }, abortMidWait.signal))
      .rejects.toThrow('Steered mid-observe')
  })

  it('restores the remembered target HWND when focus is on Orsus bar, rejects closed/changed targets, and avoids duplicate pre-inspected UIA lookup', async () => {
    const barHwnd = 0x1002n
    const appHwnd = 0x2001n
    let inspectAtPointCalls = 0
    const mock = createMockWin32Backend({
      foregroundHwnd: appHwnd,
      screenWindows: [
        screenWindow(barHwnd, 5001, { bounds: { x: 400, y: 0, width: 100, height: 30 } }),
        screenWindow(appHwnd, 9001, { bounds: { x: 0, y: 0, width: 150, height: 120 } }),
      ],
      windowTokens: new Map([
        [hwndKey(barHwnd), { pid: 5001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
        [hwndKey(appHwnd), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
      ]),
      pointElements: [{
        rect: { x: 0, y: 0, width: 150, height: 120 },
        element: { hwnd: appHwnd, pid: 9001, isPassword: false, supportsInvokePattern: true },
      }],
    })
    const origInspectAtPoint = mock.backend.inspectElementAtPoint.bind(mock.backend)
    mock.backend.inspectElementAtPoint = async (x, y, signal) => {
      inspectAtPointCalls += 1
      return await origInspectAtPoint(x, y, signal)
    }

    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000, 5001], windowChangeWaitMs: 0 }),
      { backend: mock.backend, sleep: async () => {} },
    )
    onTestFinished(() => driver.dispose())

    // Pre-inspected click calls inspectElementAtPoint only once across inspectTarget + dispatchInput({ preInspected: true }).
    await driver.inspectTarget(20, 20)
    expect(inspectAtPointCalls).toBe(1)
    await driver.dispatchInput(undefined, { kind: 'click', x: 20, y: 20 }, undefined, { preInspected: true })
    expect(inspectAtPointCalls).toBe(1)

    // Focus shifts to Orsus bar during approval -> typeText restores appHwnd and dispatches.
    mock.state.foregroundHwnd = barHwnd
    const typed = await driver.dispatchInput(undefined, { kind: 'typeText', text: 'ok' })
    expect(typed.dispatched).toBe(true)
    expect(mock.state.foregroundRequests).toContain(appHwnd)
    expect(mock.state.foregroundHwnd).toBe(appHwnd)

    // Target window closes (or PID changes) while Orsus bar holds focus -> throws WINDOW_CHANGED with zero new inputs.
    mock.state.foregroundHwnd = barHwnd
    mock.state.windowTokens.set(hwndKey(appHwnd), { pid: 9999, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM })
    const postsBefore = mock.state.postMessageCalls.length
    await expect(driver.dispatchInput(undefined, { kind: 'pressKey', key: 'Return' }))
      .rejects.toMatchObject({ code: 'WINDOW_CHANGED' })
    expect(mock.state.postMessageCalls).toHaveLength(postsBefore)
  })

  it('sends Windows Tier-3 typeText in cancellable chunks preserving UTF-16 surrogate pairs without sleeping per character', async () => {
    const appHwnd = 0x2001n
    const sleepCalls: number[] = []
    const mock = createMockWin32Backend({
      foregroundHwnd: appHwnd,
      postMessageReturns: false,
      focusedElement: { hwnd: appHwnd, pid: 9001, isPassword: false },
    })
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ textChunkSize: 4, textEventIntervalMs: 5, windowChangeWaitMs: 0 }),
      {
        backend: mock.backend,
        sleep: async (ms, signal) => {
          signal?.throwIfAborted()
          sleepCalls.push(ms)
        },
      },
    )
    onTestFinished(() => driver.dispose())

    // 'abc😀de' is 7 UTF-16 units ('a','b','c', high-surrogate, low-surrogate, 'd','e').
    // With textChunkSize=4, chunk 1 must back off to 'abc' (3 units) so '😀' stays intact in chunk 2 ('😀de', 4 units).
    mock.state.sendInputBatches.length = 0
    await driver.dispatchInput(undefined, { kind: 'typeText', text: 'abc😀de', preferredTier: 3 })
    expect(mock.state.sendInputBatches).toHaveLength(2)
    expect(mock.state.sendInputBatches[0]).toHaveLength(6) // 3 code units * (down + up)
    expect(mock.state.sendInputBatches[1]).toHaveLength(8) // 4 code units * (down + up)
    expect(sleepCalls).toEqual([5]) // 1 sleep between 2 chunks, NOT 6 sleeps for 7 code units!

    // Cancelling between chunks stops immediately without sending remaining chunks.
    const abort = new AbortController()
    mock.state.sendInputBatches.length = 0
    mock.state.onSendInputs = (_records, batchIdx) => {
      if (batchIdx === 0) abort.abort(new Error('Cancel after chunk 1'))
    }
    await expect(driver.dispatchInput(undefined, { kind: 'typeText', text: 'abcdefghijkl', preferredTier: 3 }, abort.signal))
      .rejects.toThrow('Cancel after chunk 1')
    expect(mock.state.sendInputBatches).toHaveLength(1)
  })
})
