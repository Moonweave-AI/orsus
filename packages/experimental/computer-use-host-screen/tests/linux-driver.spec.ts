/**
 * Cross-platform deterministic unit tests for CU-5 Linux X11 full and Wayland degraded
 * host-screen drivers: session detection, overlay hide-capture-restore (`<= 20 ms` budget &
 * guaranteed error restore), zero-recapture zoom crops, 3-tier X11 routing & held-input release,
 * XInput2 virtual XTEST filtering, AT-SPI `password-text` / `ROLE_PASSWORD_TEXT` refusal,
 * Wayland portal restore-token persistence, degraded limitations notice, and missing-portal errors.
 */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import { DisplayId, type DisplayInfo, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import {
  createLinuxHostScreenDriver,
  createLiveX11NativeBackend,
  describeLinuxSessionNotice,
  detectLinuxSessionType,
  FileRestoreTokenStore,
  InMemoryRestoreTokenStore,
  isAtSpiSecureFieldRole,
  isXTestDeviceInfo,
  LinuxWaylandHostScreenDriver,
  LinuxX11HostScreenDriver,
  parseXInputListOutput,
  parseXrandrOutput,
  scrubbedLinuxEnv,
  WAYLAND_HOST_SCREEN_CAPABILITIES,
  X11_HOST_SCREEN_CAPABILITIES,
  X11_MODIFIER_KEYSYMS,
  type LinuxOverlayVisibilityController,
  type OverlayHideTiming,
  type WaylandPortalAvailability,
  type WaylandPortalBackend,
  type WaylandPortalSession,
  type WaylandTargetInfo,
  type X11NativeBackend,
  type X11TargetInfo,
  type XInput2DeviceInfo,
  type XInput2RawEvent,
} from '../src/drivers/linux/index.ts'
import { HostScreenDriverError, type DisplayChangeEvent, type DriverInputAction } from '../src/types.ts'

async function makeQuadrantPng(width = 40, height = 40): Promise<Uint8Array> {
  const halfW = Math.floor(width / 2)
  const halfH = Math.floor(height / 2)
  const raw = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      if (x < halfW && y < halfH) {
        raw[offset] = 220; raw[offset + 1] = 30; raw[offset + 2] = 30; raw[offset + 3] = 255 // top-left red
      } else if (x >= halfW && y < halfH) {
        raw[offset] = 30; raw[offset + 1] = 200; raw[offset + 2] = 50; raw[offset + 3] = 255 // top-right green
      } else if (x < halfW && y >= halfH) {
        raw[offset] = 40; raw[offset + 1] = 80; raw[offset + 2] = 230; raw[offset + 3] = 255 // bottom-left blue
      } else {
        raw[offset] = 240; raw[offset + 1] = 210; raw[offset + 2] = 20; raw[offset + 3] = 255 // bottom-right yellow
      }
    }
  }
  const buf = await sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer()
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

interface MockX11State {
  displays: DisplayInfo[]
  pointer: { x: number; y: number } | undefined
  captureCalls: number
  captureError: Error | undefined
  frameBytes: Uint8Array
  frameWidth: number
  frameHeight: number
  targetsByCoord: Map<string, X11TargetInfo>
  focusedTarget: X11TargetInfo | undefined
  atSpiAccepts: boolean
  xSendAccepts: boolean
  atSpiCalls: DriverInputAction[]
  xSendCalls: Array<{ windowId: number; action: DriverInputAction }>
  xtestLog: string[]
  xtestMotionFailureAtCall: number | undefined
  xtestMotionCalls: number
  xinputDevices: XInput2DeviceInfo[]
  xinputQueryCalls: number
  rawEventHandlers: Set<(event: XInput2RawEvent) => void>
  randrHandlers: Set<(displays: readonly DisplayInfo[]) => void>
  disposed: boolean
  eventOrder: string[]
  onCaptureStart?: () => void
}

function createMockX11Backend(frameBytes: Uint8Array): { backend: X11NativeBackend; state: MockX11State } {
  const state: MockX11State = {
    displays: [
      { id: DisplayId('DP-1'), name: 'DP-1', bounds: { x: 0, y: 0, width: 40, height: 40 }, scaleFactor: 1, primary: true },
      { id: DisplayId('HDMI-1'), name: 'HDMI-1', bounds: { x: 40, y: 0, width: 40, height: 40 }, scaleFactor: 2, primary: false },
    ],
    pointer: { x: 10, y: 10 },
    captureCalls: 0,
    captureError: undefined,
    frameBytes,
    frameWidth: 40,
    frameHeight: 40,
    targetsByCoord: new Map(),
    focusedTarget: undefined,
    atSpiAccepts: false,
    xSendAccepts: false,
    atSpiCalls: [],
    xSendCalls: [],
    xtestLog: [],
    xtestMotionFailureAtCall: undefined,
    xtestMotionCalls: 0,
    xinputDevices: [
      { deviceId: 2, name: 'Virtual core pointer', use: 'master-pointer' },
      { deviceId: 3, name: 'Virtual core keyboard', use: 'master-keyboard' },
      { deviceId: 4, name: 'Virtual core XTEST pointer', use: 'slave-pointer' },
      { deviceId: 5, name: 'Virtual core XTEST keyboard', use: 'slave-keyboard' },
      { deviceId: 11, name: 'Logitech USB Optical Mouse', use: 'slave-pointer' },
      { deviceId: 12, name: 'AT Translated Set 2 keyboard', use: 'slave-keyboard' },
    ],
    xinputQueryCalls: 0,
    rawEventHandlers: new Set(),
    randrHandlers: new Set(),
    disposed: false,
    eventOrder: [],
  }

  const backend: X11NativeBackend = {
    async listDisplays(): Promise<readonly DisplayInfo[]> {
      return [...state.displays]
    },
    async getPointerPosition() {
      return state.pointer
    },
    async captureDisplayFrame(_display) {
      state.captureCalls += 1
      state.eventOrder.push('captureDisplayFrame')
      state.onCaptureStart?.()
      if (state.captureError !== undefined) {
        throw state.captureError
      }
      return {
        bytes: state.frameBytes,
        mimeType: 'image/png',
        pixelWidth: state.frameWidth,
        pixelHeight: state.frameHeight,
        capturedAt: 10_000,
      }
    },
    async inspectTargetAt(x, y, display): Promise<X11TargetInfo> {
      const hit = state.targetsByCoord.get(`${x},${y}`)
      if (hit !== undefined) return hit
      return { app: { name: 'Desktop', displayId: String(display.id) }, isSecureField: false }
    },
    async inspectFocusedTarget(): Promise<X11TargetInfo | undefined> {
      return state.focusedTarget
    },
    async tryAtSpiAction(_target, action): Promise<boolean> {
      state.atSpiCalls.push(action)
      return state.atSpiAccepts
    },
    async tryXSendEvent(windowId, action): Promise<boolean> {
      state.xSendCalls.push({ windowId, action })
      return state.xSendAccepts
    },
    async xtestMotion(screenX, screenY): Promise<void> {
      state.xtestMotionCalls += 1
      state.xtestLog.push(`motion:${screenX},${screenY}`)
      if (state.xtestMotionFailureAtCall !== undefined && state.xtestMotionCalls === state.xtestMotionFailureAtCall) {
        throw new Error('simulated XTest motion failure mid-drag')
      }
    },
    async xtestButton(button: CuaMouseButton, pressed: boolean): Promise<void> {
      state.xtestLog.push(`button:${button}:${pressed ? 'down' : 'up'}`)
    },
    async xtestKey(keysym: number, pressed: boolean): Promise<void> {
      state.xtestLog.push(`key:0x${keysym.toString(16)}:${pressed ? 'down' : 'up'}`)
    },
    async xtestKeyName(key: string, pressed: boolean): Promise<void> {
      state.xtestLog.push(`keyName:${key}:${pressed ? 'down' : 'up'}`)
    },
    async xtestTypeText(text: string): Promise<void> {
      state.xtestLog.push(`type:${text}`)
    },
    async xtestScroll(screenX, screenY, dx, dy): Promise<void> {
      state.xtestLog.push(`scroll:${screenX},${screenY}:${dx},${dy}`)
    },
    async queryXInput2Devices(): Promise<readonly XInput2DeviceInfo[]> {
      state.xinputQueryCalls += 1
      return [...state.xinputDevices]
    },
    subscribeXInput2RawEvents(handler) {
      state.rawEventHandlers.add(handler)
      return () => { state.rawEventHandlers.delete(handler) }
    },
    subscribeRandRScreenChanges(handler) {
      state.randrHandlers.add(handler)
      return () => { state.randrHandlers.delete(handler) }
    },
    async checkPermissions() {
      return { screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false }
    },
    async dispose() {
      state.disposed = true
    },
  }

  return { backend, state }
}

