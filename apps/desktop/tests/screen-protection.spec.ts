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
})
