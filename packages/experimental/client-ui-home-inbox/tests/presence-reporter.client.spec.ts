// @vitest-environment jsdom
/** Whether the person is active, typing, idle or in a full-screen app, as the Host is told. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { startPresenceReporter } from '../src/home/presence-reporter.ts'

afterEach(() => { vi.useRealTimers() })

describe('browser and desktop OS presence telemetry reporter', () => {
  it('consumes getSystemIdleTime and getForegroundWindowState fullscreen sensing with clean disposal', async () => {
    vi.useFakeTimers()
    let nowMs = 10_000
    const reported: unknown[] = []
    let osIdle = 0
    let fullscreen = false
    const handle = startPresenceReporter({
      isEnabled: () => true,
      report: (sample) => { reported.push(sample) },
      now: () => nowMs,
      idleThresholdSeconds: 60,
      heartbeatMs: 10_000,
      typingHoldMs: 2_000,
      desktopBridge: {
        getSystemIdleTime: () => osIdle,
        getForegroundWindowState: () => ({ fullscreen, appName: fullscreen ? 'Keynote' : 'Orsus Desktop' }),
      },
    })

    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'active',
      fullscreen: false,
      source: 'electron-power-monitor',
      activeApp: 'Orsus Desktop',
      typing: false,
    })

    fullscreen = true
    nowMs += 2_000
    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'focus',
      fullscreen: true,
      activeApp: 'Keynote',
    })

    fullscreen = false
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'a' })
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'active', typing: true })
    })

    nowMs += 3_000
    vi.advanceTimersByTime(2_100)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ typing: false })
    })

    osIdle = 120
    nowMs += 10_000
    vi.advanceTimersByTime(10_000)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'idle', idleSeconds: 120 })
    })

    const countBeforeDispose = reported.length
    handle.dispose()
    vi.advanceTimersByTime(30_000)
    expect(reported).toHaveLength(countBeforeDispose)
    input.remove()
  })

  it('sends nothing while nothing changes, a keep-alive while the person is at work, and nothing for another window', async () => {
    vi.useFakeTimers()
    let nowMs = 10_000
    const reported: { state: string }[] = []
    let osIdle = 0
    const handle = startPresenceReporter({
      isEnabled: () => true,
      report: (sample) => { reported.push(sample) },
      now: () => nowMs,
      desktopBridge: { getSystemIdleTime: () => osIdle },
    })
    const pass = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 15_000) {
        nowMs += 15_000
        await vi.advanceTimersByTimeAsync(15_000)
      }
    }
    await handle.flush()
    const first = reported.length
    // Clicking again changes nothing.
    fireEvent.pointerDown(window)
    await pass(75_000)
    expect(reported).toHaveLength(first)
    await pass(15_000)
    expect(reported).toHaveLength(first + 1)

    osIdle = 120
    await pass(15_000)
    expect(reported.at(-1)?.state).toBe('idle')
    const whenIdle = reported.length
    await pass(600_000)
    expect(reported).toHaveLength(whenIdle)

    window.localStorage.setItem('orsus.presence.window', 'another-window')
    osIdle = 0
    await pass(150_000)
    expect(reported).toHaveLength(whenIdle)
    handle.dispose()
  })
})