interface MockWaylandState {
  portals: WaylandPortalAvailability
  displays: DisplayInfo[]
  frameBytes: Uint8Array
  frameWidth: number
  frameHeight: number
  captureCalls: number
  captureError: Error | undefined
  receivedScreenCastTokens: Array<string | undefined>
  receivedRemoteDesktopTokens: Array<string | undefined>
  nextScreenCastToken: string | undefined
  nextRemoteDesktopToken: string | undefined
  closedSessions: string[]
  targetsByCoord: Map<string, WaylandTargetInfo>
  focusedTarget: WaylandTargetInfo | undefined
  atSpiAccepts: boolean
  atSpiCalls: DriverInputAction[]
  remoteCalls: string[]
  motionFailureAtCall: number | undefined
  motionCalls: number
  displayChangeHandlers: Set<(displays: readonly DisplayInfo[]) => void>
  disposed: boolean
  eventOrder: string[]
}

function createMockWaylandBackend(frameBytes: Uint8Array): { backend: WaylandPortalBackend; state: MockWaylandState } {
  const primaryDisplay: DisplayInfo = {
    id: DisplayId('wayland-1'),
    name: 'Wayland Monitor 1',
    bounds: { x: 0, y: 0, width: 40, height: 40 },
    scaleFactor: 1,
    primary: true,
  }
  const state: MockWaylandState = {
    portals: {
      screenCast: true,
      remoteDesktop: true,
      globalShortcuts: true,
      accessibility: true,
      sessionLocked: false,
    },
    displays: [primaryDisplay],
    frameBytes,
    frameWidth: 40,
    frameHeight: 40,
    captureCalls: 0,
    captureError: undefined,
    receivedScreenCastTokens: [],
    receivedRemoteDesktopTokens: [],
    nextScreenCastToken: 'sc-restore-v1',
    nextRemoteDesktopToken: 'rd-restore-v1',
    closedSessions: [],
    targetsByCoord: new Map(),
    focusedTarget: undefined,
    atSpiAccepts: false,
    atSpiCalls: [],
    remoteCalls: [],
    motionFailureAtCall: undefined,
    motionCalls: 0,
    displayChangeHandlers: new Set(),
    disposed: false,
    eventOrder: [],
  }

  let seq = 0
  const backend: WaylandPortalBackend = {
    async checkPortals(): Promise<WaylandPortalAvailability> {
      return { ...state.portals }
    },
    async openScreenCastSession(request): Promise<WaylandPortalSession> {
      state.receivedScreenCastTokens.push(request.restoreToken)
      seq += 1
      return {
        sessionHandle: `/org/freedesktop/portal/desktop/session/sc_${seq}`,
        ...(state.nextScreenCastToken === undefined ? {} : { restoreToken: state.nextScreenCastToken }),
        streams: state.displays.map((display, idx) => ({ nodeId: 100 + idx, display })),
      }
    },
    async closeScreenCastSession(sessionHandle) {
      state.closedSessions.push(sessionHandle)
    },
    async openRemoteDesktopSession(request): Promise<WaylandPortalSession> {
      state.receivedRemoteDesktopTokens.push(request.restoreToken)
      seq += 1
      return {
        sessionHandle: `/org/freedesktop/portal/desktop/session/rd_${seq}`,
        ...(state.nextRemoteDesktopToken === undefined ? {} : { restoreToken: state.nextRemoteDesktopToken }),
      }
    },
    async closeRemoteDesktopSession(sessionHandle) {
      state.closedSessions.push(sessionHandle)
    },
    async listDisplays() {
      return [...state.displays]
    },
    async grabPipeWireFrame(_sessionHandle, _display, streamNodeId) {
      state.captureCalls += 1
      state.eventOrder.push(`grabPipeWireFrame:${String(streamNodeId)}`)
      if (state.captureError !== undefined) {
        throw state.captureError
      }
      return {
        bytes: state.frameBytes,
        mimeType: 'image/png',
        pixelWidth: state.frameWidth,
        pixelHeight: state.frameHeight,
        capturedAt: 20_000,
      }
    },
    async inspectTargetAt(x, y, display): Promise<WaylandTargetInfo> {
      return state.targetsByCoord.get(`${x},${y}`) ?? { app: { displayId: String(display.id) }, isSecureField: false }
    },
    async inspectFocusedTarget() {
      return state.focusedTarget
    },
    async tryAtSpiAction(_target, action) {
      state.atSpiCalls.push(action)
      return state.atSpiAccepts
    },
    async notifyPointerMotionAbsolute(_sessionHandle, streamNodeId, x, y) {
      state.motionCalls += 1
      state.remoteCalls.push(`motion:${String(streamNodeId)}:${x},${y}`)
      if (state.motionFailureAtCall !== undefined && state.motionCalls === state.motionFailureAtCall) {
        throw new Error('simulated RemoteDesktop motion failure mid-drag')
      }
    },
    async notifyPointerButton(_sessionHandle, button, pressed) {
      state.remoteCalls.push(`button:${button}:${pressed ? 'down' : 'up'}`)
    },
    async notifyPointerAxis(_sessionHandle, dx, dy) {
      state.remoteCalls.push(`axis:${dx},${dy}`)
    },
    async notifyKeyboardKeysym(_sessionHandle, keysym, pressed) {
      state.remoteCalls.push(`keysym:0x${keysym.toString(16)}:${pressed ? 'down' : 'up'}`)
    },
    subscribeDisplayChanges(handler) {
      state.displayChangeHandlers.add(handler)
      return () => { state.displayChangeHandlers.delete(handler) }
    },
    async dispose() {
      state.disposed = true
    },
  }

  return { backend, state }
}

