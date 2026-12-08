import { describe, expect, it, vi } from 'vitest'
import { readForegroundWindowState, readSystemIdleTime } from '../src/presence.ts'

describe('desktop OS presence probes', () => {
  it('reads non-negative idle time and degrades safely to 0 on errors or invalid values', () => {
    expect(readSystemIdleTime(() => 42.9)).toBe(42)
    expect(readSystemIdleTime(() => 0)).toBe(0)
    expect(readSystemIdleTime(() => -5)).toBe(0)
    expect(readSystemIdleTime(() => Number.NaN)).toBe(0)
    expect(readSystemIdleTime(() => { throw new Error('powerMonitor unavailable') })).toBe(0)
  })

  it('uses Electron BrowserWindow directly when Orsus itself is the focused window', async () => {
    const execProbe = vi.fn(async () => 'Other\ttrue')
    const focused = {
      isDestroyed: () => false,
      isFullScreen: () => true,
      isSimpleFullScreen: () => false,
    }
    const result = await readForegroundWindowState({
      focusedWindow: focused,
      appName: 'Orsus',
      platform: 'darwin',
      execProbe,
    })
    expect(result).toEqual({ fullscreen: true, appName: 'Orsus' })
    expect(execProbe).not.toHaveBeenCalled()

    const simpleFullscreen = await readForegroundWindowState({
      focusedWindow: {
        isDestroyed: () => false,
        isFullScreen: () => false,
        isSimpleFullScreen: () => true,
      },
      appName: 'Orsus',
      platform: 'darwin',
      execProbe,
    })
    expect(simpleFullscreen).toEqual({ fullscreen: true, appName: 'Orsus' })
  })

  it('probes macOS foreground fullscreen state without throwing on errors', async () => {
    const execProbe = vi.fn(async () => 'Keynote\ttrue\n')
    const active = await readForegroundWindowState({
      focusedWindow: null,
      platform: 'darwin',
      execProbe,
    })
    expect(active).toEqual({ fullscreen: true, appName: 'Keynote' })
    expect(execProbe).toHaveBeenCalledWith('osascript', ['-e', expect.stringContaining('AXFullScreen')], 800)

    const failing = await readForegroundWindowState({
      focusedWindow: null,
      platform: 'darwin',
      execProbe: async () => { throw new Error('Accessibility denied') },
    })
    expect(failing).toEqual({ fullscreen: false })
  })

  it('probes Windows and Linux foreground fullscreen state cleanly', async () => {
    const winResult = await readForegroundWindowState({
      focusedWindow: null,
      platform: 'win32',
      execProbe: async () => 'POWERPNT\ttrue\r\n',
    })
    expect(winResult).toEqual({ fullscreen: true, appName: 'POWERPNT' })

    const linuxExec = vi.fn()
      .mockResolvedValueOnce('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x2c00007\n')
      .mockResolvedValueOnce(
        '_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN\nWM_CLASS(STRING) = "zoom", "Zoom"\n',
      )
    const linuxResult = await readForegroundWindowState({
      focusedWindow: null,
      platform: 'linux',
      execProbe: linuxExec,
    })
    expect(linuxResult).toEqual({ fullscreen: true, appName: 'Zoom' })

    const linuxWindowed = await readForegroundWindowState({
      focusedWindow: null,
      platform: 'linux',
      execProbe: async () => '_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0\n',
    })
    expect(linuxWindowed).toEqual({ fullscreen: false })
  })
})
