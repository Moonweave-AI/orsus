/**
 * Cross-platform deterministic unit tests for the Windows Host Screen Driver (CU-4):
 * - Windows 10 2004 build check (`>= 19041` passes, `18363` rejected with `DISPLAY_UNAVAILABLE`)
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

import { DisplayId, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished } from 'vitest'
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
  type WindowsTokenElevation,
  type WindowsUiaElementInfo,
  type WindowsWindowRecord,
} from '../src/drivers/windows/index.ts'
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
    processToken: { pid: 5000, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM },
    windowTokens: new Map<string, WindowsTokenElevation>([
      [hwndKey(0x2001n), { pid: 9001, elevated: false, integrityLevel: WIN32_INTEGRITY_LEVELS.MEDIUM }],
    ]),
    uiaInvokeCalls: [],
    uiaInvokeReturns: true,
    uiaSetValueCalls: [],
    uiaSetValueReturns: true,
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
    async listWindowsForPids(pids, signal) {
      signal?.throwIfAborted()
      const set = new Set(pids)
      return state.orsusWindows.filter(win => set.has(win.pid))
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
      return state.focusedElement
    },
    async windowFromPoint(_x, _y, signal) {
      signal?.throwIfAborted()
      return state.pointHwnd
    },
    async getForegroundWindow(signal) {
      signal?.throwIfAborted()
      return state.foregroundHwnd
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
  it('accepts build >= 19041 and rejects build 18363 with structured DISPLAY_UNAVAILABLE error', async () => {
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
      code: 'DISPLAY_UNAVAILABLE',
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

  it('fails loud if SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) fails for an Orsus window', async () => {
    const mock = createMockWin32Backend()
    mock.state.failAffinityForHwnds.add(hwndKey(0x1002n))
    const driver = createWindowsHostScreenDriver(
      resolveConfig({ orsusProcessPids: [5000, 5001, 5002] }),
      { backend: mock.backend },
    )
    onTestFinished(() => driver.dispose())

    await expect(driver.captureDisplay()).rejects.toMatchObject({
      code: 'DISPLAY_UNAVAILABLE',
    })
    expect(mock.state.captureCalls).toBe(0)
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
      code: 'PERMISSION_DENIED',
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
      code: 'PERMISSION_DENIED',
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

    const makeLib = (dll: string): KoffiLibrary => ({
      func(sig: string) {
        return (...args: readonly unknown[]) => {
          boundCalls.push({ dll, sig, args })
          if (sig.includes('SetWindowDisplayAffinity')) return true
          if (sig.includes('GetWindowDisplayAffinity')) {
            const out = args[1] as number[]
            out[0] = WDA_NONE
            return true
          }
          if (sig.includes('PostMessageW')) return true
          if (sig.includes('SendInput')) return args[0]
          if (sig.includes('GetForegroundWindow')) return 0x4001n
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
              new DataView(buf.buffer, buf.byteOffset, 24).setUint32(20, WIN32_INTEGRITY_LEVELS.HIGH, true)
              lenOut[0] = 24
              return true
            }
            return false
          }
          return 0
        }
      },
    })

    const fakeKoffi: KoffiModule = {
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
    expect(await live.listWindowsForPids([5000])).toEqual([])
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
    expect(await live.isSessionLocked()).toBe(true)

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