describe('CU-5 Linux session detection, degraded notices, and factory selection', () => {
  it('classifies x11, wayland (including XWayland), and unknown deterministically from env', () => {
    expect(detectLinuxSessionType({ XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' })).toBe('x11')
    expect(detectLinuxSessionType({ XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' })).toBe('wayland')
    expect(detectLinuxSessionType({ XDG_SESSION_TYPE: 'WAYLAND' })).toBe('wayland')
    expect(detectLinuxSessionType({ WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':0' })).toBe('wayland')
    expect(detectLinuxSessionType({ DISPLAY: ':99' })).toBe('x11')
    expect(detectLinuxSessionType({ XDG_SESSION_TYPE: 'tty' })).toBe('unknown')
    expect(detectLinuxSessionType({})).toBe('unknown')
  })

  it('produces structured LinuxDegradedNotice for full X11, degraded Wayland, and unavailable sessions', () => {
    const x11Notice = describeLinuxSessionNotice('x11')
    expect(x11Notice).toEqual({ sessionType: 'x11', mode: 'full', limitations: [] })

    const waylandNotice = describeLinuxSessionNotice('wayland')
    expect(waylandNotice.sessionType).toBe('wayland')
    expect(waylandNotice.mode).toBe('degraded')
    const joined = waylandNotice.limitations.join(' ')
    expect(joined).toContain('bar, Esc, and keys')
    expect(joined).toContain('XSendEvent')
    expect(joined).toContain('restore token')

    const unknownNotice = describeLinuxSessionNotice('unknown')
    expect(unknownNotice.mode).toBe('unavailable')
    expect(unknownNotice.limitations.length).toBeGreaterThan(0)
  })

  it('selects X11 vs Wayland drivers and fails loudly on unknown session or conflicting options', async () => {
    const cfg = resolveConfig({})
    const png = await makeQuadrantPng()
    const { backend: x11Backend } = createMockX11Backend(png)
    const { backend: waylandBackend } = createMockWaylandBackend(png)

    const x11Driver = createLinuxHostScreenDriver(cfg, { env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } })
    expect(x11Driver).toBeInstanceOf(LinuxX11HostScreenDriver)
    expect(x11Driver.sessionType).toBe('x11')
    await x11Driver.dispose()

    const waylandDriver = createLinuxHostScreenDriver(cfg, { env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' } })
    expect(waylandDriver).toBeInstanceOf(LinuxWaylandHostScreenDriver)
    expect(waylandDriver.sessionType).toBe('wayland')
    await waylandDriver.dispose()

    expect(() => createLinuxHostScreenDriver(cfg, { env: {} })).toThrow(HostScreenDriverError)
    try {
      createLinuxHostScreenDriver(cfg, { env: {} })
    } catch (error) {
      expect((error as HostScreenDriverError).code).toBe('DISPLAY_UNAVAILABLE')
    }

    expect(() => createLinuxHostScreenDriver(cfg, { x11Backend, waylandBackend })).toThrow(HostScreenDriverError)
    expect(() => createLinuxHostScreenDriver(cfg, { x11Backend, sessionType: 'wayland' })).toThrow(HostScreenDriverError)
    expect(() => createLinuxHostScreenDriver(cfg, { waylandBackend, sessionType: 'x11' })).toThrow(HostScreenDriverError)
  })
})

describe('CU-5 Linux X11 full driver: capture hide-restore, zero-recapture crop, RandR', () => {
  it('enforces hideOverlays -> capture -> restoreOverlays ordering within <= 20 ms budget and restores on capture failure', async () => {
    const png = await makeQuadrantPng(40, 40)
    const { backend, state } = createMockX11Backend(png)
    let fakeNow = 1000
    const timings: OverlayHideTiming[] = []
    const logs: string[] = []

    const overlayVisibilityController: LinuxOverlayVisibilityController = {
      hideOverlays() {
        state.eventOrder.push('hideOverlays')
        fakeNow += 3
        return 2
      },
      restoreOverlays() {
        state.eventOrder.push('restoreOverlays')
        fakeNow += 2
      },
    }
    state.onCaptureStart = () => { fakeNow += 7 } // total = 12 ms <= 20 ms

    const driver = createLinuxHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      x11Backend: backend,
      overlayVisibilityController,
      overlayHideBudgetMs: 20,
      monotonicNowMs: () => fakeNow,
      onOverlayHideTiming: (t) => { timings.push(t) },
      log: (msg) => { logs.push(msg) },
    }) as LinuxX11HostScreenDriver
    onTestFinished(() => driver.dispose())

    expect(driver.capabilities).toEqual(X11_HOST_SCREEN_CAPABILITIES)
    expect(driver.degradedNotice.mode).toBe('full')

    const frame = await driver.captureDisplay({ displayId: DisplayId('DP-1'), format: 'png' })
    expect(state.eventOrder).toEqual(['hideOverlays', 'captureDisplayFrame', 'restoreOverlays'])
    expect(frame.excludedWindowCount).toBe(2)
    expect(timings).toHaveLength(1)
    expect(timings[0]!.elapsedMs).toBeLessThanOrEqual(20)
    expect(timings[0]!.exceededBudget).toBe(false)
    expect(driver.lastOverlayHideTiming?.elapsedMs).toBe(12)
    expect(logs).toHaveLength(0)

    // Exceeding the 20 ms budget logs a warning and sets exceededBudget = true while still restoring overlays.
    state.eventOrder.length = 0
    state.onCaptureStart = () => { fakeNow += 25 } // total = 30 ms > 20 ms
    await driver.captureDisplay({ displayId: DisplayId('DP-1'), format: 'png' })
    expect(state.eventOrder).toEqual(['hideOverlays', 'captureDisplayFrame', 'restoreOverlays'])
    expect(timings[1]!.elapsedMs).toBe(30)
    expect(timings[1]!.exceededBudget).toBe(true)
    expect(logs.some(msg => msg.includes('exceeded 20 ms budget'))).toBe(true)

    // Capture failure MUST still restore overlays in finally.
    state.eventOrder.length = 0
    state.onCaptureStart = () => { fakeNow += 4 }
    state.captureError = new Error('XGetImage BadMatch')
    await expect(driver.captureDisplay({ displayId: DisplayId('DP-1') })).rejects.toThrow('XGetImage BadMatch')
    expect(state.eventOrder).toEqual(['hideOverlays', 'captureDisplayFrame', 'restoreOverlays'])
  })

  it('crops cached full-resolution frame without recapturing and invalidates cache on RandR screen change', async () => {
    const png = await makeQuadrantPng(40, 40)
    const { backend, state } = createMockX11Backend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      x11Backend: backend,
      epochNowMs: () => 55_000,
    })
    onTestFinished(() => driver.dispose())

    // displayUnderPointer selects HDMI-1 when pointer is at x=50.
    state.pointer = { x: 50, y: 10 }
    expect((await driver.displayUnderPointer())?.id).toBe(DisplayId('HDMI-1'))
    expect((await driver.listDisplays()).map(d => d.id)).toEqual([DisplayId('DP-1'), DisplayId('HDMI-1')])

    await driver.captureDisplay({ displayId: DisplayId('DP-1'), format: 'png' })
    expect(state.captureCalls).toBe(1)

    // Crop top-right green quadrant (x=20..40, y=0..20) with ZERO recapture.
    const crop = await driver.cropLastFrame(DisplayId('DP-1'), { x: 20, y: 0, width: 20, height: 20 }, { format: 'png' })
    expect(state.captureCalls).toBe(1)
    expect(crop.displayId).toBe(DisplayId('DP-1'))
    expect(crop.pixelWidth).toBe(20)
    expect(crop.pixelHeight).toBe(20)
    const raw = await sharp(crop.bytes).ensureAlpha().raw().toBuffer()
    expect(raw[0]).toBe(30)
    expect(raw[1]).toBe(200)
    expect(raw[2]).toBe(50)

    // Crop with undefined displayId resolves most recently cached frame without recapture.
    const latestCrop = await driver.cropLastFrame(undefined, { x: 0, y: 20, width: 10, height: 10 }, { format: 'png' })
    expect(state.captureCalls).toBe(1)
    expect(latestCrop.displayId).toBe(DisplayId('DP-1'))

    // RandR change clears frame cache and notifies listeners safely even if one throws.
    const received: DisplayChangeEvent[] = []
    const unsubFaulty = driver.subscribeDisplayChanges(() => { throw new Error('listener boom') })
    const unsubGood = driver.subscribeDisplayChanges((ev) => { received.push(ev) })
    const updatedDisplays: DisplayInfo[] = [
      { id: DisplayId('DP-1'), name: 'DP-1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true },
    ]
    for (const handler of state.randrHandlers) {
      handler(updatedDisplays)
    }
    expect(received).toHaveLength(1)
    expect(received[0]).toEqual({ count: 1, displays: updatedDisplays, changedAt: 55_000 })
    await expect(driver.cropLastFrame(DisplayId('DP-1'), { x: 0, y: 0, width: 10, height: 10 }))
      .rejects.toMatchObject({ code: 'FRAME_NOT_CACHED' })

    unsubFaulty()
    unsubGood()
    expect(state.randrHandlers.size).toBe(0)
  })
})

describe('CU-5 Linux X11 3-tier routing, releaseHeldInputs, XInput2 XTEST filtering, and secure fields', () => {
  it('routes Tier 1 AT-SPI -> Tier 2 XSendEvent -> Tier 3 XTest and releases held inputs cleanly', async () => {
    const png = await makeQuadrantPng()
    const { backend, state } = createMockX11Backend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({ dragSteps: 4 }), {
      x11Backend: backend,
    })
    onTestFinished(() => driver.dispose())

    state.targetsByCoord.set('12,15', {
      app: { pid: 222, name: 'Gedit', displayId: 'DP-1' },
      role: 'push-button',
      title: 'Save',
      windowId: 0x2400001,
      isSecureField: false,
    })

    // Tier 1: AT-SPI handles semantic click without touching XSendEvent or XTest.
    state.atSpiAccepts = true
    const r1 = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'click', x: 12, y: 15 })
    expect(r1).toEqual({ dispatched: true, verified: false, tier: 1 })
    expect(state.xSendCalls).toHaveLength(0)
    expect(state.xtestLog).toHaveLength(0)

    // Tier 2: AT-SPI declines, XSendEvent accepts target windowId without moving global pointer.
    state.atSpiAccepts = false
    state.xSendAccepts = true
    const r2 = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'click', x: 12, y: 15 })
    expect(r2).toEqual({ dispatched: true, verified: false, tier: 2 })
    expect(state.xSendCalls).toHaveLength(1)
    expect(state.xSendCalls[0]!.windowId).toBe(0x2400001)
    expect(state.xtestLog).toHaveLength(0)

    // Tier 3: both AT-SPI and XSendEvent decline -> XTest synthesizes global pointer/button and restores user pointer.
    state.xSendAccepts = false
    const r3 = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'click', x: 12, y: 15, mouseButton: 'right' })
    expect(r3).toEqual({ dispatched: true, verified: false, tier: 3 })
    expect(state.xtestLog).toEqual(['motion:12,15', 'button:right:down', 'button:right:up', 'motion:10,10'])

    // Interrupted Tier-3 drag with Shift modifier leaves button & modifier tracked until releaseHeldInputs().
    state.xtestLog.length = 0
    state.xtestMotionCalls = 0
    state.xtestMotionFailureAtCall = 3 // fail on step 2 of drag after Shift down + left button down
    await expect(driver.dispatchInput(DisplayId('DP-1'), {
      kind: 'drag',
      fromX: 5,
      fromY: 5,
      toX: 25,
      toY: 25,
      steps: 4,
      modifiers: ['shift'],
    })).rejects.toThrow('simulated XTest motion failure mid-drag')

    state.xtestMotionFailureAtCall = undefined
    state.xtestLog.length = 0
    const released = await driver.releaseHeldInputs()
    expect(released).toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [X11_MODIFIER_KEYSYMS.shift],
    })
    expect(state.xtestLog).toEqual(['button:left:up', `key:0x${X11_MODIFIER_KEYSYMS.shift.toString(16)}:up`])
  })

  it('ignores XInput2 raw events from virtual XTEST pointer/keyboard devices and forwards real hardware events', async () => {
    const png = await makeQuadrantPng()
    const { backend, state } = createMockX11Backend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({}), {
      x11Backend: backend,
    }) as LinuxX11HostScreenDriver
    onTestFinished(() => driver.dispose())

    await driver.refreshXTestDevices()
    expect(driver.isXTestDevice(4)).toBe(true)
    expect(driver.isXTestDevice(5)).toBe(true)
    expect(driver.isXTestDevice(11)).toBe(false)
    expect(driver.isXTestDevice(12)).toBe(false)

    const observed: PersonInput[] = []
    const unsub = driver.subscribePersonInput((ev) => { observed.push(ev) })

    const emit = (raw: XInput2RawEvent) => {
      for (const h of state.rawEventHandlers) h(raw)
    }

    // Synthetic events from virtual XTEST pointer (4) and keyboard (5) MUST be ignored.
    emit({ type: 'XI_RawMotion', deviceId: 4, dx: 50, dy: 20, x: 100, y: 100 })
    emit({ type: 'XI_RawButtonPress', deviceId: 4, button: 1 })
    emit({ type: 'XI_RawButtonRelease', deviceId: 4, button: 1 })
    emit({ type: 'XI_RawKeyPress', deviceId: 5, keycode: 38, key: 'a' })
    emit({ type: 'XI_RawKeyRelease', deviceId: 5, keycode: 38, key: 'a' })
    expect(observed).toHaveLength(0)
    expect(driver.ignoredXTestEventCount).toBe(5)

    // Genuine physical mouse (11) and keyboard (12) events MUST be forwarded.
    emit({ type: 'XI_RawMotion', deviceId: 11, dx: 12, dy: -4, x: 112, y: 96 })
    emit({ type: 'XI_RawButtonPress', deviceId: 11, button: 3, x: 112, y: 96 })
    emit({ type: 'XI_RawButtonRelease', deviceId: 11, button: 3, x: 112, y: 96 })
    emit({ type: 'XI_RawKeyPress', deviceId: 12, keycode: 9, key: 'Escape' })
    emit({ type: 'XI_RawKeyRelease', deviceId: 12, keycode: 9, key: 'Escape' })
    // Scroll button 4 is not a left/middle/right button press and is safely skipped.
    emit({ type: 'XI_RawButtonPress', deviceId: 11, button: 4 })

    expect(observed).toEqual([
      { kind: 'pointer-move', dx: 12, dy: -4, x: 112, y: 96 },
      { kind: 'pointer-button', button: 'right', pressed: true, x: 112, y: 96 },
      { kind: 'pointer-button', button: 'right', pressed: false, x: 112, y: 96 },
      { kind: 'key', key: 'Escape', pressed: true },
      { kind: 'key', key: 'Escape', pressed: false },
    ])

    unsub()
    unsub() // idempotent
    expect(state.rawEventHandlers.size).toBe(0)
  })

  it('detects AT-SPI password-text and ROLE_PASSWORD_TEXT and refuses typeText/setValue with SECURE_FIELD_REFUSED on X11', async () => {
    expect(isAtSpiSecureFieldRole('password-text')).toBe(true)
    expect(isAtSpiSecureFieldRole('password text')).toBe(true)
    expect(isAtSpiSecureFieldRole('ROLE_PASSWORD_TEXT')).toBe(true)
    expect(isAtSpiSecureFieldRole('ATSPI_ROLE_PASSWORD_TEXT')).toBe(true)
    expect(isAtSpiSecureFieldRole('text')).toBe(false)

    const png = await makeQuadrantPng()
    const { backend, state } = createMockX11Backend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({}), { x11Backend: backend })
    onTestFinished(() => driver.dispose())

    // Even when backend sets isSecureField: false, role 'password-text' / 'ROLE_PASSWORD_TEXT' normalizes to true.
    state.targetsByCoord.set('8,8', {
      app: { pid: 500, name: 'Firefox' },
      role: 'password-text',
      title: 'Password',
      isSecureField: false,
    })
    const inspected = await driver.inspectTarget(8, 8, DisplayId('DP-1'))
    expect(inspected.isSecureField).toBe(true)

    // Focused ROLE_PASSWORD_TEXT refuses typeText before any tier runs.
    state.focusedTarget = {
      app: { pid: 500, name: 'Firefox' },
      role: 'ROLE_PASSWORD_TEXT',
      isSecureField: false,
    }
    await expect(driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'hunter2' }))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    await expect(driver.dispatchInput(DisplayId('DP-1'), { kind: 'setValue', x: 8, y: 8, value: 'hunter2' }))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })

    expect(state.atSpiCalls).toHaveLength(0)
    expect(state.xSendCalls).toHaveLength(0)
    expect(state.xtestLog).toHaveLength(0)
  })
})

