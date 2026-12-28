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

  it('protects every window on request and releases only the main window once no picture is asked for', () => {
    vi.useFakeTimers()
    const main = fakeWindow()
    const other = fakeWindow()
    const protection = new ScreenWindowProtection({
      windows: () => [main.window, other.window], mainWindow: () => main.window, holdMs: 1000,
    })
    protection.windowCreated(main.window)
    expect(main.isProtected()).toBe(false)
    protection.request()
    expect([main.isProtected(), other.isProtected()]).toEqual([true, true])
    main.reappear('show')
    expect(main.isProtected()).toBe(true)
    main.reappear('restore')
    expect(main.isProtected()).toBe(true)
    vi.advanceTimersByTime(999)
    protection.request()
    vi.advanceTimersByTime(999)
    expect(main.isProtected()).toBe(true)
    vi.advanceTimersByTime(1)
    expect([main.isProtected(), other.isProtected()]).toEqual([false, true])
    main.reappear('show')
    expect(main.isProtected()).toBe(false)
    protection.dispose()
  })

  it('keeps the main window protected while a screen session is active', () => {
    vi.useFakeTimers()
    const main = fakeWindow()
    const protection = new ScreenWindowProtection({ windows: () => [main.window], mainWindow: () => main.window, holdMs: 1000 })
    protection.setActive(true)
    protection.request()
    vi.advanceTimersByTime(1000)
    expect(main.isProtected()).toBe(true)
    protection.setActive(false)
    expect(main.isProtected()).toBe(false)
    protection.dispose()
  })
})
