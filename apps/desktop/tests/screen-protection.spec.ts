/** Capture protection of the desktop's own windows. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScreenWindowProtection, type ProtectableWindow } from '../src/screen-protection.ts'

function fakeWindow() {
  const listeners = new Map<string, () => void>()
  let protectedNow = false
  return {
    window: {
      isDestroyed: () => false,
      setContentProtection: (enabled: boolean) => { protectedNow = enabled },
      on: (event: 'show' | 'restore', listener: () => void) => { listeners.set(event, listener) },
    } satisfies ProtectableWindow,
    isProtected: () => protectedNow,
    /** Windows forgets the protection across hide and show. */
    reappear: (event: 'show' | 'restore') => {
      protectedNow = false
      listeners.get(event)?.()
    },
  }
}

describe('ScreenWindowProtection', () => {
  afterEach(() => { vi.useRealTimers() })

  it('protects all windows only during the transient capture hold and releases them when the hold expires', () => {
    vi.useFakeTimers()
    const main = fakeWindow()
    const hud = fakeWindow()
    const protection = new ScreenWindowProtection({
      windows: () => [main.window, hud.window], mainWindow: () => main.window, holdMs: 1000,
    })
    protection.windowCreated(main.window)
    protection.windowCreated(hud.window)
    expect([main.isProtected(), hud.isProtected()]).toEqual([false, false])
    protection.request()
    expect([main.isProtected(), hud.isProtected()]).toEqual([true, true])
    main.reappear('show')
    expect(main.isProtected()).toBe(true)
    hud.reappear('show')
    expect(hud.isProtected()).toBe(true)
    hud.reappear('restore')
    expect(hud.isProtected()).toBe(true)
    vi.advanceTimersByTime(1000)
    expect([main.isProtected(), hud.isProtected()]).toEqual([false, false])
    protection.dispose()
  })

  it('never permanently latches protection when a screen session is active outside capture holds', () => {
    vi.useFakeTimers()
    const main = fakeWindow()
    const hud = fakeWindow()
    const protection = new ScreenWindowProtection({
      windows: () => [main.window, hud.window], mainWindow: () => main.window, holdMs: 1000,
    })
    protection.setActive(true)
    expect([main.isProtected(), hud.isProtected()]).toEqual([false, false])
    protection.request()
    expect([main.isProtected(), hud.isProtected()]).toEqual([true, true])
    vi.advanceTimersByTime(1000)
    expect([main.isProtected(), hud.isProtected()]).toEqual([false, false])
    protection.setActive(false)
    expect([main.isProtected(), hud.isProtected()]).toEqual([false, false])
    protection.dispose()
  })

  it('keeps overlay windows protected 300 ms later, after the 2 s hold expires, and across hide/show', () => {
    vi.useFakeTimers()
    const main = fakeWindow()
    const bar = fakeWindow()
    const overlay = fakeWindow()
    const protection = new ScreenWindowProtection({
      windows: () => [main.window, bar.window, overlay.window],
      mainWindow: () => main.window,
      keep: window => window === overlay.window,
    })
    protection.windowCreated(main.window)
    protection.windowCreated(bar.window)
    protection.windowCreated(overlay.window)
    expect([main.isProtected(), bar.isProtected(), overlay.isProtected()]).toEqual([false, false, true])

    protection.request()
    expect([main.isProtected(), bar.isProtected(), overlay.isProtected()]).toEqual([true, true, true])

    // 300 ms later all windows (including a slow capture) remain protected.
    vi.advanceTimersByTime(300)
    expect([main.isProtected(), bar.isProtected(), overlay.isProtected()]).toEqual([true, true, true])

    // After the full 2 s default hold expires, main and bar release for Snipping Tool while overlay stays protected.
    vi.advanceTimersByTime(1_700)
    expect([main.isProtected(), bar.isProtected(), overlay.isProtected()]).toEqual([false, false, true])

    // Even outside a capture hold, Windows dropping protection across hide/show re-applies it on the overlay.
    overlay.reappear('show')
    expect(overlay.isProtected()).toBe(true)
    overlay.reappear('restore')
    expect(overlay.isProtected()).toBe(true)
    main.reappear('show')
    expect(main.isProtected()).toBe(false)

    protection.setActive(false)
    expect(overlay.isProtected()).toBe(true)

    // Disposing during an active hold clears non-kept windows without unmasking kept overlays.
    protection.request()
    protection.dispose()
    expect([main.isProtected(), bar.isProtected(), overlay.isProtected()]).toEqual([false, false, true])
  })
})