describe('CU-5 Linux Wayland degraded driver: restore tokens, portals, tiers [1, 3], secure fields', () => {
  it('reuses and rotates ScreenCast and RemoteDesktop restore tokens across sessions (memory and file stores)', async () => {
    const png = await makeQuadrantPng(40, 40)
    const dir = await mkdtemp(join(tmpdir(), 'orsus-wayland-tokens-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const tokenFile = join(dir, 'nested', 'portal-tokens.json')
    const fileStore = new FileRestoreTokenStore({ filePath: tokenFile })

    // Session 1: no prior tokens -> receives & saves sc-restore-v1 and rd-restore-v1.
    const first = createMockWaylandBackend(png)
    const driver1 = createLinuxHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      waylandBackend: first.backend,
      restoreTokenStore: fileStore,
    })
    await driver1.captureDisplay({ format: 'png' })
    await driver1.dispatchInput(undefined, { kind: 'hover', x: 10, y: 12 })
    expect(first.state.receivedScreenCastTokens).toEqual([undefined])
    expect(first.state.receivedRemoteDesktopTokens).toEqual([undefined])
    await driver1.dispose()
    expect(first.state.closedSessions).toHaveLength(2)

    // Verify private 0600 file mode on POSIX.
    const info = await stat(tokenFile)
    expect(info.mode & 0o777).toBe(0o600)

    // Session 2: loads saved tokens, sends them to portals, and persists rotated tokens.
    const second = createMockWaylandBackend(png)
    second.state.nextScreenCastToken = 'sc-restore-v2'
    second.state.nextRemoteDesktopToken = 'rd-restore-v2'
    const driver2 = createLinuxHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      waylandBackend: second.backend,
      restoreTokenStore: new FileRestoreTokenStore({ filePath: tokenFile }),
    })
    onTestFinished(() => driver2.dispose())

    await driver2.captureDisplay({ format: 'png' })
    await driver2.dispatchInput(undefined, { kind: 'hover', x: 15, y: 16 })
    expect(second.state.receivedScreenCastTokens).toEqual(['sc-restore-v1'])
    expect(second.state.receivedRemoteDesktopTokens).toEqual(['rd-restore-v1'])
    expect(await fileStore.load('screencast')).toBe('sc-restore-v2')
    expect(await fileStore.load('remotedesktop')).toBe('rd-restore-v2')
  })

  it('exposes degraded capabilities, Wayland notice, no-op person monitor, overlay hide-restore, and zero-recapture crop', async () => {
    const png = await makeQuadrantPng(40, 40)
    const { backend, state } = createMockWaylandBackend(png)
    const tokenStore = new InMemoryRestoreTokenStore({ screencast: 'seed-sc' })
    const overlayController: LinuxOverlayVisibilityController = {
      hideOverlays() {
        state.eventOrder.push('hideOverlays')
        return 1
      },
      restoreOverlays() {
        state.eventOrder.push('restoreOverlays')
      },
    }

    const driver = createLinuxHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      waylandBackend: backend,
      restoreTokenStore: tokenStore,
      overlayVisibilityController: overlayController,
    })
    onTestFinished(() => driver.dispose())

    expect(driver.capabilities).toEqual(WAYLAND_HOST_SCREEN_CAPABILITIES)
    expect(driver.capabilities.supportsPersonInputMonitor).toBe(false)
    expect(driver.capabilities.supportedTiers).toEqual([1, 3])
    expect(driver.degradedNotice.mode).toBe('degraded')
    expect(driver.degradedNotice.limitations.length).toBeGreaterThanOrEqual(3)

    // subscribePersonInput returns an idempotent no-op disposer.
    const unsub = driver.subscribePersonInput(() => {
      throw new Error('Wayland driver must never invoke person-input listener')
    })
    unsub()
    unsub()

    const cap = await driver.captureDisplay({ format: 'png' })
    expect(state.eventOrder).toEqual(['hideOverlays', 'grabPipeWireFrame:100', 'restoreOverlays'])
    expect(cap.excludedWindowCount).toBe(1)
    expect(state.captureCalls).toBe(1)

    // Zero-recapture crop from cached PipeWire frame.
    const crop = await driver.cropLastFrame(DisplayId('wayland-1'), { x: 0, y: 0, width: 20, height: 20 }, { format: 'png' })
    expect(state.captureCalls).toBe(1)
    expect(crop.pixelWidth).toBe(20)
    expect(crop.pixelHeight).toBe(20)

    // Capture failure still restores overlays.
    state.eventOrder.length = 0
    state.captureError = new Error('PipeWire buffer timeout')
    await expect(driver.captureDisplay({ format: 'png' })).rejects.toThrow('PipeWire buffer timeout')
    expect(state.eventOrder).toEqual(['hideOverlays', 'grabPipeWireFrame:100', 'restoreOverlays'])
  })

  it('routes Wayland input over Tier 1 AT-SPI and Tier 3 RemoteDesktop, releases held inputs, and refuses password-text', async () => {
    const png = await makeQuadrantPng()
    const { backend, state } = createMockWaylandBackend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({ dragSteps: 2 }), {
      waylandBackend: backend,
      restoreTokenStore: new InMemoryRestoreTokenStore(),
    })
    onTestFinished(() => driver.dispose())

    // Tier 1 AT-SPI click.
    state.atSpiAccepts = true
    const r1 = await driver.dispatchInput(DisplayId('wayland-1'), { kind: 'click', x: 10, y: 10 })
    expect(r1).toEqual({ dispatched: true, verified: false, tier: 1 })
    expect(state.remoteCalls).toHaveLength(0)

    // Tier 2 unavailable -> falls through to Tier 3 RemoteDesktop portal (even when preferredTier: 2).
    state.atSpiAccepts = false
    const r3 = await driver.dispatchInput(DisplayId('wayland-1'), { kind: 'click', x: 14, y: 18, preferredTier: 2 })
    expect(r3).toEqual({ dispatched: true, verified: false, tier: 3 })
    expect(state.remoteCalls).toEqual(['motion:undefined:14,18', 'button:left:down', 'button:left:up'])

    // Interrupted RemoteDesktop drag releases held button and modifier keysym cleanly.
    state.remoteCalls.length = 0
    state.motionCalls = 0
    state.motionFailureAtCall = 2
    await expect(driver.dispatchInput(DisplayId('wayland-1'), {
      kind: 'drag',
      fromX: 2,
      fromY: 2,
      toX: 20,
      toY: 20,
      steps: 2,
      modifiers: ['control'],
    })).rejects.toThrow('simulated RemoteDesktop motion failure mid-drag')

    state.motionFailureAtCall = undefined
    state.remoteCalls.length = 0
    const released = await driver.releaseHeldInputs()
    expect(released).toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [X11_MODIFIER_KEYSYMS.control],
    })
    expect(state.remoteCalls).toEqual([
      'button:left:up',
      `keysym:0x${X11_MODIFIER_KEYSYMS.control.toString(16)}:up`,
    ])

    // AT-SPI password-text refusal on Wayland.
    state.focusedTarget = { app: { name: 'Chromium' }, role: 'password-text', isSecureField: false }
    await expect(driver.dispatchInput(DisplayId('wayland-1'), { kind: 'typeText', text: 'secret' }))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    state.targetsByCoord.set('5,5', { app: { name: 'Chromium' }, role: 'ROLE_PASSWORD_TEXT', isSecureField: false })
    expect((await driver.inspectTarget(5, 5, DisplayId('wayland-1'))).isSecureField).toBe(true)
    await expect(driver.dispatchInput(DisplayId('wayland-1'), { kind: 'setValue', x: 5, y: 5, value: 'secret' }))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
  })

  it('checks Wayland portal availability in checkPermissions() and fails with HELPER_UNAVAILABLE when portals are missing', async () => {
    const png = await makeQuadrantPng()
    const { backend, state } = createMockWaylandBackend(png)
    const driver = createLinuxHostScreenDriver(resolveConfig({}), {
      waylandBackend: backend,
      restoreTokenStore: new InMemoryRestoreTokenStore(),
    })
    onTestFinished(() => driver.dispose())

    // Both required portals present -> succeeds with listenEvent: false.
    expect(await driver.checkPermissions()).toEqual({
      screenRecording: true,
      accessibility: true,
      listenEvent: false,
      sessionLocked: false,
    })

    // Missing ScreenCast portal -> HELPER_UNAVAILABLE.
    state.portals = { ...state.portals, screenCast: false }
    await expect(driver.checkPermissions()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })
    await expect(driver.captureDisplay()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })

    // Missing RemoteDesktop portal -> HELPER_UNAVAILABLE.
    state.portals = { ...state.portals, screenCast: true, remoteDesktop: false }
    await expect(driver.checkPermissions()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })
    await expect(driver.dispatchInput(DisplayId('wayland-1'), { kind: 'pressKey', key: 'Return' }))
      .rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })
  })
})

