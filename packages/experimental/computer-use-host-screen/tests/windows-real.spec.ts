/**
 * The Windows host-screen driver on a real Windows: koffi, the Win32 bindings and UI Automation. A build machine may
 * have no usable desktop, so every truthful state passes as long as the flags and the explanation belong together.
 * Nothing is clicked or typed and no picture is taken.
 */
import { release } from 'node:os'
import { describe, expect, it, onTestFinished } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { createLiveWin32Backend, createWindowsHostScreenDriver } from '../src/drivers/windows/index.ts'

const windows = process.platform === 'win32'
const TIMEOUT = { timeout: 60_000 }

describe.skipIf(!windows)('Windows host screen on real Windows (skipped: needs the Win32 system libraries)', () => {
  function driver() {
    const backend = createLiveWin32Backend()
    const created = createWindowsHostScreenDriver(resolveConfig(), { backend })
    onTestFinished(() => created.dispose())
    return { backend, created }
  }

  it('loads koffi, reads the Windows version and answers the lock state and permissions truthfully', TIMEOUT, async () => {
    const { backend, created } = driver()
    expect(created.getBuildInfo().build).toBe(Number(release().split('.')[2]))
    const locked = await backend.isSessionLocked()
    const permissions = await created.checkPermissions()
    console.log('[windows-real] host screen', JSON.stringify({ build: release(), locked, permissions }))
    expect(JSON.stringify(permissions)).not.toContain('PERMISSION_DENIED')
    expect(permissions.sessionLocked).toBe(locked)

    const flags = [permissions.screenRecording, permissions.accessibility, permissions.listenEvent]
    const code = permissions.problem?.code
    // A build machine is new enough and its bindings load, so those two causes would be faults.
    expect(code).not.toBe('CAPTURE_UNSUPPORTED')
    if (locked === true) {
      expect(code).toBe('SCREEN_LOCKED')
      expect(flags).toEqual([false, false, false])
    } else if (locked === null) {
      expect(code).toBe('LOCK_STATE_UNKNOWN')
    } else if (!permissions.screenRecording) {
      expect(code).toBe('DISPLAY_UNAVAILABLE')
    } else if (flags.includes(false)) {
      expect(code).toBe('HELPER_UNAVAILABLE')
    } else {
      expect(permissions.problem).toBeUndefined()
    }
    // UI Automation is part of every Windows, with or without a person at the screen.
    if (locked !== true) expect(permissions.accessibility).toBe(true)
  })

  it('lists monitors consistently with what it reported', TIMEOUT, async () => {
    const { backend } = driver()
    const access = await backend.probeAccess!()
    if (access.screenRecording) {
      const monitors = await backend.enumerateMonitors()
      console.log('[windows-real] monitors', JSON.stringify(monitors, (_, value: unknown) => typeof value === 'bigint' ? String(value) : value))
      expect(monitors.length).toBeGreaterThan(0)
      expect(monitors.filter(monitor => monitor.primary)).toHaveLength(1)
      for (const monitor of monitors) {
        expect(monitor.pixelBounds.width).toBeGreaterThan(0)
        expect(monitor.pixelBounds.height).toBeGreaterThan(0)
        expect(monitor.dpiX).toBeGreaterThan(0)
      }
      // A second call proves that the thread's DPI setting was put back.
      expect(await backend.enumerateMonitors()).toEqual(monitors)
    } else {
      console.log('[windows-real] no usable display:', access.displayFailure ?? 'no monitor reported')
    }
  })

  it('calls UI Automation, the pointer and the window list without a fault', TIMEOUT, async () => {
    const { backend } = driver()
    // Each call goes through function addresses read from COM tables; a wrong one ends the test process.
    const focused = await backend.getFocusedElement()
    const atPoint = await backend.inspectElementAtPoint(1, 1)
    const pointer = await backend.getCursorPosition()
    const own = await backend.listWindowsForPids([process.pid])
    console.log('[windows-real] automation', JSON.stringify({ focused: focused?.pid, atPoint: atPoint?.pid, pointer, own: own.length }))
    for (const element of [focused, atPoint]) {
      if (element !== undefined) expect(typeof element.isPassword).toBe('boolean')
    }
    expect(Array.isArray(own)).toBe(true)
  })
})
