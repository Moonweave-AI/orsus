/** A revealed window is visible on a connected display, however the process was launched. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Rectangle } from 'electron'

const display = vi.hoisted(() => ({ workArea: { x: 0, y: 0, width: 1440, height: 860 } }))
vi.mock('electron', () => ({ screen: { getDisplayMatching: () => display } }))

const { revealWindow } = await import('../src/reveal-window.ts')

function fakeWindow(bounds: Rectangle, options: { minimized?: boolean; maximized?: boolean; ignoredShows?: number } = {}) {
  let minimized = options.minimized === true
  let maximized = options.maximized === true
  let ignored = options.ignoredShows ?? 0
  let visible = false
  const appear = () => { if (ignored > 0) ignored -= 1; else visible = true }
  const window = {
    isMinimized: () => minimized,
    isMaximized: () => maximized,
    isVisible: () => visible,
    getBounds: () => bounds,
    restore: vi.fn(() => { minimized = false }),
    maximize: vi.fn(() => { maximized = true }),
    unmaximize: vi.fn(() => { maximized = false }),
    setBounds: vi.fn((next: Rectangle) => { bounds = next }),
    show: vi.fn(appear),
    showInactive: vi.fn(appear),
  }
  return Object.assign(window, { native: window as Partial<BrowserWindow> as BrowserWindow })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('revealWindow', () => {
  it.each([
    ['win32', 2], ['darwin', 1], ['linux', 1],
  ] as const)('repeats a first show that a hidden launch swallowed, on Windows only (%s)', (platform, shows) => {
    vi.stubGlobal('process', { ...process, platform })
    const window = fakeWindow({ x: 80, y: 20, width: 1280, height: 820 }, { ignoredShows: 1 })
    revealWindow(window.native)
    expect(window.show).toHaveBeenCalledTimes(shows)
    expect(window.setBounds).not.toHaveBeenCalled()
  })

  it('centers a window whose display was disconnected and fits it to the remaining one', () => {
    const window = fakeWindow({ x: 3000, y: 200, width: 1600, height: 800 })
    revealWindow(window.native)
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 30, width: 1440, height: 800 })
    expect(window.setBounds.mock.invocationCallOrder[0]).toBeLessThan(window.show.mock.invocationCallOrder[0]!)
  })

  it('keeps a maximized window maximized on the remaining display', () => {
    const window = fakeWindow({ x: 1920, y: 0, width: 1920, height: 1040 }, { maximized: true })
    revealWindow(window.native)
    expect(window.unmaximize).toHaveBeenCalledOnce()
    expect(window.maximize).toHaveBeenCalledOnce()
    expect(window.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1440, height: 860 })
  })

  it('leaves a window alone while a person can still reach part of it', () => {
    const window = fakeWindow({ x: 1300, y: 700, width: 1280, height: 820 })
    revealWindow(window.native)
    expect(window.setBounds).not.toHaveBeenCalled()
  })

  it('restores a minimized window only when it may take the focus', () => {
    const passive = fakeWindow({ x: -32000, y: -32000, width: 160, height: 28 }, { minimized: true })
    revealWindow(passive.native, { activate: false })
    expect(passive.restore).not.toHaveBeenCalled()
    expect(passive.setBounds).not.toHaveBeenCalled()
    expect(passive.showInactive).toHaveBeenCalledOnce()
    const active = fakeWindow({ x: 0, y: 0, width: 1280, height: 820 }, { minimized: true })
    revealWindow(active.native)
    expect(active.restore).toHaveBeenCalledOnce()
    expect(active.show).toHaveBeenCalledOnce()
  })
})