describe('CU-5 Linux native-adapter pure parsers and scrubbed child env', () => {
  it('parses xrandr multi-monitor output, xinput XTEST devices, and scrubs secret env vars', () => {
    const xrandrOut = [
      'Screen 0: minimum 320 x 200, current 3840 x 1080, maximum 16384 x 16384',
      'DP-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 527mm x 296mm',
      '   1920x1080     60.00*+',
      'HDMI-1 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 527mm x 296mm',
      'DP-2 disconnected (normal left inverted right x axis y axis)',
    ].join('\n')
    const displays = parseXrandrOutput(xrandrOut)
    expect(displays).toEqual([
      { id: DisplayId('DP-1'), name: 'DP-1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true },
      { id: DisplayId('HDMI-1'), name: 'HDMI-1', bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: false },
    ])

    const xinputOut = [
      '⎡ Virtual core pointer                    \tid=2\t[master pointer  (3)]',
      '⎜   ↳ Virtual core XTEST pointer              \tid=4\t[slave  pointer  (2)]',
      '⎜   ↳ Logitech USB Mouse                      \tid=11\t[slave  pointer  (2)]',
      '⎣ Virtual core keyboard                   \tid=3\t[master keyboard (2)]',
      '    ↳ Virtual core XTEST keyboard             \tid=5\t[slave  keyboard (3)]',
      '    ↳ AT Translated Set 2 keyboard            \tid=12\t[slave  keyboard (3)]',
    ].join('\n')
    const devices = parseXInputListOutput(xinputOut)
    expect(devices.filter(isXTestDeviceInfo).map(d => d.deviceId)).toEqual([4, 5])
    expect(devices.find(d => d.deviceId === 11)?.isXTest).toBe(false)
    expect(devices.find(d => d.deviceId === 12)?.isXTest).toBe(false)

    const clean = scrubbedLinuxEnv({
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_SESSION_TYPE: 'wayland',
      CANTILUNE_API_KEY: 'sk-live-secret',
      GITHUB_TOKEN: 'ghp_123',
      DB_PASSWORD: 'pw',
      CLIENT_SECRET: 'sec',
    })
    expect(clean).toEqual({
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_SESSION_TYPE: 'wayland',
    })
  })

  it('auto-loads XTEST devices before Tier-3 dispatch, covers remaining actions, and enforces disposal quiescence', async () => {
    const png = await makeQuadrantPng()
    const { backend: x11Backend, state: x11State } = createMockX11Backend(png)
    const x11Driver = createLinuxHostScreenDriver(resolveConfig({}), {
      x11Backend,
    }) as LinuxX11HostScreenDriver

    // Without calling refreshXTestDevices() first, Tier-3 dispatch queries XInput2 devices automatically.
    await x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'scroll', x: 10, y: 10, deltaLinesX: 1, deltaLinesY: -2 })
    await x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'hover', x: 5, y: 6 })
    await x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'pressKey', key: 'Return', modifiers: ['control'] })
    await expect(x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'unverified' }))
      .rejects.toMatchObject({ code: 'TARGET_UNVERIFIED' })
    expect(x11State.xtestLog).not.toContain('type:unverified')
    x11State.focusedTarget = { app: { name: 'Editor' }, role: 'text', isSecureField: false }
    await x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'hello' })
    await x11Driver.dispatchInput(DisplayId('DP-1'), { kind: 'setValue', x: 4, y: 4, value: 'world' })
    expect(x11State.xinputQueryCalls).toBe(1)
    expect(x11Driver.isXTestDevice(4)).toBe(true)
    expect(x11Driver.isXTestDevice(5)).toBe(true)
    expect(await x11Driver.checkPermissions()).toEqual({
      screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false,
    })

    await x11Driver.dispose()
    expect(x11State.disposed).toBe(true)
    await expect(x11Driver.listDisplays()).rejects.toMatchObject({ code: 'HELPER_CRASHED' })

    // Wayland remaining actions (scroll, pressKey, typeText, setValue, displayUnderPointer, displayChanges, dispose).
    const { backend: wlBackend, state: wlState } = createMockWaylandBackend(png)
    wlState.focusedTarget = { app: { name: 'Editor' }, role: 'text', isSecureField: false }
    const store = new InMemoryRestoreTokenStore({ screencast: 'tok-a' })
    store.clear('screencast')
    expect(store.load('screencast')).toBeUndefined()
    const wlDriver = createLinuxHostScreenDriver(resolveConfig({}), {
      waylandBackend: wlBackend,
      restoreTokenStore: store,
      epochNowMs: () => 88_000,
    }) as LinuxWaylandHostScreenDriver

    expect((await wlDriver.displayUnderPointer())?.id).toBe(DisplayId('wayland-1'))
    await wlDriver.dispatchInput(DisplayId('wayland-1'), { kind: 'scroll', x: 3, y: 4, deltaLinesX: 0, deltaLinesY: -3 })
    await wlDriver.dispatchInput(DisplayId('wayland-1'), { kind: 'pressKey', key: 'Escape', modifiers: ['shift'] })
    await wlDriver.dispatchInput(DisplayId('wayland-1'), { kind: 'typeText', text: 'hi' })
    await wlDriver.dispatchInput(DisplayId('wayland-1'), { kind: 'setValue', x: 3, y: 4, value: 'ok' })
    expect(wlState.remoteCalls).toContain('axis:0,-3')
    expect(wlState.remoteCalls).toContain('keysym:0xff1b:down')

    const wlChanges: DisplayChangeEvent[] = []
    const unsubWl = wlDriver.subscribeDisplayChanges((ev) => { wlChanges.push(ev) })
    for (const h of wlState.displayChangeHandlers) h(wlState.displays)
    expect(wlChanges).toHaveLength(1)
    expect(wlChanges[0]!.changedAt).toBe(88_000)
    unsubWl()

    await wlDriver.dispose()
    expect(wlState.disposed).toBe(true)
    await expect(wlDriver.listDisplays()).rejects.toMatchObject({ code: 'HELPER_CRASHED' })
  })

  it('routes Linux X11 typeText and pressKey to the remembered background windowId even when another window has focus', async () => {
    const png = await makeQuadrantPng()
    const { backend, state } = createMockX11Backend(png)
    const agentWindowId = 0x7777
    const userWindowId = 0x9999
    state.atSpiAccepts = false
    state.xSendAccepts = true
    state.targetsByCoord.set('50,50', {
      app: { pid: 7700, name: 'AgentEditor', displayId: 'DP-1' },
      role: 'text',
      title: 'Draft',
      windowId: agentWindowId,
      acceptsXSendEvent: true,
      isSecureField: false,
    })
    state.focusedTarget = {
      app: { pid: 9900, name: 'UserBrowser', displayId: 'DP-1' },
      role: 'entry',
      title: 'User Tab',
      windowId: userWindowId,
      acceptsXSendEvent: true,
      isSecureField: false,
    }

    const driver = createLinuxHostScreenDriver(resolveConfig({ personInputPolicy: 'coexist', preserveUserFocus: true }), {
      x11Backend: backend,
    }) as LinuxX11HostScreenDriver

    const clickReceipt = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'click', x: 50, y: 50 })
    const typeReceipt = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'hello' })
    const keyReceipt = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'pressKey', key: 'Return' })
    expect(clickReceipt.tier).toBe(2)
    expect(typeReceipt.tier).toBe(2)
    expect(keyReceipt.tier).toBe(2)
    expect(state.xSendCalls.map(call => call.windowId)).toEqual([agentWindowId, agentWindowId, agentWindowId])
    state.xSendAccepts = false
    await expect(driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'wrong destination' }))
      .rejects.toMatchObject({ code: 'FOCUS_MOVED' })
    expect(state.xtestLog).toHaveLength(0)

    await driver.dispose()
  })
})

describe('X11 child process monitors', () => {
  it.skipIf(process.platform === 'win32')('resolves nested GTK controls below window roots and replaces selections in character offsets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-x11-atspi-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const pythonExecutable = join(root, 'atspi')
    await writeFile(pythonExecutable, String.raw`#!/usr/bin/env python3
import sys
from types import SimpleNamespace as NS
class Node:
    def __init__(self, role, *children):
        self.role = role
        self.children = children
    def get_child_at_index(self, i): return self.children[i]
    def get_child_count(self): return len(self.children)
    def get_role_name(self): return self.role
    def get_role(self): return self.role
    def get_name(self): return self.role
    def get_application(self): return app
    def get_process_id(self): return 101
    def get_state_set(self):
        return NS(contains=lambda key: key != 'focus' or self is field)
    def get_interfaces(self): return ['Component', 'Text', 'EditableText']
field, protected = Node('text'), Node('protected')
panel = Node('panel', field, protected)
window = Node('frame', panel)
app = Node('app', window)
def at(node, x, y, space):
    assert node is not app
    if node is panel: return protected if x > 150 else field
    if node is window: return panel
def insert(node, pos, value, size):
    assert node is field and pos == 3 and value == '你好' and size == 6
    return True
atspi = NS(
    get_desktop=lambda _: Node('desktop', app),
    Component=NS(get_accessible_at_point=at), CoordType=NS(SCREEN=1),
    StateType=NS(SHOWING=1, ACTIVE=2, FOCUSED='focus', EDITABLE=3), Role=NS(PASSWORD_TEXT='protected'),
    Text=NS(get_caret_offset=lambda _: 9, get_n_selections=lambda _: 1,
            get_selection=lambda n,i: NS(start_offset=3, end_offset=9), set_caret_offset=lambda n,p: p == 5),
    EditableText=NS(delete_text=lambda n,a,b: a == 3 and b == 9, insert_text=insert))
sys.modules['gi'] = NS(require_version=lambda *args: None)
sys.modules['gi.repository'] = NS(Atspi=atspi)
code, sys.argv = sys.argv[2], sys.argv[2:]
exec(code)
`, { mode: 0o700 })
    const backend = createLiveX11NativeBackend(resolveConfig({}), { pythonExecutable, env: { PATH: process.env.PATH } })
    onTestFinished(() => backend.dispose())
    const display: DisplayInfo = {
      id: DisplayId('x11'), name: 'X11', bounds: { x: 100, y: 0, width: 100, height: 80 }, scaleFactor: 1, primary: true,
    }
    await expect(backend.tryAtSpiAction(undefined, { kind: 'setValue', x: 75, y: 10, value: 'test' }, display))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    const target = { app: { pid: 101 }, isSecureField: false }
    const action = { kind: 'typeText', text: '你好' } as const
    await expect(backend.tryAtSpiAction(target, action, display)).resolves.toBe(true)
    await expect(backend.tryAtSpiAction({ ...target, app: { pid: 102 } }, action, display)).resolves.toBe(false)
  })

  it.skipIf(process.platform === 'win32')('passes X11 text over stdin and avoids unverified window-relative clicks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-x11-input-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(root, 'xdotool'), [
      '#!/bin/sh',
      '[ "$1" = "getwindowfocus" ] && { echo 8; exit 0; }',
      'case "$*" in *"private fixture"*) exit 1 ;; *"--file -"*) ;; *) exit 2 ;; esac',
      'IFS= read -r message || [ -n "$message" ]',
      '[ "$message" = "private fixture" ]',
    ].join('\n'), { mode: 0o700 })
    const backend = createLiveX11NativeBackend(resolveConfig({}), { env: { PATH: root } })
    const display: DisplayInfo = {
      id: DisplayId('x11'), name: 'X11', bounds: { x: 100, y: 0, width: 100, height: 80 }, scaleFactor: 1, primary: true,
    }
    try {
      await backend.xtestTypeText('private fixture')
      await expect(backend.tryXSendEvent(8, { kind: 'pressKey', key: 'Return' }, display)).resolves.toBe(false)
      await expect(backend.tryXSendEvent(8, { kind: 'typeText', text: 'private fixture' }, display)).resolves.toBe(false)
      await expect(backend.tryAtSpiAction(
        { app: { pid: 1 }, windowId: 5, isSecureField: false },
        { kind: 'typeText', text: 'private fixture' }, display,
      )).resolves.toBe(false)
      expect(await backend.tryXSendEvent(5, { kind: 'typeText', text: 'private fixture' }, display)).toBe(true)
      expect(await backend.tryXSendEvent(5, { kind: 'click', x: 2, y: 3 }, display)).toBe(false)
      await expect(backend.tryXSendEvent(5, { kind: 'typeText', text: 'failed' }, display)).rejects.toMatchObject({ code: 'HELPER_CRASHED' })
    } finally {
      await backend.dispose?.()
    }
  })

  it.skipIf(process.platform === 'win32')('reads physical motion and immediate key presses from the source device and handles missing monitors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-xi-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(root, 'xinput'), [
      '#!/bin/sh',
      "printf '%s\\n' 'EVENT type 17 (RawMotion)' 'device: 2 (9)' '0: 49.00 (0.10)' '1: -2.25 (-1)' '' 'EVENT type 13 (RawKeyPress)' 'device: 3 (8)' 'detail: 13'",
    ].join('\n'), { mode: 0o700 })
    const logged = Promise.withResolvers<string>()
    const backend = createLiveX11NativeBackend(resolveConfig({}), { env: { PATH: root }, log: logged.resolve })
    const events: XInput2RawEvent[] = []
    const press = Promise.withResolvers<undefined>()
    const unsubscribe = backend.subscribeXInput2RawEvents((event) => {
      events.push(event)
      if (event.type === 'XI_RawKeyPress') press.resolve(undefined)
    })
    const unsubscribeDisplay = backend.subscribeRandRScreenChanges(() => {})
    try {
      await press.promise
      expect(events).toEqual([
        { type: 'XI_RawMotion', deviceId: 9, dx: 49, dy: -2.25 },
        { type: 'XI_RawKeyPress', deviceId: 8, keycode: 13, key: 'keycode:13' },
      ])
      expect(await logged.promise).toContain('xev monitor failed')
    } finally {
      unsubscribe()
      unsubscribeDisplay()
      await backend.dispose?.()
    }
  })
})

describe('Linux driver held inputs and display subscriptions', () => {
  it('releases several held modifiers in keysym order after an interrupted X11 drag', async () => {
    const { backend, state } = createMockX11Backend(await makeQuadrantPng())
    const driver = createLinuxHostScreenDriver(resolveConfig({}), { x11Backend: backend })
    onTestFinished(() => driver.dispose())
    state.xtestMotionFailureAtCall = 2
    await expect(driver.dispatchInput(DisplayId('DP-1'), {
      kind: 'drag', fromX: 5, fromY: 5, toX: 25, toY: 25, steps: 2, modifiers: ['control', 'shift'],
    })).rejects.toThrow('simulated XTest motion failure mid-drag')
    await expect(driver.releaseHeldInputs()).resolves.toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [X11_MODIFIER_KEYSYMS.shift, X11_MODIFIER_KEYSYMS.control],
    })
  })

  it('forgets Wayland inputs still tracked after sharing ended, without calling the closed portal', async () => {
    const { backend, state } = createMockWaylandBackend(await makeQuadrantPng())
    const sharing = new AbortController()
    const open = backend.openRemoteDesktopSession.bind(backend)
    const press = backend.notifyKeyboardKeysym.bind(backend)
    const driver: ReturnType<typeof createLinuxHostScreenDriver> = createLinuxHostScreenDriver(resolveConfig({}), {
      waylandBackend: {
        ...backend,
        openRemoteDesktopSession: async (request, signal) => ({ ...await open(request, signal), closed: sharing.signal }),
        notifyKeyboardKeysym: async (handle, keysym, pressed, signal) => {
          await press(handle, keysym, pressed, signal)
          if (sharing.signal.aborted) return
          // The person ends sharing while the first modifier is going down; a second action notices it.
          sharing.abort()
          await expect(driver.dispatchInput(DisplayId('wayland-1'), { kind: 'click', x: 1, y: 1 }))
            .rejects.toMatchObject({ code: 'SHARING_DECLINED' })
        },
      },
      restoreTokenStore: new InMemoryRestoreTokenStore(),
    })
    onTestFinished(() => driver.dispose())
    state.motionFailureAtCall = 2
    await expect(driver.dispatchInput(DisplayId('wayland-1'), {
      kind: 'drag', fromX: 2, fromY: 2, toX: 20, toY: 20, steps: 2, modifiers: ['control', 'shift'],
    })).rejects.toThrow('simulated RemoteDesktop motion failure mid-drag')
    state.remoteCalls.length = 0
    await expect(driver.releaseHeldInputs()).resolves.toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [X11_MODIFIER_KEYSYMS.shift, X11_MODIFIER_KEYSYMS.control],
    })
    expect(state.remoteCalls).toEqual([])
  })

  it('stamps display changes with the wall clock and ignores repeated or late subscriptions', async () => {
    const { backend, state } = createMockX11Backend(await makeQuadrantPng())
    const driver = createLinuxHostScreenDriver(resolveConfig({}), { x11Backend: backend })
    const seen: DisplayChangeEvent[] = []
    const before = Date.now()
    const first = driver.subscribeDisplayChanges((event) => { seen.push(event) })
    const second = driver.subscribeDisplayChanges(() => {})
    for (const handler of state.randrHandlers) handler(state.displays)
    expect(seen[0]?.changedAt).toBeGreaterThanOrEqual(before)
    first()
    first()
    expect(state.randrHandlers.size).toBe(1)
    second()
    expect(state.randrHandlers.size).toBe(0)

    await driver.dispose()
    driver.subscribeDisplayChanges(() => {})()
    expect(state.randrHandlers.size).toBe(0)
  })
  it.skipIf(process.platform === 'win32')('names the missing X11 program instead of reporting a missing permission', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-noxrandr-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const backend = createLiveX11NativeBackend(resolveConfig({}), { env: { PATH: root } })
    onTestFinished(async () => { await backend.dispose?.() })
    expect(await backend.checkPermissions()).toMatchObject({
      screenRecording: false,
      problem: { code: 'HELPER_UNAVAILABLE', stopsCapture: true, message: expect.stringContaining('"xrandr" is not installed') as string },
    })
  })

  it('restores remembered X11 target window when focus is on Orsus bar and fails with WINDOW_CHANGED or ORSUS_WINDOW otherwise', async () => {
    const orsusPid = 7001
    const editorTarget: X11TargetInfo = {
      app: { pid: 8800, name: 'Code' },
      windowId: 42,
      role: 'text',
      title: 'editor.ts',
      isSecureField: false,
    }
    const barTarget: X11TargetInfo = {
      app: { pid: orsusPid, name: 'Orsus' },
      windowId: 99,
      role: 'push-button',
      title: 'Allow',
      isSecureField: false,
    }
    const { backend, state } = createMockX11Backend(await makeQuadrantPng())
    let editorAlive = true
    const activatedWindows: Array<{ windowId: number; expectedPid: number | undefined }> = []
    backend.activateWindow = async (windowId, expectedPid) => {
      activatedWindows.push({ windowId, expectedPid })
      if (!editorAlive) return false
      state.focusedTarget = editorTarget
      return true
    }

    const driver = createLinuxHostScreenDriver(resolveConfig({ orsusProcessPids: [orsusPid], preserveUserFocus: false }), {
      x11Backend: backend,
    })
    onTestFinished(() => driver.dispose())

    // 1. Focus on Orsus bar with no prior non-Orsus target -> ORSUS_WINDOW.
    state.focusedTarget = barTarget
    await expect(driver.dispatchInput(DisplayId('DP-1'), { kind: 'pressKey', key: 'Return' }))
      .rejects.toMatchObject({ code: 'ORSUS_WINDOW' })

    // 2. Focus observed on editor before approval, then shifts to Orsus bar -> restores window 42 and types.
    state.focusedTarget = editorTarget
    await driver.inspectFocusedTarget?.(DisplayId('DP-1'))
    state.focusedTarget = barTarget
    const receipt = await driver.dispatchInput(DisplayId('DP-1'), { kind: 'typeText', text: 'hello' })
    expect(receipt.dispatched).toBe(true)
    expect(activatedWindows).toEqual([{ windowId: 42, expectedPid: 8800 }])

    // 3. Editor closes while focus is on Orsus bar -> WINDOW_CHANGED, zero XTest events sent.
    state.focusedTarget = barTarget
    editorAlive = false
    state.xtestLog.length = 0
    await expect(driver.dispatchInput(DisplayId('DP-1'), { kind: 'pressKey', key: 'Return' }))
      .rejects.toMatchObject({ code: 'WINDOW_CHANGED' })
    expect(state.xtestLog).toEqual([])
  })
})
